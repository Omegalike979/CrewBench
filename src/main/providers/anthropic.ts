import Anthropic from '@anthropic-ai/sdk'
import type { ModelProfile } from '@shared/types'
import { CLAUDE_CODE_BETAS, CLAUDE_CODE_SYSTEM, claudeCodeHeaders, claudeCodeUserId } from './claudeCode'
import { classifyHttpError, ProviderError, replayText } from './types'
import type { Block, LLMClient, LLMRequest, LLMResponse, Msg, StopReason } from './types'

const OFFICIAL_HOSTS = ['api.anthropic.com']

export function isOfficialAnthropic(baseUrl: string): boolean {
  try {
    return OFFICIAL_HOSTS.includes(new URL(baseUrl).host)
  } catch {
    return false
  }
}

/** Anthropic Messages API via the official SDK. Works with Anthropic-compatible endpoints too. */
type OptionalFeature = 'extras' | 'display' | 'effort' | 'caching' | 'thinking'

export class AnthropicClient implements LLMClient {
  private readonly client: Anthropic
  /** Optional request features a server rejected; they stay off for this client's lifetime. */
  private readonly disabled = new Set<OptionalFeature>()
  private readonly claudeCodeUser?: string

  constructor(
    private readonly profile: ModelProfile,
    apiKey: string
  ) {
    const mode = profile.authHeader ?? (isOfficialAnthropic(profile.baseUrl) ? 'x-api-key' : 'both')
    // A placeholder keeps keyless setups (local proxies) working and turns a missing key into a
    // clear 401 from the server instead of a client-side exception that looks like a network error.
    const key = apiKey.trim() || 'none'
    const asClaudeCode = profile.impersonate === 'claude-code'
    if (asClaudeCode) this.claudeCodeUser = claudeCodeUserId(profile.id)
    this.client = new Anthropic({
      apiKey: mode === 'bearer' ? null : key,
      authToken: mode === 'x-api-key' ? null : key,
      baseURL: profile.baseUrl || undefined,
      // Retries are handled by the agent loop so the UI can show "retrying (429)".
      maxRetries: 0,
      timeout: 15 * 60 * 1000,
      defaultHeaders: asClaudeCode ? { ...claudeCodeHeaders(), ...profile.extraHeaders } : profile.extraHeaders
    })
  }

