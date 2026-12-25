// Types shared between the Electron main process (engine) and the renderer (UI).

export type ProviderKind = 'anthropic' | 'openai'
export type PermissionMode = 'read-only' | 'auto' | 'full'
export type Effort = 'default' | 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type ContextEconomyLevel = 'low' | 'medium' | 'moderate' | 'high' | 'very-high' | 'extreme'
export type ContextEconomyFocus = 'standard' | 'system' | 'messages' | 'tools' | 'memory'

export interface ContextEconomyConfig {
  enabled: boolean
  level: ContextEconomyLevel
  focus: ContextEconomyFocus
}

/** A saved model connection in the global library (API key is stored separately, encrypted). */
export interface ModelProfile {
  id: string
  name: string
  provider: ProviderKind
  baseUrl: string
  model: string
  hasKey: boolean
  contextWindow: number
  maxOutputTokens: number
  color: string
  /** Anthropic: adaptive thinking on/off (off = the `thinking` param is omitted). */
  thinking: 'adaptive' | 'off'
  /** Anthropic `output_config.effort` / OpenAI `reasoning_effort`. */
  effort: Effort
  /** Anthropic: automatic prompt caching (top-level cache_control). */
  promptCaching: boolean
  /** Anthropic: first-party-only extras (refusal fallbacks, thinking binding controls, eager tool streaming). */
  officialExtras: boolean
  /** Optional price per 1M tokens, used only for the cost estimate in the UI. */
  priceInput?: number
  priceOutput?: number
  extraHeaders?: Record<string, string>
  /**
   * OpenAI protocol only: which endpoint to call. `/chat/completions` (default) is what almost every
   * compatible server speaks; `/responses` is OpenAI's newer API - some models (e.g. gpt-6-astra)
   * only allow function tools together with reasoning_effort there.
   */
  openaiApi?: 'chat' | 'responses'
  /**
   * Anthropic protocol only: how the key is sent. The official API uses `x-api-key`; many relays
   * (agentrouter, one-api/new-api, Claude Code-style ANTHROPIC_AUTH_TOKEN setups) expect
   * `Authorization: Bearer`. Default: x-api-key for api.anthropic.com, both headers elsewhere.
   */
  authHeader?: 'x-api-key' | 'bearer' | 'both'
  /**
   * Send requests the way Claude Code does (User-Agent, x-app, beta flags, its system prompt line,
   * metadata.user_id). Relays such as AgentRouter only serve known coding-agent clients.
   */
  impersonate?: 'claude-code'
}

export interface ProjectMeta {
  id: string
  name: string
  workspace: string
  createdAt: number
  lastOpenedAt: number
}

/** A model connected to a project. */
export interface MemberConfig {
  agentId: string
  profileId: string
  name: string
  handle: string
  color: string
  permission: PermissionMode
  dnd: boolean
  paused: boolean
  /** Per-project, per-agent context budget. Missing on older projects means disabled. */
  contextEconomy?: ContextEconomyConfig
  joinedAt: number
}

export type ChatKind = 'general' | 'dm' | 'group'

export interface Chat {
  id: string
  kind: ChatKind
  name: string
  /** Agent ids. The user can see and write to every chat. */
  members: string[]
  createdBy: string // 'user' | agentId
  createdAt: number
  topic?: string
  dmAgentId?: string
}

export const USER_ID = 'user'
export const SYSTEM_ID = 'system'

export interface ChatMessage {
  id: string
  chatId: string
  seq: number
  author: string // 'user' | 'system' | agentId
  text: string
  ts: number
  mentions: string[] // agent ids (+ 'user')
  kind: 'text' | 'event'
}

export type Activity =
  | 'idle'
  | 'thinking'
  | 'writing'
  | 'tool'
  | 'waiting_approval'
  | 'compacting'
  | 'retrying'
  | 'error'
  | 'paused'

export interface TokenStats {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Size of the current context window usage (last request). */
  context: number
  contextWindow: number
  requests: number
  compactions: number
}

