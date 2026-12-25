/**
 * Some relays "emulate" function calling: they describe the tools to the model in the prompt and
 * are supposed to turn its textual call back into a real one - but often don't, so the call arrives
 * as plain text. These are the formats seen in practice:
 *
 *   <name>send_message</name>
 *   <arguments>{"chat": "general", "text": "hi"}</arguments>        (optionally inside <tool_call>…</tool_call>)
 *
 *   <tool_call>{"name": "send_message", "arguments": {...}}</tool_call>   (Hermes / Qwen style)
 *
 * Only calls to tools the request actually offered are recovered, so ordinary text that merely
 * talks about tags is left alone.
 */

export interface TextToolCall {
  name: string
  input: Record<string, unknown>
  inputError?: string
}

const WRAPPER = '(?:tool_call|function_call|invoke)'
const NAME_ARGS_RE = new RegExp(`(?:<${WRAPPER}>\\s*)?<name>\\s*([\\w.-]+)\\s*</name>\\s*<arguments>([\\s\\S]*?)</arguments>(?:\\s*</${WRAPPER}>)?`, 'g')
const JSON_CALL_RE = /<tool_call>([\s\S]*?)<\/tool_call>/g

function parseArgs(raw: unknown): Pick<TextToolCall, 'input' | 'inputError'> {
  let v = raw
  for (let i = 0; i < 2 && typeof v === 'string'; i++) {
    const s = v.trim()
    if (!s) return { input: {} }
    try {
      v = JSON.parse(s)
    } catch {
      return { input: {}, inputError: 'Tool arguments were not valid JSON. Re-issue the call.' }
    }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? { input: v as Record<string, unknown> } : { input: {}, inputError: 'Tool arguments must be a JSON object. Re-issue the call.' }
}

export function parseTextToolCalls(text: string, toolNames: string[]): { text: string; calls: TextToolCall[] } | null {
  if (!text.includes('<') || toolNames.length === 0) return null
  const known = new Set(toolNames)
  const calls: TextToolCall[] = []
  let rest = text.replace(NAME_ARGS_RE, (full, name: string, args: string) => {
    if (!known.has(name)) return full
    calls.push({ name, ...parseArgs(args) })
    return ''
  })
  rest = rest.replace(JSON_CALL_RE, (full, body: string) => {
    let obj: { name?: unknown; arguments?: unknown; parameters?: unknown }
    try {
      obj = JSON.parse(body.trim())
    } catch {
      return full
    }
    if (typeof obj?.name !== 'string' || !known.has(obj.name)) return full
    calls.push({ name: obj.name, ...parseArgs(obj.arguments ?? obj.parameters ?? {}) })
    return ''
  })
  if (calls.length === 0) return null
  // Leftover wrapper tags ("</tool_call>" on its own) are noise from the same failed conversion.
  return { text: rest.replace(new RegExp(`</?${WRAPPER}>`, 'g'), '').trim(), calls }
}
