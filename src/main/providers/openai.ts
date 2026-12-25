import OpenAI from 'openai'
import type { ModelProfile } from '@shared/types'
import { CLAUDE_CODE_SYSTEM, claudeCodeHeaders } from './claudeCode'
import { parseTextToolCalls } from './textTools'
import { classifyHttpError, ProviderError, replayText } from './types'
import type { Block, LLMClient, LLMRequest, LLMResponse, Msg, StopReason } from './types'

/** Any OpenAI-compatible /chat/completions endpoint (OpenAI, Kimi, OpenRouter, vLLM, Ollama, ...). See openaiResponses.ts for /responses. */
export class OpenAICompatClient implements LLMClient {
  private readonly client: OpenAI
  private streamUsageSupported = true
  private effortSupported = true
  private maxTokensSupported = true
  /** Some models (e.g. GPT reasoning models on /chat/completions) only allow tools with reasoning_effort "none". */
  private forceEffortNone = false

  constructor(
    private readonly profile: ModelProfile,
    apiKey: string
  ) {
    this.client = createOpenAI(profile, apiKey)
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    try {
      return await this.run(req)
    } catch (err) {
      const e = normalizeError(err)
      // Servers differ in which optional parameters they accept: drop the rejected one and retry.
      if (e.kind === 'bad_request') {
        let dropped = false
        if (this.streamUsageSupported && /stream_options/i.test(e.message)) dropped = !(this.streamUsageSupported = false)
        else if (!this.forceEffortNone && /reasoning_effort to ['"]?none/i.test(e.message)) dropped = this.forceEffortNone = true
        else if (this.effortSupported && /reasoning_effort|reasoning/i.test(e.message)) dropped = !(this.effortSupported = false)
        else if (this.maxTokensSupported && /max_tokens|max_completion_tokens/i.test(e.message)) dropped = !(this.maxTokensSupported = false)
        if (dropped) return this.complete(req)
      }
      throw e
    }
  }

  private async run(req: LLMRequest): Promise<LLMResponse> {
    const p = this.profile
    const isOpenAI = /(^|\.)openai\.com$/.test(safeHost(p.baseUrl))
    const params: Record<string, unknown> = {
      model: p.model,
      stream: true,
      messages: toOpenAIMessages(p.impersonate === 'claude-code' ? `${CLAUDE_CODE_SYSTEM}\n\n${req.system}` : req.system, req.messages)
    }
    if (req.tools.length)
      params.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.schema }
      }))
    if (this.streamUsageSupported) params.stream_options = { include_usage: true }
    if (req.toolChoice === 'none' && req.tools.length) params.tool_choice = 'none'
    if (this.maxTokensSupported) params[isOpenAI ? 'max_completion_tokens' : 'max_tokens'] = req.maxTokens
    if (this.forceEffortNone) params.reasoning_effort = 'none'
    else if (p.effort !== 'default' && this.effortSupported) params.reasoning_effort = p.effort === 'max' ? 'xhigh' : p.effort

    const h = req.handlers
    let text = ''
    let reasoning = ''
    let finish: string | null = null
    let lastKind: 'text' | 'thinking' | null = null
    const calls = new Map<number, { id: string; name: string; args: string }>()
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    const emit = (kind: 'text' | 'thinking', d: string): void => {
      // Drop the blank lines around inline <think> blocks at the start of each part.
      if (!(kind === 'text' ? text : reasoning)) d = d.replace(/^\s+/, '')
      if (!d) return
      if (lastKind !== kind) h?.onBlockBoundary?.()
      lastKind = kind
      if (kind === 'text') {
        text += d
        h?.onText?.(d)
      } else {
        reasoning += d
        h?.onThinking?.(d)
      }
    }
    const inline = new InlineThinkSplitter(emit)

    const stream = (await this.client.chat.completions.create(params as never, { signal: req.signal })) as unknown as AsyncIterable<
      Record<string, unknown>
    >
    for await (const chunk of stream) {
      const u = chunk.usage as Record<string, unknown> | undefined
      if (u) {
        const cached = Number((u.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0)
        usage.input = Number(u.prompt_tokens ?? 0) - cached
        usage.cacheRead = cached
        usage.output = Number(u.completion_tokens ?? 0)
      }
      const choices = chunk.choices as Array<Record<string, unknown>> | undefined
      const choice = choices?.[0]
      if (!choice) continue
      const delta = (choice.delta ?? {}) as Record<string, unknown>
      const r = (delta.reasoning_content ?? delta.reasoning) as string | undefined
      if (typeof r === 'string' && r) emit('thinking', r)
      const c = delta.content as string | undefined
      if (typeof c === 'string' && c) inline.push(c)
      const tcs = delta.tool_calls as Array<Record<string, unknown>> | undefined
      if (Array.isArray(tcs)) {
        tcs.forEach((tc, pos) => {
          const index = typeof tc.index === 'number' ? tc.index : pos
          const fn = (tc.function ?? {}) as Record<string, unknown>
          let entry = calls.get(index)
          if (!entry) {
            entry = { id: String(tc.id ?? `call_${Date.now()}_${index}`), name: '', args: '' }
            calls.set(index, entry)
          }
          if (tc.id) entry.id = String(tc.id)
          if (fn.name) {
            const first = !entry.name
            entry.name += String(fn.name)
            if (first) h?.onToolStart?.(entry.id, entry.name)
          }
          if (fn.arguments) entry.args += String(fn.arguments)
        })
      }
      if (choice.finish_reason) finish = String(choice.finish_reason)
    }
    inline.flush()

    // A relay that emulates tools may hand the call back as text; recover it as a real call.
    const fromText = calls.size ? null : parseTextToolCalls(text, req.tools.map((t) => t.name))
    if (fromText) text = fromText.text

    const content: Block[] = []
    if (reasoning) content.push({ type: 'thinking', thinking: reasoning })
    if (text) content.push({ type: 'text', text })
    fromText?.calls.forEach((c, i) => {
      const id = `call_text_${Date.now()}_${i}`
      h?.onToolStart?.(id, c.name)
      content.push({ type: 'tool_use', id, name: c.name, input: c.input, inputError: c.inputError })
    })
    for (const [, call] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      let input: Record<string, unknown> = {}
      let inputError: string | undefined
      if (call.args.trim()) {
        try {
          const parsed = JSON.parse(call.args)
          input = parsed && typeof parsed === 'object' ? parsed : { value: parsed }
        } catch {
          inputError = 'Tool arguments were not valid JSON (possibly cut off). Re-issue the call.'
        }
      }
      content.push({ type: 'tool_use', id: call.id, name: call.name, input, inputError })
    }
    const hasTools = calls.size > 0 || !!fromText
    return {
      content,
      reasoning: reasoning || undefined,
      stopReason: mapFinish(finish, hasTools),
      usage
    }
  }
}