  /**
   * Anthropic-compatible third-party servers often reject newer optional parameters. Instead of
   * failing the agent, drop the rejected feature and retry (the conversation itself is unchanged).
   */
  async complete(req: LLMRequest): Promise<LLMResponse> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once(req)
      } catch (e) {
        const err = e as ProviderError
        const feature = err.kind === 'bad_request' && attempt < 5 ? this.featureToDrop(err.message) : null
        if (!feature) throw err
        this.disabled.add(feature)
        console.warn(`[anthropic] ${this.profile.model}: server rejected "${feature}", retrying without it: ${err.message}`)
      }
    }
  }

  private active(f: OptionalFeature): boolean {
    const p = this.profile
    if (this.disabled.has(f)) return false
    switch (f) {
      case 'extras':
        return p.officialExtras && isOfficialAnthropic(p.baseUrl)
      case 'caching':
        return p.promptCaching
      case 'thinking':
        return p.thinking === 'adaptive'
      case 'display':
        return p.thinking === 'adaptive' && !this.disabled.has('thinking')
      case 'effort':
        // Claude has no "none" level (that's an OpenAI reasoning_effort value)
        return p.effort !== 'default' && p.effort !== 'none'
    }
  }

  private featureToDrop(msg: string): OptionalFeature | null {
    const checks: Array<[OptionalFeature, RegExp]> = [
      ['extras', /fallback|block_binding|eager_input_streaming|anthropic-beta|beta/i],
      ['caching', /cache_control/i],
      ['display', /display/i],
      ['effort', /output_config|effort/i],
      ['thinking', /thinking/i]
    ]
    for (const [f, re] of checks) if (this.active(f) && re.test(msg)) return f
    if (/extra inputs are not permitted|unknown (field|parameter)|unrecognized|not supported/i.test(msg)) {
      for (const f of ['extras', 'display', 'effort', 'caching'] as OptionalFeature[]) if (this.active(f)) return f
    }
    return null
  }

  private async once(req: LLMRequest): Promise<LLMResponse> {
    const p = this.profile
    const extras = this.active('extras')
    const betas: string[] = this.claudeCodeUser ? [...CLAUDE_CODE_BETAS] : []

    const params: Record<string, unknown> = {
      model: p.model,
      max_tokens: req.maxTokens,
      system: this.claudeCodeUser
        ? [
            { type: 'text', text: CLAUDE_CODE_SYSTEM },
            { type: 'text', text: req.system }
          ]
        : req.system,
      messages: toAnthropicMessages(req.messages)
    }
    if (this.claudeCodeUser) params.metadata = { user_id: this.claudeCodeUser }
    if (req.tools.length)
      params.tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.schema,
        ...(extras ? { eager_input_streaming: true } : {})
      }))
    if (req.toolChoice === 'none' && req.tools.length) params.tool_choice = { type: 'none' }
    if (this.active('caching')) params.cache_control = { type: 'ephemeral' }
    if (this.active('thinking')) {
      const thinking: Record<string, unknown> = { type: 'adaptive' }
      // Newer Claude models return empty thinking text unless a summary is requested.
      if (this.active('display')) thinking.display = 'summarized'
      if (extras) {
        // Our history is append-only, so a mismatch should never happen; if it somehow does,
        // degrade (drop the stale reasoning) instead of failing the whole request.
        thinking.block_binding = { prefix_mismatch_behavior: 'drop_block' }
        betas.push('thinking-binding-controls-2026-08-01')
      }
      params.thinking = thinking
    }
    if (this.active('effort')) params.output_config = { effort: p.effort }
    if (extras) {
      params.fallbacks = 'default'
      betas.push('server-side-fallback-2026-07-01')
    }

    const h = req.handlers
    // tool_use inputs are accumulated here instead of trusting the SDK's tolerant partial-JSON
    // parser, which can silently return a truncated object when eager streaming is on.
    const toolJson = new Map<number, string>()
    let stopReasonRaw: string | null = null

    try {
      const stream = this.client.messages.stream(params as unknown as Anthropic.MessageStreamParams, {
        signal: req.signal,
        headers: betas.length ? { 'anthropic-beta': betas.join(',') } : undefined
      })
      for await (const ev of stream) {
        switch (ev.type) {
          case 'content_block_start': {
            h?.onBlockBoundary?.()
            const b = ev.content_block
            if (b.type === 'tool_use') {
              toolJson.set(ev.index, '')
              h?.onToolStart?.(b.id, b.name)
            }
            break
          }
          case 'content_block_delta': {
            const d = ev.delta
            if (d.type === 'text_delta') h?.onText?.(d.text)
            else if (d.type === 'thinking_delta') h?.onThinking?.(d.thinking)
            else if (d.type === 'input_json_delta') toolJson.set(ev.index, (toolJson.get(ev.index) ?? '') + d.partial_json)
            break
          }
          case 'message_delta':
            stopReasonRaw = ev.delta.stop_reason ?? stopReasonRaw
            break
        }
      }
      const final = await stream.finalMessage()
      stopReasonRaw = final.stop_reason ?? stopReasonRaw

      const content: Block[] = []
      final.content.forEach((b, index) => {
        if (b.type === 'text') content.push({ type: 'text', text: b.text })
        else if (b.type === 'thinking') content.push({ type: 'thinking', thinking: b.thinking })
        else if (b.type === 'tool_use') {
          const rawJson = toolJson.get(index)
          let input: Record<string, unknown> = (b.input as Record<string, unknown>) ?? {}
          let inputError: string | undefined
          if (rawJson !== undefined && rawJson.trim() !== '') {
            try {
              input = JSON.parse(rawJson)
            } catch {
              inputError = 'Tool input was not valid JSON (possibly cut off). Re-issue the call.'
            }
          }
          content.push({ type: 'tool_use', id: b.id, name: b.name, input, inputError })
        }
      })

      const u = final.usage as unknown as Record<string, number | null | undefined>
      const details = (final as unknown as { stop_details?: { category?: string; explanation?: string } }).stop_details
      return {
        content,
        anthropicRaw: final.content as unknown[],
        stopReason: mapStop(stopReasonRaw),
        stopDetail: details ? [details.category, details.explanation].filter(Boolean).join(': ') : undefined,
        usage: {
          input: u.input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0
        }
      }
    } catch (err) {
      throw normalizeError(err)
    }
  }
}

