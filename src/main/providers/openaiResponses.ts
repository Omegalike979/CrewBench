import type OpenAI from 'openai'
import type { ModelProfile } from '@shared/types'
import { CLAUDE_CODE_SYSTEM } from './claudeCode'
import { createOpenAI, normalizeError } from './openai'
import { parseTextToolCalls } from './textTools'
import { ProviderError, replayText } from './types'
import type { Block, LLMClient, LLMRequest, LLMResponse, Msg, StopReason } from './types'

type Json = Record<string, unknown>

/**
 * OpenAI Responses API (/responses). Unlike /chat/completions it allows function tools together with
 * reasoning effort on every reasoning model and streams reasoning summaries. Requests are stateless
 * (store=false): the whole history is sent each time and reasoning is carried over as encrypted items.
 */
export class OpenAIResponsesClient implements LLMClient {
  private readonly client: OpenAI
  private storeSupported = true
  private includeSupported = true
  private summarySupported = true
  private effortSupported = true
  private maxTokensSupported = true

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
      if (e.kind === 'bad_request') {
        const m = e.message
        // Replayed reasoning the server can't decrypt (other org/model, expired): the agent drops it and retries.
        if (/encrypted.content/i.test(m) && !/include/i.test(m) && req.messages.some((x) => x.openaiItems?.length))
          throw new ProviderError(m, e.status, false, undefined, 'thinking_binding')
        // Compatible servers differ in which optional parameters they accept: drop the rejected one and retry.
        let dropped = false
        if (this.includeSupported && /include|encrypted.content/i.test(m)) dropped = !(this.includeSupported = false)
        else if (this.summarySupported && /summary/i.test(m)) dropped = !(this.summarySupported = false)
        else if (this.effortSupported && /reasoning|effort/i.test(m)) dropped = !(this.effortSupported = false)
        else if (this.storeSupported && /\bstore\b/i.test(m)) dropped = !(this.storeSupported = false)
        else if (this.maxTokensSupported && /max_output_tokens/i.test(m)) dropped = !(this.maxTokensSupported = false)
        if (dropped) return this.complete(req)
      }
      throw e
    }
  }

  private async run(req: LLMRequest): Promise<LLMResponse> {
    const p = this.profile
    const params: Json = {
      model: p.model,
      stream: true,
      instructions: p.impersonate === 'claude-code' ? `${CLAUDE_CODE_SYSTEM}\n\n${req.system}` : req.system,
      input: toResponsesInput(req.messages)
    }
    if (this.storeSupported) params.store = false
    if (this.includeSupported) params.include = ['reasoning.encrypted_content']
    if (req.tools.length) {
      // strict defaults to true on /responses, which our free-form schemas don't satisfy.
      params.tools = req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.schema, strict: false }))
      if (req.toolChoice === 'none') params.tool_choice = 'none'
    }
    if (this.maxTokensSupported) params.max_output_tokens = req.maxTokens
    const reasoning: Json = {}
    if (p.effort !== 'default' && this.effortSupported) reasoning.effort = p.effort === 'max' ? 'xhigh' : p.effort
    if (p.effort !== 'none' && this.summarySupported) reasoning.summary = 'auto'
    if (Object.keys(reasoning).length) params.reasoning = reasoning

    const h = req.handlers
    let text = ''
    let thinking = ''
    let refusal = ''
    let lastKind: 'text' | 'thinking' | null = null
    let lastThinkingPart = ''
    let final: Json | null = null
    const calls = new Map<number, { id: string; name: string; args: string }>()
    const items = new Map<number, Json>()

    const onThinking = (part: string, delta: string): void => {
      if (!delta) return
      // Summary parts are separate paragraphs.
      if (thinking && part !== lastThinkingPart) delta = '\n\n' + delta
      lastThinkingPart = part
      if (lastKind !== 'thinking') h?.onBlockBoundary?.()
      lastKind = 'thinking'
      thinking += delta
      h?.onThinking?.(delta)
    }
    const onText = (delta: string): void => {
      if (!delta) return
      if (lastKind !== 'text') h?.onBlockBoundary?.()
      lastKind = 'text'
      text += delta
      h?.onText?.(delta)
    }
    const upsertCall = (index: number, item: Json): void => {
      const entry = calls.get(index) ?? { id: '', name: '', args: '' }
      const first = !calls.has(index)
      entry.id = String(item.call_id ?? item.id ?? (entry.id || `call_${Date.now()}_${index}`))
      if (item.name) entry.name = String(item.name)
      if (typeof item.arguments === 'string' && item.arguments) entry.args = item.arguments
      calls.set(index, entry)
      if (first && entry.name) h?.onToolStart?.(entry.id, entry.name)
    }

    const stream = (await this.client.responses.create(params as never, { signal: req.signal })) as unknown as AsyncIterable<Json>
    for await (const ev of stream) {
      const index = Number(ev.output_index ?? 0)
      switch (ev.type) {
        case 'response.output_item.added': {
          const item = (ev.item ?? {}) as Json
          if (item.type === 'function_call') upsertCall(index, item)
          break
        }
        case 'response.output_item.done': {
          const item = (ev.item ?? {}) as Json
          items.set(index, item)
          if (item.type === 'function_call') upsertCall(index, item)
          break
        }
        case 'response.function_call_arguments.delta': {
          const entry = calls.get(index)
          if (entry) entry.args += String(ev.delta ?? '')
          break
        }
        case 'response.reasoning_summary_text.delta':
          onThinking(`s${index}:${ev.summary_index ?? 0}`, String(ev.delta ?? ''))
          break
        case 'response.reasoning_text.delta':
          // Raw reasoning (open-weight models behind vLLM and the like).
          onThinking(`r${index}:${ev.content_index ?? 0}`, String(ev.delta ?? ''))
          break
        case 'response.output_text.delta':
          onText(String(ev.delta ?? ''))
          break
        case 'response.refusal.delta':
          refusal += String(ev.delta ?? '')
          onText(String(ev.delta ?? ''))
          break
        case 'response.completed':
        case 'response.incomplete':
          final = (ev.response ?? null) as Json | null
          break
        case 'response.failed':
          throw streamError(((ev.response ?? {}) as Json).error as Json | undefined)
        case 'error':
          throw streamError(ev)
      }
    }

    // Servers that skip per-item events still return the full output with the final response.
    const output = items.size ? [...items.entries()].sort((a, b) => a[0] - b[0]).map(([, it]) => it) : ((final?.output as Json[] | undefined) ?? [])
    if (!items.size) output.forEach((item, i) => item.type === 'function_call' && upsertCall(i, item))
    if (!text) for (const item of output) if (item.type === 'message') onText(messageText(item))
    if (!thinking)
      output.forEach((item, i) => {
        if (item.type === 'reasoning') ((item.summary as Json[] | undefined) ?? []).forEach((s, j) => onThinking(`f${i}:${j}`, String(s.text ?? '')))
      })

    // A relay that emulates tools may hand the call back as text; recover it as a real call.
    const fromText = calls.size ? null : parseTextToolCalls(text, req.tools.map((t) => t.name))
    if (fromText) text = fromText.text

    const content: Block[] = []
    if (thinking) content.push({ type: 'thinking', thinking })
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

    // Only reasoning that can be replayed statelessly is kept; ids are omitted since nothing is stored server-side.
    const replay = output
      .filter((it) => it.type === 'reasoning' && typeof it.encrypted_content === 'string' && it.encrypted_content)
      .map((it) => ({ type: 'reasoning', summary: it.summary ?? [], encrypted_content: it.encrypted_content }))

    const u = (final?.usage ?? {}) as Json
    const cached = Number((u.input_tokens_details as Json | undefined)?.cached_tokens ?? 0)
    const incomplete = String(((final?.incomplete_details ?? {}) as Json).reason ?? '')
    return {
      content,
      reasoning: thinking || undefined,
      openaiItems: replay.length ? replay : undefined,
      stopReason: mapStop(final?.status as string | undefined, incomplete, Boolean(refusal), calls.size > 0 || !!fromText),
      stopDetail: refusal ? refusal.slice(0, 200) : incomplete || undefined,
      usage: { input: Math.max(0, Number(u.input_tokens ?? 0) - cached), output: Number(u.output_tokens ?? 0), cacheRead: cached, cacheWrite: 0 }
    }
  }
}

