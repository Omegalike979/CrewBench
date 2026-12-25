import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface MockReply {
  text?: string
  reasoning?: string
  tools?: Array<{ name: string; args: Record<string, unknown> }>
  usage?: { prompt: number; completion: number }
  /** Override finish_reason (chat/completions), e.g. 'tool_calls' with no calls - a relay that lost them. */
  finish?: string
  /** Wait before answering (to observe "thinking" states in the UI). */
  delayMs?: number
  /** Respond with an HTTP error instead of a stream. */
  status?: number
  error?: string
  /** zod-style field list some gateways add next to the message. */
  errorDetails?: Array<{ path: string; message: string }>
}

export type MockHandler = (req: { model: string; messages: Array<Record<string, unknown>>; body: Record<string, unknown> }) => MockReply

/**
 * A tiny OpenAI-compatible /chat/completions server that streams scripted replies.
 * Each model id has its own queue of handlers; when the queue is empty it answers with plain text.
 */
export class MockLLM {
  private server: Server | null = null
  private queues = new Map<string, MockHandler[]>()
  readonly requests: Array<{ model: string; url: string; body: Record<string, unknown>; headers: Record<string, unknown> }> = []
  url = ''

  script(model: string, ...handlers: Array<MockHandler | MockReply>): void {
    const q = this.queues.get(model) ?? []
    for (const h of handlers) q.push(typeof h === 'function' ? h : () => h)
    this.queues.set(model, q)
  }