function mapStop(s: string | null): StopReason {
  switch (s) {
    case 'end_turn':
    case 'stop_sequence':
      return 'end_turn'
    case 'tool_use':
      return 'tool_use'
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'max_tokens'
    case 'refusal':
      return 'refusal'
    default:
      return 'other'
  }
}

export function toAnthropicMessages(messages: Msg[]): unknown[] {
  const out: Array<{ role: string; content: unknown[] }> = []
  for (const m of messages) {
    if (m.role === 'assistant' && m.anthropicRaw) {
      out.push({ role: 'assistant', content: m.anthropicRaw })
      continue
    }
    const content: unknown[] = []
    for (const b of m.content) {
      if (b.type === 'text') {
        const text = m.role === 'assistant' ? replayText(b.text) : b.text
        if (text) content.push({ type: 'text', text })
      } else if (b.type === 'tool_use') content.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input })
      else if (b.type === 'tool_result')
        content.push({ type: 'tool_result', tool_use_id: b.tool_use_id, content: b.content || '(empty)', is_error: b.is_error || undefined })
      // thinking without a signature can't be replayed - it is display-only
    }
    // An empty assistant turn is left out (a placeholder text would be imitated); user turns around it merge.
    if (content.length === 0 && m.role === 'assistant') continue
    if (content.length === 0) content.push({ type: 'text', text: '(empty)' })
    const prev = out[out.length - 1]
    if (prev && prev.role === m.role && m.role === 'user') prev.content.push(...content)
    else out.push({ role: m.role, content })
  }
  return out
}

function normalizeError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err
  if (err instanceof Anthropic.APIUserAbortError) return new ProviderError('Aborted', undefined, false, undefined, 'aborted')
  if (err instanceof Anthropic.APIConnectionError) return new ProviderError(`Network error: ${err.message}`, undefined, true, undefined, 'network')
  if (err instanceof Anthropic.APIError) {
    const status = err.status
    const msg = err.message || String(err)
    const retryAfter = parseRetryAfter(err.headers)
    const byStatus = classifyHttpError(status, msg, retryAfter)
    if (byStatus) return byStatus
    if (status === 400 && /signature|block_binding|bound to a different conversation/i.test(msg))
      return new ProviderError(msg, status, false, undefined, 'thinking_binding')
    if (status === 400 && /prompt is too long|context|too many tokens/i.test(msg)) return new ProviderError(msg, status, false, undefined, 'context')
    if (status === 408 || status === 409 || (status !== undefined && status >= 500)) return new ProviderError(`Server error (${status}): ${msg}`, status, true, retryAfter, 'server')
    return new ProviderError(`API error (${status}): ${msg}`, status, false, undefined, 'bad_request')
  }
  const e = err as Error
  if (e?.name === 'AbortError') return new ProviderError('Aborted', undefined, false, undefined, 'aborted')
  return new ProviderError(e?.message ?? String(err), undefined, true, undefined, 'network')
}

function parseRetryAfter(headers: unknown): number | undefined {
  try {
    const get = (k: string): string | null =>
      headers && typeof (headers as Headers).get === 'function' ? (headers as Headers).get(k) : null
    const ms = get('retry-after-ms')
    if (ms && !Number.isNaN(Number(ms))) return Number(ms)
    const s = get('retry-after')
    if (s && !Number.isNaN(Number(s))) return Number(s) * 1000
  } catch {
    // ignore
  }
  return undefined
}