/** SDK client shared by both OpenAI protocols (/chat/completions and /responses). */
export function createOpenAI(profile: ModelProfile, apiKey: string): OpenAI {
  return new OpenAI({
    apiKey: apiKey || 'none',
    baseURL: profile.baseUrl || undefined,
    maxRetries: 0,
    timeout: 15 * 60 * 1000,
    defaultHeaders: profile.impersonate === 'claude-code' ? { ...claudeCodeHeaders(), ...profile.extraHeaders } : profile.extraHeaders
  })
}

/**
 * Some servers (Kimi, Qwen, GLM behind many relays) leave the reasoning inline in `content` as
 * `<think>…</think>`. Splits it out of the stream, holding back a tag that is cut between chunks.
 */
export class InlineThinkSplitter {
  private buf = ''
  private inThink = false

  constructor(private readonly emit: (kind: 'text' | 'thinking', delta: string) => void) {}

  push(chunk: string): void {
    this.buf += chunk
    for (;;) {
      const tag = this.inThink ? '</think>' : '<think>'
      const kind = this.inThink ? 'thinking' : 'text'
      const idx = this.buf.indexOf(tag)
      if (idx >= 0) {
        if (idx > 0) this.emit(kind, this.buf.slice(0, idx))
        this.buf = this.buf.slice(idx + tag.length)
        this.inThink = !this.inThink
        continue
      }
      let keep = 0
      for (let k = Math.min(tag.length - 1, this.buf.length); k > 0; k--)
        if (this.buf.endsWith(tag.slice(0, k))) {
          keep = k
          break
        }
      if (this.buf.length > keep) this.emit(kind, this.buf.slice(0, this.buf.length - keep))
      this.buf = this.buf.slice(this.buf.length - keep)
      return
    }
  }