export interface Todo {
  content: string
  status: 'pending' | 'in_progress' | 'done'
}

export interface AgentState {
  agentId: string
  /** 'working' or a chat id. */
  location: string
  statusNote?: string
  activity: Activity
  activityDetail?: string
  /** Chat the agent is currently reacting to (drives "thinking…" indicators). */
  focusChat?: string
  tokens: TokenStats
  todos: Todo[]
  queued: number
}

export type LogItem =
  | { id: string; kind: 'inbox'; ts: number; text: string }
  | { id: string; kind: 'thinking'; ts: number; text: string; streaming?: boolean }
  | { id: string; kind: 'text'; ts: number; text: string; streaming?: boolean }
  | {
      id: string
      kind: 'tool'
      ts: number
      name: string
      input: unknown
      title: string
      status: 'running' | 'ok' | 'error' | 'denied'
      output?: string
      diff?: string
    }
  | { id: string; kind: 'error'; ts: number; text: string }
  | { id: string; kind: 'compaction'; ts: number; before: number; after: number; summary: string }

export interface ApprovalRequest {
  id: string
  agentId: string
  tool: string
  title: string
  detail: string
  ts: number
  /** Suggested scope for "allow for the session", e.g. a command prefix. */
  sessionScope?: string
}

export type ApprovalDecision = 'allow' | 'allow-session' | 'deny'

export interface ProjectEvent {
  id: string
  ts: number
  level: 'info' | 'warn' | 'error'
  agentId?: string
  text: string
}

export interface CommandRun {
  id: string
  agentId: string
  command: string
  cwd: string
  startedAt: number
  endedAt?: number
  exitCode?: number | null
  status: 'running' | 'done' | 'killed' | 'timeout' | 'error'
  background: boolean
  output: string
}

export interface ProjectSnapshot {
  meta: ProjectMeta
  members: MemberConfig[]
  chats: Chat[]
  messages: Record<string, ChatMessage[]>
  hasMoreMessages: Record<string, boolean>
  agents: Record<string, AgentState>
  logs: Record<string, LogItem[]>
  approvals: ApprovalRequest[]
  events: ProjectEvent[]
  commands: CommandRun[]
  unread: Record<string, number>
}

export type Language = 'en' | 'ru'

export interface AppSettings {
  /** Interface language. The models always get English instructions and answer in the user's language. */
  language: Language
  shell: 'auto' | 'powershell' | 'bash' | 'cmd'
  /** Auto-compact when context usage exceeds this share of the window. */
  autoCompactPercent: number
  /** Safety valve against runaway loops. */
  maxStepsPerTurn: number
  userName: string
}

export interface FileEntry {
  name: string
  path: string // relative to workspace, forward slashes
  dir: boolean
}

/** Events pushed from main to renderer. */
export type CrewEvent =
  | { type: 'project:opened'; snapshot: ProjectSnapshot }
  | { type: 'project:closed' }
  | { type: 'members'; members: MemberConfig[] }
  | { type: 'chat:upsert'; chat: Chat }
  | { type: 'chat:removed'; chatId: string }
  | { type: 'message'; message: ChatMessage }
  | { type: 'unread'; unread: Record<string, number> }
  | { type: 'agent'; state: AgentState }
  | { type: 'log:upsert'; agentId: string; item: LogItem }
  | { type: 'log:delta'; agentId: string; itemId: string; delta: string }
  | { type: 'log:reset'; agentId: string; items: LogItem[] }
  | { type: 'approval:add'; approval: ApprovalRequest }
  | { type: 'approval:remove'; id: string }
  | { type: 'event'; event: ProjectEvent }
  | { type: 'command'; run: CommandRun }
  | { type: 'files:changed' }
  | { type: 'library'; profiles: ModelProfile[] }
  | { type: 'toast'; level: 'info' | 'warn' | 'error'; text: string }

export interface NewProfileInput extends Omit<ModelProfile, 'id' | 'hasKey'> {
  id?: string
}

export interface CommandResult {
  ok: boolean
  text: string
}
