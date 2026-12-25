import { randomUUID } from 'node:crypto'
import type { AgentState, ChatMessage, ContextEconomyConfig, LogItem, MemberConfig, PermissionMode, Todo, TokenStats } from '@shared/types'
import { contextEconomyLimit, normalizeContextEconomy } from '@shared/contextEconomy'
import { tr } from '@shared/i18n'
import { createClient, PLACEHOLDER_TEXT_RE, ProviderError } from '../providers'
import type { Block, LLMClient, LLMResponse, Msg, StreamHandlers } from '../providers'
import { getTool, toolSpecs, ToolInputError, type ToolContext } from '../tools'
import { buildSystemPrompt, compactionInstruction, RULES_UPDATE_NOTICE, RULES_VERSION } from './prompt'
import type { ProjectRuntime } from './project'
import { AgentMemory } from './agentMemory'
import { budgetHistory, economySystem, economyToolSpecs, rebuildEconomyEpoch } from './contextEconomy'

/**
 * user: the user wrote to this model directly (its dm or an @mention) - an answer is required.
 * user_team: the user wrote to the whole team - somebody on the team must answer, not necessarily this model.
 */
export type Priority = 'user' | 'user_team' | 'mention' | 'normal'

export type Inbound =
  | { kind: 'message'; msg: ChatMessage; delivery: 'full' | 'notice'; priority: Priority }
  /** wake=false: queued and shown on the next turn, but doesn't start one by itself. */
  | { kind: 'system'; text: string; wake?: boolean }

export interface AgentPersisted {
  history: Msg[]
  system: string | null
  readSeq: Record<string, number>
  tokens: TokenStats
  todos: Todo[]
  location: string
  statusNote?: string
  pendingReplies: string[]
  inbox: Inbound[]
  log: LogItem[]
  /** Version of the working rules this conversation's (frozen) system prompt was built with. */
  rulesVersion?: number
  contextEconomySignature?: string
  economyEverEnabled?: boolean
}

/** How long a new inbox item waits before waking an idle model (batches bursts of chatter). */
const WAKE_DELAY: Record<Priority | 'system', number> = { user: 20, user_team: 20, mention: 300, system: 400, normal: 1500 }
const INBOX_RANK: Record<Priority | 'system', number> = { user: 0, user_team: 1, system: 2, mention: 3, normal: 4 }

const LOG_LIMIT = 1500
const TOOL_RESULT_LIMIT = 60_000
const UI_OUTPUT_LIMIT = 20_000

function emptyTokens(contextWindow: number): TokenStats {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, context: 0, contextWindow, requests: 0, compactions: 0 }
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5)
}

function msgChars(m: Msg): number {
  let n = 0
  for (const b of m.content) {
    if (b.type === 'text') n += b.text.length
    else if (b.type === 'thinking') n += b.thinking.length
    else if (b.type === 'tool_use') n += JSON.stringify(b.input).length + 40
    else if (b.type === 'tool_result') n += b.content.length + 20
  }
  return n
}

/** How a model says "nothing to do right now" (see the system prompt). */
const IDLE_RE = /^\s*\[\s*idle\s*\]/i

function textOf(res: LLMResponse): string {
  return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
}