  pending(model: string): number {
    return this.queues.get(model)?.length ?? 0
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>
        const model = String(body.model)
        this.requests.push({ model, url: req.url ?? '', body, headers: req.headers })
        const handler = this.queues.get(model)?.shift()
        const reply: MockReply = handler
          ? handler({ model, messages: (body.messages ?? body.input) as Array<Record<string, unknown>>, body })
          : { text: '[idle] Nothing more to do.' }
        if (reply.delayMs) setTimeout(() => this.respond(req.url ?? '', res, model, reply), reply.delayMs)
        else this.respond(req.url ?? '', res, model, reply)
      })
    })
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', () => r()))
    this.url = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}/v1`
  }

  private respond(url: string, res: import('node:http').ServerResponse, model: string, reply: MockReply): void {
    if (reply.status) {
      res.writeHead(reply.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: reply.error ?? 'error', details: reply.errorDetails } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    if (url.endsWith('/messages')) {
      this.anthropicStream(res, model, reply)
      return
    }
    if (url.endsWith('/responses')) {
      this.responsesStream(res, model, reply)
      return
    }
    const send = (obj: unknown): void => {
      res.write(`data: ${JSON.stringify(obj)}\n\n`)
    }
    const base = { id: 'x', object: 'chat.completion.chunk', created: 0, model }
    if (reply.reasoning) send({ ...base, choices: [{ index: 0, delta: { reasoning_content: reply.reasoning } }] })
    if (reply.text) {
      // stream in two pieces to exercise delta handling
      const half = Math.ceil(reply.text.length / 2)
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: reply.text.slice(0, half) } }] })
      send({ ...base, choices: [{ index: 0, delta: { content: reply.text.slice(half) } }] })
    }
    reply.tools?.forEach((t, i) => {
      const args = JSON.stringify(t.args)
      send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: `call_${Date.now()}_${i}`, type: 'function', function: { name: t.name, arguments: '' } }] } }] })
      send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: args } }] } }] })
    })
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: reply.finish ?? (reply.tools?.length ? 'tool_calls' : 'stop') }] })
    send({ ...base, choices: [], usage: { prompt_tokens: reply.usage?.prompt ?? 1000, completion_tokens: reply.usage?.completion ?? 50 } })
    res.write('data: [DONE]\n\n')
    res.end()
  }

  private anthropicStream(res: import('node:http').ServerResponse, model: string, reply: MockReply): void {
    const ev = (type: string, data: Record<string, unknown>): void => {
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    }
    ev('message_start', {
      message: {
        id: 'msg_' + Date.now(),
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: reply.usage?.prompt ?? 900, output_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 }
      }
    })
    let index = 0
    if (reply.reasoning) {
      ev('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } })
      ev('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: reply.reasoning } })
      ev('content_block_delta', { index, delta: { type: 'signature_delta', signature: 'sig-' + index } })
      ev('content_block_stop', { index })
      index++
    }
    if (reply.text) {
      ev('content_block_start', { index, content_block: { type: 'text', text: '' } })
      ev('content_block_delta', { index, delta: { type: 'text_delta', text: reply.text } })
      ev('content_block_stop', { index })
      index++
    }
    for (const t of reply.tools ?? []) {
      ev('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${index}`, name: t.name, input: {} } })
      const json = JSON.stringify(t.args)
      const cut = Math.floor(json.length / 2)
      ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(0, cut) } })
      ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(cut) } })
      ev('content_block_stop', { index })
      index++
    }
    ev('message_delta', { delta: { stop_reason: reply.tools?.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: reply.usage?.completion ?? 40 } })
    ev('message_stop', {})
    res.end()
  }

  /** OpenAI Responses API stream: reasoning summary (+ encrypted_content), text, function calls, usage. */
  private responsesStream(res: import('node:http').ServerResponse, model: string, reply: MockReply): void {
    let seq = 0
    const ev = (type: string, data: Record<string, unknown>): void => {
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`)
    }
    const id = 'resp_' + Date.now()
    ev('response.created', { response: { id, object: 'response', model, status: 'in_progress', output: [] } })
    const output: Array<Record<string, unknown>> = []
    if (reply.reasoning) {
      const index = output.length
      const item = { id: `rs_${index}`, type: 'reasoning', summary: [] as unknown[] }
      ev('response.output_item.added', { output_index: index, item })
      // two summary parts to exercise paragraph handling
      const parts = reply.reasoning.split('\n\n')
      parts.forEach((part, s) => {
        ev('response.reasoning_summary_part.added', { item_id: item.id, output_index: index, summary_index: s, part: { type: 'summary_text', text: '' } })
        ev('response.reasoning_summary_text.delta', { item_id: item.id, output_index: index, summary_index: s, delta: part })
      })
      const done = { ...item, summary: parts.map((text) => ({ type: 'summary_text', text })), encrypted_content: `enc-${model}-${index}` }
      ev('response.output_item.done', { output_index: index, item: done })
      output.push(done)
    }
    if (reply.text) {
      const index = output.length
      const item = { id: `msg_${index}`, type: 'message', role: 'assistant', status: 'in_progress', content: [] as unknown[] }
      ev('response.output_item.added', { output_index: index, item })
      const half = Math.ceil(reply.text.length / 2)
      ev('response.output_text.delta', { item_id: item.id, output_index: index, content_index: 0, delta: reply.text.slice(0, half) })
      ev('response.output_text.delta', { item_id: item.id, output_index: index, content_index: 0, delta: reply.text.slice(half) })
      const done = { ...item, status: 'completed', content: [{ type: 'output_text', text: reply.text, annotations: [] }] }
      ev('response.output_item.done', { output_index: index, item: done })
      output.push(done)
    }
    for (const t of reply.tools ?? []) {
      const index = output.length
      const item = { id: `fc_${index}`, type: 'function_call', call_id: `call_${Date.now()}_${index}`, name: t.name, arguments: '', status: 'in_progress' }
      ev('response.output_item.added', { output_index: index, item })
      const json = JSON.stringify(t.args)
      const cut = Math.floor(json.length / 2)
      ev('response.function_call_arguments.delta', { item_id: item.id, output_index: index, delta: json.slice(0, cut) })
      ev('response.function_call_arguments.delta', { item_id: item.id, output_index: index, delta: json.slice(cut) })
      const done = { ...item, arguments: json, status: 'completed' }
      ev('response.output_item.done', { output_index: index, item: done })
      output.push(done)
    }
    const prompt = reply.usage?.prompt ?? 1000
    ev('response.completed', {
      response: {
        id,
        object: 'response',
        model,
        status: 'completed',
        output,
        usage: { input_tokens: prompt, input_tokens_details: { cached_tokens: 400 }, output_tokens: reply.usage?.completion ?? 50, output_tokens_details: { reasoning_tokens: 10 } }
      }
    })
    res.end()
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => this.server?.close(() => r()))
  }
}

/** Text of the last user-side content in an OpenAI message list (events, tool results). */
export function lastUserText(messages: Array<Record<string, unknown>>): string {
  const out: string[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'assistant') break
    out.unshift(String(m.content ?? ''))
  }
  return out.join('\n')
}

/** Text of the trailing user-side items in a Responses API input list (user messages, function_call_output). */
export function lastUserTextResponses(input: Array<Record<string, unknown>>): string {
  const out: string[] = []
  for (let i = input.length - 1; i >= 0; i--) {
    const it = input[i]
    if (it.type === 'function_call_output') out.unshift(String(it.output ?? ''))
    else if (it.role === 'user') out.unshift(String(it.content ?? ''))
    else break
  }
  return out.join('\n')
}

/** Text of the trailing user turn in an Anthropic message list (text blocks + tool results). */
export function lastUserTextAnthropic(messages: Array<Record<string, unknown>>): string {
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'user') return ''
  const content = last.content as Array<Record<string, unknown>> | string
  if (typeof content === 'string') return content
  return content.map((b) => (b.type === 'text' ? String(b.text) : b.type === 'tool_result' ? String(b.content) : '')).join('\n')
}