  flush(): void {
    if (this.buf) this.emit(this.inThink ? 'thinking' : 'text', this.buf)
    this.buf = ''
  }
}

/** Removes inline `<think>…</think>` (or an unclosed trailing `<think>…`) from replayed assistant text. */
export function stripInlineThink(text: string): string {
  return text.includes('<think>') ? text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim() : text
}

function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

function mapFinish(f: string | null, hasTools: boolean): StopReason {
  if (f === 'length') return 'max_tokens'
  if (f === 'content_filter') return 'refusal'
  if (hasTools) return 'tool_use'
  if (f === 'stop' || f === null) return 'end_turn'
  if (f === 'tool_calls' || f === 'function_call') return 'tool_use'
  return 'end_turn'
}

export function toOpenAIMessages(system: string, messages: Msg[]): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }]
  for (const m of messages) {
    if (m.role === 'assistant') {
      // Older turns may still hold inline <think> text (and the garbage some relays emit inside it).
      const text = replayText(stripInlineThink(m.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('')))
      const toolCalls = m.content
        .filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use')
        .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }))
      // An empty turn is left out (a placeholder text would be imitated); the user turns around it merge below.
      if (!text && !toolCalls.length) continue
      const msg: Record<string, unknown> = { role: 'assistant', content: text || null }
      if (toolCalls.length) msg.tool_calls = toolCalls
      // Providers that emitted reasoning_content (DeepSeek, Kimi, ...) expect it back inside tool loops.
      if (m.reasoning) msg.reasoning_content = m.reasoning
      out.push(msg)
    } else {
      const texts: string[] = []
      for (const b of m.content) {
        if (b.type === 'tool_result') out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? '[ERROR] ' : '') + (b.content || '(empty)') })
        else if (b.type === 'text' && b.text) texts.push(b.text)
      }
      if (!texts.length) continue
      const prev = out[out.length - 1] as { role?: string; content?: unknown } | undefined
      if (prev?.role === 'user' && typeof prev.content === 'string') prev.content += '\n\n' + texts.join('\n\n')
      else out.push({ role: 'user', content: texts.join('\n\n') })
    }
  }
  return out
}

export function normalizeError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err
  if (err instanceof OpenAI.APIUserAbortError) return new ProviderError('Aborted', undefined, false, undefined, 'aborted')
  if (err instanceof OpenAI.APIConnectionError) return new ProviderError(`Network error: ${err.message}`, undefined, true, undefined, 'network')
  if (err instanceof OpenAI.APIError) {
    const status = err.status
    // Validation errors often list the offending fields next to a generic message (zod-style
    // `details: [{path, message}]`); without them "invalid request fields" says nothing.
    const details = (err.error as { details?: Array<{ path?: unknown; message?: unknown }> } | undefined)?.details
    const fields = Array.isArray(details) && details.length ? ` [${details.slice(0, 5).map((d) => `${String(d.path || '(body)')}: ${String(d.message ?? '')}`).join('; ')}]` : ''
    const msg = (err.message || String(err)) + fields
    let retryAfter: number | undefined
    const ra = err.headers?.get?.('retry-after')
    if (ra && !Number.isNaN(Number(ra))) retryAfter = Number(ra) * 1000
    const byStatus = classifyHttpError(status, msg, retryAfter)
    if (byStatus) return byStatus
    if (status === 400 && /context|too long|maximum.*tokens|too many tokens/i.test(msg)) return new ProviderError(msg, status, false, undefined, 'context')
    if (status === 408 || status === 409 || (status !== undefined && status >= 500)) return new ProviderError(`Server error (${status}): ${msg}`, status, true, retryAfter, 'server')
    return new ProviderError(`API error (${status}): ${msg}`, status, false, undefined, 'bad_request')
  }
  const e = err as Error
  if (e?.name === 'AbortError') return new ProviderError('Aborted', undefined, false, undefined, 'aborted')
  return new ProviderError(e?.message ?? String(err), undefined, true, undefined, 'network')
}