/** A tool-less answer whose text (or, without text, reasoning) is one character repeated, e.g. "!!!!!!!!". */
function isGarbage(res: LLMResponse): boolean {
  if (res.content.some((b) => b.type === 'tool_use')) return false
  const degenerate = (s: string): boolean => {
    const t = s.replace(/\s+/g, '')
    return t.length >= 8 && new Set(t).size <= 2
  }
  const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
  if (text.trim()) return degenerate(text)
  const thinking = res.content.map((b) => (b.type === 'thinking' ? b.thinking : '')).join('')
  return degenerate(thinking)
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(done, ms)
    function done(): void {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

function clock(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** One model on the team: its conversation, its inbox and its work loop. */
export class Agent {
  readonly id: string
  readonly memory: AgentMemory
  history: Msg[] = []
  system: string | null = null
  inbox: Inbound[] = []
  log: LogItem[] = []
  state: AgentState

  private readSeqs: Record<string, number> = {}
  /** Chats with an unanswered user message -> reminders already sent. */
  private pendingReplies = new Map<string, number>()
  /** Pending replies owed by the team as a whole: any teammate's answer in that chat settles them. */
  private teamReplies = new Set<string>()
  private sessionAllow = new Set<string>()
  private running = false
  private abort: AbortController | null = null
  private wakeTimer: NodeJS.Timeout | null = null
  private wakeAt = 0
  /** The model request in flight, if any: a user message may interrupt it until a tool call starts. */
  private modelCall: { toolStarted: boolean } | null = null
  private preemptRequested = false
  private rulesVersion = RULES_VERSION
  private stopRequested = false
  private compactRequest: { instructions?: string } | null = null
  private client: LLMClient | null = null
  private clientKey = ''
  private disposed = false
  /** Last known config, so a loop that is winding down after removal doesn't crash. */
  private lastMember: MemberConfig
  private contextEconomySignature = 'off'
  private economyEverEnabled = false

  constructor(
    private readonly project: ProjectRuntime,
    member: MemberConfig,
    persisted?: Partial<AgentPersisted>
  ) {
    this.id = member.agentId
    this.lastMember = member
    this.memory = new AgentMemory(project.memoryPath(this.id))
    const window = project.profileOf(member)?.contextWindow ?? 200_000
    const economy = normalizeContextEconomy(member.contextEconomy)
    this.state = {
      agentId: this.id,
      location: persisted?.location ?? 'general',
      statusNote: persisted?.statusNote,
      activity: member.paused ? 'paused' : 'idle',
      tokens: { ...emptyTokens(window), ...(persisted?.tokens ?? {}), contextWindow: economy.enabled ? Math.min(window, contextEconomyLimit(economy)) : window },
      todos: persisted?.todos ?? [],
      queued: 0
    }
    if (persisted) {
      this.history = persisted.history ?? []
      this.system = persisted.system ?? null
      this.readSeqs = persisted.readSeq ?? {}
      this.inbox = persisted.inbox ?? []
      this.log = persisted.log ?? []
      for (const c of persisted.pendingReplies ?? []) this.pendingReplies.set(c, 0)
      // Streaming items interrupted by an app restart are final now.
      for (const item of this.log) if ((item.kind === 'text' || item.kind === 'thinking') && item.streaming) item.streaming = false
      for (const item of this.log) if (item.kind === 'tool' && item.status === 'running') item.status = 'error'
      this.repairHistory()
      // The system prompt is frozen per conversation, so newer working rules arrive as a one-time notice.
      this.rulesVersion = persisted.rulesVersion ?? 0
      if (this.system && this.rulesVersion < RULES_VERSION) {
        this.inbox.push({ kind: 'system', text: RULES_UPDATE_NOTICE, wake: false })
        this.rulesVersion = RULES_VERSION
      }
    }
    this.contextEconomySignature = persisted?.contextEconomySignature ?? 'off'
    this.economyEverEnabled = persisted?.economyEverEnabled ?? economy.enabled
    this.state.queued = this.inbox.length
  }

  /**
   * If the app stopped between a tool call and its result, close the round so the API accepts the
   * history again (every tool_use needs a matching tool_result in the next message).
   */
  private repairHistory(): void {
    const last = this.history[this.history.length - 1]
    if (!last || last.role !== 'assistant') return
    const uses = last.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use')
    if (uses.length === 0) return
    this.history.push({
      role: 'user',
      content: uses.map((u) => ({ type: 'tool_result' as const, tool_use_id: u.id, content: 'Not executed: CrewBench was closed before this tool ran.', is_error: true }))
    })
  }

  // ---------------------------------------------------------------- accessors

  get member(): MemberConfig {
    const m = this.project.member(this.id)
    if (m) this.lastMember = m
    return this.lastMember
  }

  get permission(): PermissionMode {
    return this.member.permission
  }

  get isRunning(): boolean {
    return this.running
  }

  isSessionAllowed(scope: string): boolean {
    return this.sessionAllow.has(scope)
  }

  allowSession(scope: string): void {
    this.sessionAllow.add(scope)
  }

  readSeq(chatId: string): number {
    return this.readSeqs[chatId] ?? 0
  }

  setReadSeq(chatId: string, seq: number): void {
    if (seq > (this.readSeqs[chatId] ?? 0)) {
      this.readSeqs[chatId] = seq
      this.persist()
    }
  }

  markReplied(chatId: string): void {
    this.pendingReplies.delete(chatId)
    this.teamReplies.delete(chatId)
    if (this.state.focusChat === chatId) this.update({ focusChat: undefined })
  }

  setLocation(location: string, note?: string): void {
    const prev = this.state.location
    // Heads-down: stop showing "thinking…" in the chat the model just left.
    this.update({ location, statusNote: note, focusChat: location === 'working' ? undefined : this.state.focusChat })
    if (location === 'working' && prev !== 'working') this.project.announceWorking(this.id, prev, note)
  }

  setTodos(todos: Todo[]): void {
    this.update({ todos })
  }

  persisted(): AgentPersisted {
    return {
      history: this.history,
      system: this.system,
      readSeq: this.readSeqs,
      tokens: this.state.tokens,
      todos: this.state.todos,
      location: this.state.location,
      statusNote: this.state.statusNote,
      pendingReplies: [...this.pendingReplies.keys()],
      inbox: this.inbox,
      log: this.log.slice(-LOG_LIMIT),
      rulesVersion: this.system ? this.rulesVersion : RULES_VERSION,
      contextEconomySignature: this.contextEconomySignature,
      economyEverEnabled: this.economyEverEnabled
    }
  }

  // ---------------------------------------------------------------- control

  deliver(inb: Inbound): void {
    this.inbox.push(inb)
    this.update({ queued: this.inbox.length })
    this.persist()
    if (inb.kind === 'system' && inb.wake === false) return
    const fromUser = inb.kind === 'message' && (inb.priority === 'user' || inb.priority === 'user_team')
    if (fromUser && inb.priority === 'user_team') this.teamReplies.add(inb.msg.chatId)
    if (fromUser) this.preempt()
    this.scheduleWake(WAKE_DELAY[inb.kind === 'system' ? 'system' : inb.priority])
  }

  /**
   * The user should not wait for a model to finish a minutes-long thought: restart the request with
   * their message included - unless a tool call is already being written (that work would be lost).
   */
  private preempt(): void {
    if (!this.running || !this.modelCall || this.modelCall.toolStarted || this.preemptRequested) return
    this.preemptRequested = true
    this.abort?.abort()
  }

  /** Someone on the team answered in this chat: a team-wide user message there no longer needs this model. */
  teamAnswered(chatId: string): void {
    if (!this.teamReplies.delete(chatId)) return
    this.pendingReplies.delete(chatId)
  }

  scheduleWake(delayMs = 400): void {
    if (this.disposed || this.running || this.member.paused) return
    const at = Date.now() + delayMs
    if (this.wakeTimer) {
      // Batching chatter must not hold back something more urgent (the user) that arrived after it.
      if (at >= this.wakeAt) return
      clearTimeout(this.wakeTimer)
    }
    this.wakeAt = at
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null
      void this.loop()
    }, delayMs)
  }

  /** Aborts the current request/tool; the inbox is kept. */
  stop(): void {
    this.stopRequested = true
    this.abort?.abort()
    // Background servers/watchers the model started keep running; they are stopped with kill_command or on removal.
    this.project.processes.killByAgent(this.id, true)
    this.project.cancelApprovals(this.id)
  }

  onPausedChanged(paused: boolean): void {
    if (paused) {
      this.stop()
      this.update({ activity: 'paused', activityDetail: undefined })
    } else {
      this.update({ activity: 'idle', activityDetail: undefined })
      if (this.inbox.length || this.lastIsUser()) this.scheduleWake(50)
    }
  }

  requestCompact(instructions?: string): void {
    this.compactRequest = { instructions }
    if (!this.running) void this.loop(true)
  }

  onContextEconomyChanged(previous: ContextEconomyConfig, next: ContextEconomyConfig): void {
    // Changes take effect at the next request boundary; an in-flight tool or paid request is kept.
    if (previous.enabled && !next.enabled) {
      this.deliver({ kind: 'system', text: 'Context economy OFF. The normal context window is restored; previously removed details remain in private memory. Use memory_search/read if needed.', wake: false })
    } else if (next.enabled && (this.economyEverEnabled || previous.enabled)) {
      this.deliver({ kind: 'system', text: `Context economy ON: ${contextEconomyLimit(next)} tokens, focus=${next.focus}. Keep only relevant details; save durable facts in memory.`, wake: false })
    }
    if (next.enabled) this.economyEverEnabled = true
    const window = this.project.profileOf(this.member)?.contextWindow ?? 200_000
    this.update({ tokens: { ...this.state.tokens, contextWindow: next.enabled ? Math.min(window, contextEconomyLimit(next)) : window } })
    this.persist()
  }

  private applyContextEconomy(): void {
    const config = normalizeContextEconomy(this.member.contextEconomy)
    const signature = config.enabled ? JSON.stringify(config) : 'off'
    if (signature === this.contextEconomySignature) return
    if (this.history.length) this.memory.remember(this.history)
    // Reasoning signatures/encrypted items belong to the old prefix and cannot survive this change.
    this.history = rebuildEconomyEpoch(this.history)
    this.system = this.buildSystem()
    this.contextEconomySignature = signature
    this.rulesVersion = RULES_VERSION
    this.economyEverEnabled ||= config.enabled
    this.persist()
  }

  clear(): void {
    this.stop()
    this.history = []
    this.system = null
    this.pendingReplies.clear()
    this.project.tracker.forget(this.id)
    this.update({ tokens: { ...this.state.tokens, context: 0 } })
    this.pushLog({ id: randomUUID(), kind: 'compaction', ts: Date.now(), before: 0, after: 0, summary: 'Context cleared by the user.' })
    this.persist()
  }

  dispose(): void {
    this.disposed = true
    if (this.wakeTimer) clearTimeout(this.wakeTimer)
    this.stop()
    this.project.processes.killByAgent(this.id)
  }

  // ---------------------------------------------------------------- state/log plumbing

  update(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch }
    this.project.emit({ type: 'agent', state: this.state })
  }

  private persist(): void {
    this.project.persistAgent(this.id)
  }

  private pushLog(item: LogItem): void {
    this.log.push(item)
    if (this.log.length > LOG_LIMIT + 200) this.log.splice(0, this.log.length - LOG_LIMIT)
    this.project.emit({ type: 'log:upsert', agentId: this.id, item })
  }

  private upsertLog(item: LogItem): void {
    const idx = this.log.findIndex((l) => l.id === item.id)
    if (idx >= 0) this.log[idx] = item
    else this.log.push(item)
    this.project.emit({ type: 'log:upsert', agentId: this.id, item })
  }

  private getClient(): LLMClient {
    const profile = this.project.profileOf(this.member)
    if (!profile) throw new ProviderError('The model connection for this member was deleted from the library.', undefined, false, undefined, 'auth')
    const key = this.project.apiKeyOf(profile.id)
    const sig = JSON.stringify(profile) + key.length + key.slice(-4)
    if (!this.client || sig !== this.clientKey) {
      this.client = createClient(profile, key)
      this.clientKey = sig
      const economy = normalizeContextEconomy(this.member.contextEconomy)
      const window = economy.enabled ? Math.min(profile.contextWindow, contextEconomyLimit(economy)) : profile.contextWindow
      if (this.state.tokens.contextWindow !== window)
        this.update({ tokens: { ...this.state.tokens, contextWindow: window } })
    }
    return this.client
  }

  private lastIsUser(): boolean {
    return this.history.length > 0 && this.history[this.history.length - 1].role === 'user'
  }

  /** Appends text to the pending user turn (or opens a new one). History stays append-only. */
  private appendUserText(text: string): void {
    const last = this.history[this.history.length - 1]
    if (last && last.role === 'user') last.content.push({ type: 'text', text })
    else this.history.push({ role: 'user', content: [{ type: 'text', text }] })
  }

  // ---------------------------------------------------------------- inbox formatting

  private drainInbox(): string | null {
    if (this.inbox.length === 0) return null
    // What the user said comes first, whatever order things arrived in (sort is stable).
    const items = [...this.inbox].sort((a, b) => INBOX_RANK[a.kind === 'system' ? 'system' : a.priority] - INBOX_RANK[b.kind === 'system' ? 'system' : b.priority])
    this.inbox = []
    this.update({ queued: 0 })
    const lines: string[] = []
    const notices = new Map<string, { count: number; authors: Set<string>; last: ChatMessage }>()
    let focus: string | undefined

    for (const inb of items) {
      if (inb.kind === 'system') {
        lines.push(`[notice] ${inb.text}`)
        continue
      }
      const m = inb.msg
      const chat = this.project.chat(m.chatId)
      const chatName = chat ? (chat.kind === 'dm' ? 'dm (private with the user)' : chat.name) : m.chatId
      if (inb.delivery === 'full') {
        const who = this.project.formatAuthor(m.author)
        const flag =
          inb.priority === 'user'
            ? ' [FROM THE USER - reply required]'
            : inb.priority === 'user_team'
              ? ' [FROM THE USER - to the whole team: answer if it concerns you or nobody has yet]'
              : inb.priority === 'mention'
                ? ' [mentions you]'
                : ''
        lines.push(`[#${chatName}] ${clock(m.ts)} ${who}${flag}:\n${m.text}`)
        this.setReadSeq(m.chatId, m.seq)
        if (inb.priority === 'user' || inb.priority === 'user_team') {
          const settled = inb.priority === 'user_team' && this.project.messagesOf(m.chatId).some((x) => x.seq > m.seq && x.kind === 'text' && this.project.member(x.author))
          if (settled) this.teamReplies.delete(m.chatId)
          else if (!this.pendingReplies.has(m.chatId)) this.pendingReplies.set(m.chatId, 0)
          if (inb.priority === 'user') this.teamReplies.delete(m.chatId)
          focus = m.chatId
        } else if (!focus) focus = m.chatId
      } else {
        const n = notices.get(m.chatId) ?? { count: 0, authors: new Set<string>(), last: m }
        n.count++
        n.authors.add('@' + this.project.memberHandle(m.author))
        n.last = m
        notices.set(m.chatId, n)
      }
    }
    for (const [chatId, n] of notices) {
      if (n.last.seq <= this.readSeq(chatId)) continue // already read via read_chat
      const chat = this.project.chat(chatId)
      const preview = n.last.text.replace(/\s+/g, ' ').slice(0, 160)
      lines.push(
        `[#${chat?.name ?? chatId}] ${n.count} new message${n.count > 1 ? 's' : ''} from ${[...n.authors].join(', ')} — latest: "${preview}${n.last.text.length > 160 ? '…' : ''}" (read_chat("${chat?.kind === 'dm' ? 'dm' : chatId}") to read, or ignore)`
      )
    }
    if (lines.length === 0) return null
    if (focus) this.update({ focusChat: focus })
    const text = lines.join('\n\n')
    this.pushLog({ id: randomUUID(), kind: 'inbox', ts: Date.now(), text })
    return `<crewbench-events time="${clock(Date.now())}">\n${text}\n</crewbench-events>`
  }

  // ---------------------------------------------------------------- the loop

  private async loop(compactOnly = false): Promise<void> {
    if (this.running || this.disposed) return
    if (this.member.paused && !compactOnly) return
    this.running = true
    this.stopRequested = false
    const settings = this.project.settings()
    let steps = 0
    let continuedAfterCutoff = false
    /** Reminders sent since the last tool call for turns that ended without tools and without "[idle]". */
    let nudges = 0

    try {
      while (!this.stopRequested && !this.disposed && (!this.member.paused || compactOnly)) {
        this.applyContextEconomy()
        if (!this.system) this.system = this.buildSystem()

        if (this.compactRequest || (!compactOnly && this.needsAutoCompact())) {
          const req = this.compactRequest
          this.compactRequest = null
          await this.compact(req?.instructions)
          if (compactOnly) break
        }
        if (compactOnly) break

        const events = this.drainInbox()
        if (events) this.appendUserText(events)
        else if (!this.lastIsUser()) break

        if (++steps > settings.maxStepsPerTurn) {
          this.pushLog({ id: randomUUID(), kind: 'error', ts: Date.now(), text: `Step limit (${settings.maxStepsPerTurn}) reached - paused. Resume to continue.` })
          this.project.setPaused(this.id, true)
          break
        }

        const res = await this.callModel()
        if (!res) break
        // A bare "(no output)" echo means no text at all: never posted to a chat, nudged like an empty turn.
        if (PLACEHOLDER_TEXT_RE.test(textOf(res))) res.content = res.content.filter((b) => b.type !== 'text')
        this.history.push({ role: 'assistant', content: res.content, anthropicRaw: res.anthropicRaw, reasoning: res.reasoning, openaiItems: res.openaiItems })
        this.persist()

        const toolUses = res.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use')
        if (toolUses.length > 0) {
          nudges = 0
          const results = await this.runTools(toolUses, res.stopReason === 'max_tokens')
          this.history.push({ role: 'user', content: results })
          const more = this.drainInbox()
          if (more) this.appendUserText(more)
          this.persist()
          continue
        }

        // The turn ended without tool calls.
        if (res.stopReason === 'refusal') {
          this.pushLog({ id: randomUUID(), kind: 'error', ts: Date.now(), text: `The model declined to continue${res.stopDetail ? ` (${res.stopDetail})` : ''}.` })
        }
        if (res.stopReason === 'max_tokens' && !continuedAfterCutoff) {
          continuedAfterCutoff = true
          this.appendUserText('<crewbench-events>\n[notice] Your last response was cut off by the output limit. Continue where you left off.\n</crewbench-events>')
          continue
        }
        const nudge = nudges < 2 ? this.idleNudge(res) : null
        if (nudge) {
          nudges++
          this.appendUserText(`<crewbench-events>\n[notice] ${nudge}\n</crewbench-events>`)
          continue
        }
        if (this.remindUnanswered(res)) continue
        if (this.inbox.some((i) => i.kind !== 'system' || i.wake !== false)) continue
        break
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      this.pushLog({ id: randomUUID(), kind: 'error', ts: Date.now(), text })
      this.update({ activity: 'error', activityDetail: text })
      this.project.logEvent('error', `${this.member.name}: ${text}`, this.id)
    } finally {
      this.running = false
      this.abort = null
      if (this.state.activity !== 'error') {
        this.update({ activity: this.member.paused ? 'paused' : 'idle', activityDetail: undefined, focusChat: undefined })
      } else {
        this.update({ focusChat: undefined })
      }
      this.persist()
      if (!this.stopRequested && this.inbox.some((i) => i.kind !== 'system' || i.wake !== false)) this.scheduleWake()
    }
  }

  /**
   * The user must always get an answer. If the turn ends without a reply in a chat where the user
   * wrote, remind the model once; if it still doesn't reply, post its final text there.
   */
  private remindUnanswered(res: LLMResponse): boolean {
    if (this.pendingReplies.size === 0) return false
    const needReminder = [...this.pendingReplies.entries()].filter(([, n]) => n === 0).map(([c]) => c)
    if (needReminder.length > 0) {
      for (const c of needReminder) this.pendingReplies.set(c, 1)
      const names = needReminder.map((c) => {
        const chat = this.project.chat(c)
        return chat?.kind === 'dm' ? '"dm"' : `#${chat?.name ?? c}`
      })
      this.appendUserText(
        `<crewbench-events>\n[notice] The user wrote to you in ${names.join(', ')} and you have not replied there yet. Reply with send_message (a short answer is fine).\n</crewbench-events>`
      )
      return true
    }
    const finalText = textOf(res).replace(IDLE_RE, '').trim()
    for (const chatId of this.pendingReplies.keys()) {
      if (finalText) this.project.postMessage(chatId, this.id, finalText)
    }
    this.pendingReplies.clear()
    return false
  }

  /**
   * A turn that ends without tool calls and without "[idle]" is usually a model that announced its
   * next step ("writing the file now") and stopped, or a relay that lost the call - not a real wait.
   */
  private idleNudge(res: LLMResponse): string | null {
    if (res.stopReason === 'refusal' || res.stopReason === 'max_tokens') return null
    // An unanswered user message has its own reminder and fallback (remindUnanswered).
    if (this.pendingReplies.size > 0) return null
    if (res.stopReason === 'tool_use') return 'Your tool call did not come through - the server dropped or garbled it. Re-issue the call.'
    const text = textOf(res)
    if (IDLE_RE.test(text)) return null
    return text.trim()
      ? 'You ended your turn without calling any tool, so nothing was done and nobody saw that text (plain output is private). If you meant to keep working, make the tool calls now. If you are done or waiting for someone, reply with just "[idle] <reason>".'
      : 'Your last response had no message and no tool calls (only reasoning). If you planned to act, make the tool calls now. If you are done or waiting for someone, reply with just "[idle] <reason>".'
  }

  private buildSystem(): string {
    const m = this.member
    const input = {
      self: m,
      team: this.project.members,
      userName: this.project.settings().userName,
      projectName: this.project.meta.name,
      workspace: this.project.workspace,
      shellName: this.project.shellName(),
      permission: m.permission
    }
    const economy = normalizeContextEconomy(m.contextEconomy)
    return economy.enabled ? economySystem(input, economy) : buildSystemPrompt(input)
  }

  private needsAutoCompact(): boolean {
    if (normalizeContextEconomy(this.member.contextEconomy).enabled) return false
    if (this.history.length < 4) return false
    const t = this.state.tokens
    // Tokens appended since the last request (tool results, events) are estimated.
    let tail = 0
    for (let i = this.history.length - 1; i >= 0 && this.history[i].role === 'user'; i--) tail += Math.ceil(msgChars(this.history[i]) / 3.5)
    const projected = t.context + tail
    return projected >= (t.contextWindow * this.project.settings().autoCompactPercent) / 100
  }

  // ---------------------------------------------------------------- model calls

  private async callModel(opts?: {
    messages?: Msg[]
    toolChoice?: 'auto' | 'none'
    maxTokens?: number
    quiet?: boolean
  }): Promise<LLMResponse | null> {
    const profile = this.project.profileOf(this.member)
    // A copied-history compaction already in flight completes under its original policy.
    const copiedEconomy = opts?.messages ? normalizeContextEconomy(this.member.contextEconomy) : null
    const copiedSystem = opts?.messages ? this.system ?? this.buildSystem() : null
    let strippedThinking = false
    let compactedForOverflow = false
    let garbage = 0
    let ctrl = new AbortController()
    this.abort = ctrl
    // Only a request over the live history can take new messages mid-way (not compaction's copy).
    const canPreempt = !opts?.messages
    const resumeAfterPreempt = (): boolean => {
      if (!this.preemptRequested || !canPreempt || this.stopRequested || this.disposed) return false
      this.preemptRequested = false
      ctrl = new AbortController()
      this.abort = ctrl
      const more = this.drainInbox()
      if (more) this.appendUserText(more)
      return true
    }

    try {
      for (let attempt = 0; ; attempt++) {
        if (ctrl.signal.aborted) {
          if (!resumeAfterPreempt()) return null
          attempt = 0
        }
        if (!opts?.messages) this.applyContextEconomy()
        const client = this.getClient()
        const economy = copiedEconomy ?? normalizeContextEconomy(this.member.contextEconomy)
        const requestSystem = copiedSystem ?? this.system ?? this.buildSystem()
        let messages = opts?.messages ?? this.history
        const tools = economy.enabled ? economyToolSpecs(economy) : toolSpecs()
        let maxTokens = opts?.maxTokens ?? profile?.maxOutputTokens ?? 32000
        if (economy.enabled) {
          const source = messages
          const request = {
            history: source,
            system: requestSystem,
            tools,
            config: economy,
            provider: profile?.provider,
            openaiApi: profile?.openaiApi,
            contextWindow: compactedForOverflow ? Math.floor(this.state.tokens.contextWindow * 0.65) : this.state.tokens.contextWindow,
            maxOutputTokens: maxTokens
          }
          let budget = budgetHistory(request)
          if (budget.trimmed && !opts?.messages) {
            this.memory.remember(source)
            const todos = this.state.todos.filter((t) => t.status !== 'done').map((t) => `[${t.status}] ${t.content}`).join('\n')
            budget = budgetHistory({ ...request, memory: `${todos ? `Current tasks:\n${todos}\n` : ''}${this.memory.synopsis(1200)}` })
            this.history = budget.history
            this.project.tracker.forget(this.id)
            this.persist()
          }
          messages = budget.history
          maxTokens = budget.maxTokens
        }
        const stream = this.makeStreamHandlers(opts?.quiet)
        const call = canPreempt ? { toolStarted: false } : null
        this.modelCall = call
        this.update({ activity: opts?.quiet ? 'compacting' : 'thinking', activityDetail: undefined })
        try {
          const res = await client.complete({
            system: requestSystem,
            messages,
            tools,
            maxTokens,
            toolChoice: opts?.toolChoice,
            signal: ctrl.signal,
            handlers: {
              ...stream.handlers,
              onToolStart: (id, name) => {
                if (call) call.toolStarted = true
                stream.handlers.onToolStart?.(id, name)
              }
            }
          })
          stream.finish()
          this.recordUsage(res)
          if (isGarbage(res)) {
            // Broken backends sometimes stream a run of one token ("!!!!…"); it must not end the turn or enter the history.
            if (++garbage <= 3) {
              this.pushLog({ id: randomUUID(), kind: 'error', ts: Date.now(), text: 'The model returned garbage output - retrying the request.' })
              this.update({ activity: 'retrying', activityDetail: 'garbage output from the model — retrying' })
              await sleep(1500 * garbage, ctrl.signal)
              continue
            }
            throw new ProviderError('The model keeps returning garbage output (a run of one character). The server behind this connection is likely overloaded or broken - try again later or switch the protocol/endpoint.', undefined, false)
          }
          return res
        } catch (e) {
          stream.finish()
          const err = e instanceof ProviderError ? e : new ProviderError(String((e as Error)?.message ?? e), undefined, false)
          if (err.kind === 'aborted' || ctrl.signal.aborted) {
            if (!resumeAfterPreempt()) return null
            attempt = -1
            continue
          }

          if (err.kind === 'thinking_binding' && !strippedThinking && !opts?.messages) {
            // Should not happen with an append-only history; recover once by dropping replayed reasoning.
            strippedThinking = true
            for (const m of this.history) {
              delete m.anthropicRaw
              delete m.openaiItems
            }
            this.pushLog({ id: randomUUID(), kind: 'error', ts: Date.now(), text: 'Thinking blocks were rejected by the API - retrying without them.' })
            continue
          }
          if (err.kind === 'context' && !compactedForOverflow && !opts?.messages) {
            compactedForOverflow = true
            if (!economy.enabled) await this.compact('The context overflowed the model window.')
            // compact() ran its own request with its own controller; Stop must reach this one again.
            if (ctrl.signal.aborted || this.stopRequested) return null
            this.abort = ctrl
            continue
          }
          // A 429 that never clears is usually the provider being out of capacity for this model, not us being too fast.
          const maxAttempts = err.kind === 'rate' ? 15 : 8
          if (err.retryable && attempt < maxAttempts) {
            const backoff = Math.min(60_000, 2000 * 2 ** Math.min(attempt, 5)) + Math.random() * 1000
            const wait = err.retryAfterMs ?? backoff
            // The server's own words, once per streak - "429" alone doesn't say whether it will ever clear.
            if (attempt === 0) this.pushLog({ id: randomUUID(), kind: 'error', ts: Date.now(), text: `${err.message} - retrying.` })
            this.update({ activity: 'retrying', activityDetail: `${err.message.slice(0, 120)} — retry ${attempt + 1}/${maxAttempts} in ${Math.round(wait / 1000)}s` })
            await sleep(wait, ctrl.signal)
            continue
          }
          this.pushLog({ id: randomUUID(), kind: 'error', ts: Date.now(), text: err.message })
          this.update({ activity: 'error', activityDetail: err.message.slice(0, 200) })
          this.project.logEvent('error', `${this.member.name}: ${err.message}`, this.id)
          if (err.kind === 'auth') this.project.toast('error', tr(`${this.member.name}: authorization failed, check the API key`, `${this.member.name}: ошибка авторизации — проверьте API-ключ`))
          else if (err.kind === 'quota') this.project.toast('error', tr(`${this.member.name}: the provider account is out of quota or balance`, `${this.member.name}: у провайдера кончилась квота/баланс`))
          else if (err.kind === 'unavailable') this.project.toast('error', tr(`${this.member.name}: the provider is not giving access to this model right now`, `${this.member.name}: провайдер сейчас не даёт доступ к этой модели`))
          else if (err.kind === 'rate') this.project.toast('error', tr(`${this.member.name}: the provider keeps answering 429; the model is probably overloaded or unavailable there`, `${this.member.name}: провайдер всё время отвечает 429 — похоже, модель у него перегружена или недоступна`))
          return null
        }
      }
    } finally {
      this.modelCall = null
      this.preemptRequested = false
    }
  }

  private recordUsage(res: LLMResponse): void {
    const t = this.state.tokens
    const u = res.usage
    this.update({
      tokens: {
        ...t,
        input: t.input + u.input,
        output: t.output + u.output,
        cacheRead: t.cacheRead + u.cacheRead,
        cacheWrite: t.cacheWrite + u.cacheWrite,
        context: u.input + u.cacheRead + u.cacheWrite + u.output,
        requests: t.requests + 1
      }
    })
  }

  /** Streams thinking/text deltas into the activity log, batched to keep IPC traffic sane. */
  private makeStreamHandlers(quiet?: boolean): {
    handlers: StreamHandlers
    finish(): void
  } {
    let current: Extract<LogItem, { kind: 'text' | 'thinking' }> | null = null
    let buffer = ''
    let timer: NodeJS.Timeout | null = null
    const flush = (): void => {
      timer = null
      if (!current || !buffer) return
      this.project.emit({ type: 'log:delta', agentId: this.id, itemId: current.id, delta: buffer })
      buffer = ''
    }
    const append = (kind: 'text' | 'thinking', delta: string): void => {
      if (quiet) return
      let item = current
      if (!item || item.kind !== kind) {
        flush()
        if (item) this.upsertLog({ ...item, streaming: false })
        const fresh = { id: randomUUID(), kind, ts: Date.now(), text: '', streaming: true } as Extract<LogItem, { kind: 'text' | 'thinking' }>
        item = fresh
        current = fresh
        // The same object lives in this.log, so the persisted log always has the latest text.
        this.pushLog(fresh)
      }
      item.text += delta
      buffer += delta
      if (!timer) timer = setTimeout(flush, 60)
    }
    const closeCurrent = (): void => {
      if (timer) clearTimeout(timer)
      flush()
      if (current) {
        const final = { ...current, streaming: false }
        this.upsertLog(final)
        current = null
      }
    }
    return {
      handlers: {
        onThinking: (d) => {
          if (this.state.activity !== 'thinking') this.update({ activity: 'thinking', activityDetail: undefined })
          append('thinking', d)
        },
        onText: (d) => {
          if (this.state.activity !== 'writing') this.update({ activity: 'writing', activityDetail: undefined })
          append('text', d)
        },
        onToolStart: (_id, name) => this.update({ activity: 'tool', activityDetail: name }),
        onBlockBoundary: () => closeCurrent()
      },
      finish: closeCurrent
    }
  }

  // ---------------------------------------------------------------- tools

  private async runTools(uses: Extract<Block, { type: 'tool_use' }>[], cutOff: boolean): Promise<Block[]> {
    const results: Block[] = []
    const signal = this.abort?.signal ?? new AbortController().signal
    for (const use of uses) {
      if (signal.aborted || this.stopRequested) {
        results.push({ type: 'tool_result', tool_use_id: use.id, content: 'Interrupted by the user before this tool ran.', is_error: true })
        continue
      }
      results.push(await this.runOneTool(use, cutOff, signal))
    }
    return results
  }

  private async runOneTool(use: Extract<Block, { type: 'tool_use' }>, cutOff: boolean, signal: AbortSignal): Promise<Block> {
    // The compact dispatcher keeps the same operation-level validation and permission checks.
    if (use.name === 'crew_tool') {
      const name = use.input?.name
      const input = use.input?.input
      if (typeof name === 'string' && input && typeof input === 'object' && !Array.isArray(input)) {
        use = { ...use, name, input: input as Record<string, unknown> }
      } else {
        use = { ...use, inputError: 'crew_tool requires name (string) and input (argument object).' }
      }
    }
    const def = getTool(use.name)
    const ctx: ToolContext = { project: this.project, agent: this, signal }
    let title = use.name
    try {
      if (def) title = def.title(use.input ?? {}, ctx)
    } catch {
      // bad input - the title stays the tool name
    }
    const item: Extract<LogItem, { kind: 'tool' }> = { id: randomUUID(), kind: 'tool', ts: Date.now(), name: use.name, input: use.input, title, status: 'running' }
    this.pushLog(item)
    this.update({ activity: 'tool', activityDetail: title })

    const finish = (content: string, status: 'ok' | 'error' | 'denied', diff?: string): Block => {
      this.upsertLog({ ...item, status, output: content.length > UI_OUTPUT_LIMIT ? content.slice(0, UI_OUTPUT_LIMIT) + '\n…' : content, diff })
      const forModel = content.length > TOOL_RESULT_LIMIT ? content.slice(0, TOOL_RESULT_LIMIT) + `\n…(${content.length - TOOL_RESULT_LIMIT} chars truncated)` : content
      return { type: 'tool_result', tool_use_id: use.id, content: forModel, is_error: status !== 'ok' || undefined }
    }

    if (cutOff) return finish('Your response hit the output token limit, so this tool call may be incomplete and was not run. Re-issue it (split large content into smaller edits).', 'error')
    if (use.inputError) return finish(use.inputError, 'error')
    if (!def) return finish(`Unknown tool "${use.name}".`, 'error')

    try {
      const perm = def.permission ? await def.permission(use.input ?? {}, ctx) : { kind: 'allow' as const }
      if (perm.kind === 'deny') return finish(perm.reason, 'denied')
      if (perm.kind === 'ask') {
        this.update({ activity: 'waiting_approval', activityDetail: perm.title })
        const decision = await this.project.requestApproval(this.id, use.name, perm.title, perm.detail, perm.scope)
        if (signal.aborted) return finish('Interrupted by the user.', 'error')
        if (decision.decision === 'deny') {
          return finish(`The user denied this action${decision.reason ? `: ${decision.reason}` : '.'}`, 'denied')
        }
        if (decision.decision === 'allow-session' && perm.scope) this.allowSession(perm.scope)
        this.update({ activity: 'tool', activityDetail: title })
      }
      const out = await def.run(use.input ?? {}, ctx)
      return finish(out.content, out.isError ? 'error' : 'ok', out.diff)
    } catch (e) {
      if (e instanceof ToolInputError) return finish(`Invalid input: ${e.message}`, 'error')
      return finish(`Tool failed: ${(e as Error)?.message ?? String(e)}`, 'error')
    }
  }

  // ---------------------------------------------------------------- compaction

  /**
   * Summarizes the whole conversation into one message and starts a fresh one from it.
   * "Simple compaction" (no retained turns) is the shape that keeps Claude's preserved thinking
   * valid; the summary is sized generously (~10% of the context, 8k-32k tokens) to keep information.
   */
  private async compact(extraInstructions?: string): Promise<void> {
    if (this.history.length === 0) return
    const economy = normalizeContextEconomy(this.member.contextEconomy)
    if (economy.enabled) {
      // In economy mode even manual compaction is offline: never spend another model call to save tokens.
      this.memory.remember(this.history)
      const before = this.state.tokens.context
      const budget = budgetHistory({
        history: this.history,
        system: this.system ?? this.buildSystem(),
        tools: economyToolSpecs(economy),
        config: economy,
        provider: this.project.profileOf(this.member)?.provider,
        openaiApi: this.project.profileOf(this.member)?.openaiApi,
        contextWindow: this.state.tokens.contextWindow,
        maxOutputTokens: this.project.profileOf(this.member)?.maxOutputTokens ?? 32000,
        memory: this.memory.synopsis(1200),
        force: true
      })
      this.history = budget.history
      this.project.tracker.forget(this.id)
      this.update({ tokens: { ...this.state.tokens, context: budget.inputTokens, compactions: this.state.tokens.compactions + 1 } })
      this.pushLog({ id: randomUUID(), kind: 'compaction', ts: Date.now(), before, after: budget.inputTokens, summary: tr('Trimmed locally by context economy. The details are kept in private CrewBench memory.', 'Локальная экономия контекста. Подробности сохранены в личной памяти CrewBench.') + (extraInstructions ? ` ${tr('Instructions', 'Инструкции')}: ${extraInstructions}` : '') })
      this.persist()
      return
    }
    const profile = this.project.profileOf(this.member)
    const before = this.state.tokens.context || Math.ceil(this.history.reduce((n, m) => n + msgChars(m), 0) / 3.5)
    const maxOut = profile?.maxOutputTokens ?? 32000
    const target = Math.min(32_000, Math.max(8_000, Math.round(before * 0.1)), Math.max(2_000, maxOut - 8_000))
    this.update({ activity: 'compacting', activityDetail: `~${Math.round(before / 1000)}k → ~${Math.round(target / 1000)}k` })

    // Undelivered inbox items stay queued: they are appended verbatim after the summary.
    const tail = compactionInstruction(target, extraInstructions)
    const messages: Msg[] = this.history.map((m) => ({ ...m, content: [...m.content] }))
    const last = messages[messages.length - 1]
    if (last && last.role === 'user') messages[messages.length - 1] = { ...last, content: [...last.content, { type: 'text', text: tail }] }
    else messages.push({ role: 'user', content: [{ type: 'text', text: tail }] })

    let res = await this.callModel({ messages, toolChoice: 'none', maxTokens: Math.min(maxOut, target * 2 + 16_000), quiet: true })
    let summary = res ? res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('').trim() : ''

    if (!summary) {
      // Fallback: the history itself may not fit any more - summarize a plain-text transcript tail.
      const transcript = this.renderTranscript()
      const budgetChars = Math.floor((this.state.tokens.contextWindow || 200_000) * 0.55 * 3.5)
      const clipped = transcript.length > budgetChars ? '…(earliest part omitted)…\n' + transcript.slice(-budgetChars) : transcript
      res = await this.callModel({
        messages: [{ role: 'user', content: [{ type: 'text', text: `Transcript of your work so far:\n\n${clipped}\n\n${tail}` }] }],
        toolChoice: 'none',
        maxTokens: Math.min(maxOut, target * 2 + 16_000),
        quiet: true
      })
      summary = res ? res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('').trim() : ''
    }
    if (!summary) {
      this.pushLog({ id: randomUUID(), kind: 'error', ts: Date.now(), text: 'Compaction failed - the context was kept as is.' })
      return
    }

    const chats = this.project
      .chatsVisibleTo(this.id)
      .map((c) => (c.kind === 'dm' ? '"dm"' : `#${c.name}`))
      .join(', ')
    const todos = this.state.todos.length ? this.state.todos.map((t) => `- [${t.status}] ${t.content}`).join('\n') : '(empty)'
    const where = this.state.location === 'working' ? 'Working' : `#${this.project.chat(this.state.location)?.name ?? this.state.location}`
    const head =
      `<context-summary>\n${summary}\n</context-summary>\n\n` +
      `Your earlier conversation was compacted into the summary above (written by you). Continue from it.\n` +
      `Current status: ${where}${this.member.dnd ? ', Do Not Disturb on' : ''}. Your chats: ${chats}.\nYour todos:\n${todos}\n` +
      `Files you read before are no longer in your context - read them again before editing.`

    this.history = [{ role: 'user', content: [{ type: 'text', text: head }] }]
    this.system = this.buildSystem()
    this.project.tracker.forget(this.id)
    const after = estimateTokens(head) + estimateTokens(this.system)
    this.update({ tokens: { ...this.state.tokens, context: after, compactions: this.state.tokens.compactions + 1 } })
    this.pushLog({ id: randomUUID(), kind: 'compaction', ts: Date.now(), before, after, summary })
    this.project.logEvent('info', tr(`${this.member.name}: context compacted ${Math.round(before / 1000)}k → ${Math.round(after / 1000)}k tokens`, `${this.member.name}: контекст сжат ${Math.round(before / 1000)}k → ${Math.round(after / 1000)}k токенов`), this.id)
    this.persist()
  }

  private renderTranscript(): string {
    const parts: string[] = []
    for (const m of this.history) {
      for (const b of m.content) {
        if (b.type === 'text') parts.push(`${m.role === 'user' ? 'IN' : 'YOU'}: ${b.text}`)
        else if (b.type === 'tool_use') parts.push(`YOU called ${b.name}(${JSON.stringify(b.input).slice(0, 2000)})`)
        else if (b.type === 'tool_result') parts.push(`RESULT: ${b.content.slice(0, 3000)}`)
      }
    }
    return parts.join('\n')
  }
}
