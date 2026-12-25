// Provider-neutral conversation format (Anthropic-shaped, since it is the richer one).

export type Block =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown>; inputError?: string }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }

export interface Msg {
  role: 'user' | 'assistant'
  content: Block[]
  /**
   * Anthropic assistant turns keep the exact content returned by the API (thinking signatures,
   * fallback blocks, ...) so it can be replayed byte-for-byte - the history stays append-only.
   */
  anthropicRaw?: unknown[]
  /** OpenAI-compatible reasoning text that some providers want echoed back during tool loops. */
  reasoning?: string
  /**
   * OpenAI /responses: the turn's reasoning items (with encrypted_content, since requests use
   * store=false), replayed ahead of its text and tool calls so the model keeps its chain of thought.
   */
  openaiItems?: unknown[]
}

export interface ToolSpec {
  name: string
  description: string
  schema: Record<string, unknown>
}

export interface Usage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'other'

export interface LLMResponse {
  content: Block[]
  anthropicRaw?: unknown[]
  reasoning?: string
  openaiItems?: unknown[]
  stopReason: StopReason
  stopDetail?: string
  usage: Usage
}

export interface StreamHandlers {
  onThinking?(delta: string): void
  onText?(delta: string): void
  onToolStart?(id: string, name: string): void
  /** Called when a new content block starts, so the UI can split thinking/text items. */
  onBlockBoundary?(): void
}

export interface LLMRequest {
  system: string
  messages: Msg[]
  tools: ToolSpec[]
  maxTokens: number
  toolChoice?: 'auto' | 'none'
  signal: AbortSignal
  handlers?: StreamHandlers
}

export interface LLMClient {
  complete(req: LLMRequest): Promise<LLMResponse>
}

/** Normalized provider error so the agent loop can decide whether to retry. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
    readonly kind:
      | 'auth'
      | 'rate'
      | 'quota'
      | 'unavailable'
      | 'bad_request'
      | 'context'
      | 'thinking_binding'
      | 'network'
      | 'server'
      | 'aborted'
      | 'other' = 'other'
  ) {
    super(message)
  }
}

/**
 * An answer that only echoes a placeholder like "(no output)". Replaying empty turns as such text
 * teaches a model to answer with it (seen with DeepSeek), so empty turns are dropped from replays
 * and these answers count as empty.
 */
export const PLACEHOLDER_TEXT_RE = /^\s*\((no output|empty)\)\s*(<\/?tool_call>\s*)*$/i

/** Assistant text as it should be replayed: placeholders count as nothing. */
export function replayText(text: string): string {
  return PLACEHOLDER_TEXT_RE.test(text) ? '' : text
}

/** Out of money rather than too fast - retrying won't help (relays often send it as 429 or 403). */
const QUOTA_RE = /insufficient[_ ]?(quota|balance|credits?|funds)|quota\b.*\b(exceeded|exhausted)|out of (credits|quota)|\bbalance\b|billing|budget|payment required|credits?\b.*\b(exhausted|depleted|run out)/i
const AUTH_RE = /api[_ -]?key|token|auth|credential|unauthori[sz]ed|invalid.*key|forbidden: key/i

/** Status handling shared by both protocols (401/402/403/429); null leaves the rest to the caller. */
export function classifyHttpError(status: number | undefined, msg: string, retryAfterMs?: number): ProviderError | null {
  if (status === 402 || ((status === 429 || status === 403) && QUOTA_RE.test(msg)))
    return new ProviderError(`Out of quota/credits at the provider (${status}): ${msg}`, status, false, undefined, 'quota')
  if (status === 401 || (status === 403 && AUTH_RE.test(msg))) return new ProviderError(`Authentication failed (${status}): ${msg}`, status, false, undefined, 'auth')
  if (status === 403) return new ProviderError(`The provider refused access to this model (403): ${msg}`, status, false, undefined, 'unavailable')
  if (status === 429) return new ProviderError(`Rate limited (429): ${msg}`, status, true, retryAfterMs, 'rate')
  return null
}