function mapStop(status: string | undefined, incomplete: string, refused: boolean, hasTools: boolean): StopReason {
  if (status === 'incomplete' && incomplete === 'max_output_tokens') return 'max_tokens'
  if (refused || incomplete === 'content_filter') return 'refusal'
  if (hasTools) return 'tool_use'
  return 'end_turn'
}

function messageText(item: Json): string {
  const parts = (item.content as Json[] | undefined) ?? []
  return parts
    .filter((c) => c.type === 'output_text')
    .map((c) => String(c.text ?? ''))
    .join('')
}

/** Errors reported inside the event stream (after the HTTP 200). */
function streamError(e: Json | undefined): ProviderError {
  const code = String(e?.code ?? '')
  const msg = String(e?.message ?? 'The response failed')
  if (/rate_limit/.test(code)) return new ProviderError(`Rate limited: ${msg}`, 429, true, undefined, 'rate')
  if (/context_length|context_window/.test(code) || /context|too long|maximum.*tokens|too many tokens/i.test(msg)) return new ProviderError(msg, 400, false, undefined, 'context')
  if (!code || /server_error|internal|overloaded|timeout/.test(code)) return new ProviderError(`Server error${code ? ` (${code})` : ''}: ${msg}`, undefined, true, undefined, 'server')
  return new ProviderError(`API error (${code}): ${msg}`, 400, false, undefined, 'bad_request')
}

export function toResponsesInput(messages: Msg[]): unknown[] {
  const out: unknown[] = []
  for (const m of messages) {
    if (m.role === 'assistant') {
      const text = replayText(m.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join(''))
      const toolUses = m.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use')
      // An empty turn is left out entirely (its reasoning would have no following item; a placeholder text gets imitated).
      if (!text && !toolUses.length) continue
      if (m.openaiItems?.length) out.push(...m.openaiItems)
      if (text) out.push({ type: 'message', role: 'assistant', content: text })
      for (const b of toolUses) out.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) })
    } else {
      const texts: string[] = []
      for (const b of m.content) {
        if (b.type === 'tool_result') out.push({ type: 'function_call_output', call_id: b.tool_use_id, output: (b.is_error ? '[ERROR] ' : '') + (b.content || '(empty)') })
        else if (b.type === 'text' && b.text) texts.push(b.text)
      }
      if (texts.length) out.push({ role: 'user', content: texts.join('\n\n') })
    }
  }
  return out
}
