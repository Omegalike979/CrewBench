import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type {
  AppSettings,
  ApprovalDecision,
  ApprovalRequest,
  Chat,
  ChatMessage,
  CommandResult,
  CrewEvent,
  ContextEconomyConfig,
  MemberConfig,
  ModelProfile,
  PermissionMode,
  ProjectEvent,
  ProjectMeta,
  ProjectSnapshot
} from '@shared/types'
import { SYSTEM_ID, USER_ID } from '@shared/types'
import { normalizeContextEconomy } from '@shared/contextEconomy'
import { findMentions, makeHandle, slugify } from '@shared/mentions'
import { tr } from '@shared/i18n'
import type { Library } from '../store/library'
import { appendLineSync, DebouncedJson, readJsonLinesSync, readJsonSync, writeJsonSync } from '../store/persist'
import { Agent, type AgentPersisted, type Priority } from './agent'
import { FileTracker } from './files'
import { detectShell, ProcessManager, type ShellInfo } from './processes'
import { runUserCommand } from './commands'

interface ProjectFile {
  meta: ProjectMeta
  members: MemberConfig[]
  chats: Chat[]
  userReadSeq: Record<string, number>
}

const SNAPSHOT_MESSAGES = 200

/** A project opened in the app: the team, the chats, and the routing between them. */
export class ProjectRuntime {
  meta: ProjectMeta
  members: MemberConfig[] = []
  readonly tracker = new FileTracker()
  readonly processes: ProcessManager
  private chats: Chat[] = []
  private messages = new Map<string, ChatMessage[]>()
  private agents = new Map<string, Agent>()
  private approvals = new Map<string, { req: ApprovalRequest; resolve: (d: { decision: ApprovalDecision; reason?: string }) => void }>()
  private events: ProjectEvent[] = []
  private userReadSeq: Record<string, number> = {}
  private shell: ShellInfo
  private readonly projectFile: DebouncedJson<ProjectFile>
  private readonly eventsFile: DebouncedJson<ProjectEvent[]>
  private readonly commandsFile: DebouncedJson<unknown>
  private readonly agentFiles = new Map<string, DebouncedJson<AgentPersisted>>()
  private filesTimer: NodeJS.Timeout | null = null

  constructor(
    meta: ProjectMeta,
    private readonly dir: string,
    private readonly library: Library,
    private readonly sink: (ev: CrewEvent) => void
  ) {
    this.meta = meta
    this.shell = detectShell(library.getSettings().shell)
    this.processes = new ProcessManager(
      () => this.shell,
      (run) => {
        this.emit({ type: 'command', run })
        this.commandsFile.schedule()
      }
    )
    this.projectFile = new DebouncedJson(join(dir, 'project.json'), () => ({
      meta: this.meta,
      members: this.members,
      chats: this.chats,
      userReadSeq: this.userReadSeq
    }))
    this.eventsFile = new DebouncedJson(join(dir, 'events.json'), () => this.events.slice(-500))
    this.commandsFile = new DebouncedJson(join(dir, 'commands.json'), () => this.processes.list().map((r) => ({ ...r, output: r.output.slice(-20_000) })), 2000)
  }

  get workspace(): string {
    return this.meta.workspace
  }

  // ------------------------------------------------------------ lifecycle

  load(): void {
    const file = readJsonSync<Partial<ProjectFile>>(join(this.dir, 'project.json'), {})
    if (file.meta) this.meta = { ...file.meta, workspace: this.meta.workspace || file.meta.workspace }
    this.members = (file.members ?? []).map((m) => ({ ...m, contextEconomy: normalizeContextEconomy(m.contextEconomy) }))
    this.chats = file.chats ?? []
    this.userReadSeq = file.userReadSeq ?? {}
    if (!this.chats.find((c) => c.id === 'general')) {
      this.chats.unshift({ id: 'general', kind: 'general', name: 'general', members: [], createdBy: USER_ID, createdAt: Date.now() })
    }
    for (const c of this.chats) this.messages.set(c.id, readJsonLinesSync<ChatMessage>(this.messagePath(c.id)))
    this.events = readJsonSync<ProjectEvent[]>(join(this.dir, 'events.json'), [])
    this.processes.restore(readJsonSync(join(this.dir, 'commands.json'), []))
    for (const m of this.members) {
      const persisted = readJsonSync<Partial<AgentPersisted> | undefined>(this.agentPath(m.agentId), undefined)
      this.agents.set(m.agentId, new Agent(this, m, persisted))
    }
    this.meta.lastOpenedAt = Date.now()
    this.projectFile.schedule()
  }

  /** Resume agents that had pending work when the app was closed. */
  start(): void {
    for (const a of this.agents.values()) if (a.inbox.length && !a.member.paused) a.scheduleWake(1500)
  }

  dispose(): void {
    for (const a of this.agents.values()) a.dispose()
    this.processes.killAll()
    for (const { resolve } of this.approvals.values()) resolve({ decision: 'deny', reason: 'project closed' })
    this.approvals.clear()
    this.flush()
  }

  flush(): void {
    this.projectFile.flush()
    this.eventsFile.flush()
    this.commandsFile.flush()
    for (const f of this.agentFiles.values()) f.flush()
  }

  private messagePath(chatId: string): string {
    return join(this.dir, 'messages', `${chatId}.jsonl`)
  }

  private agentPath(agentId: string): string {
    return join(this.dir, 'agents', `${agentId}.json`)
  }

  memoryPath(agentId: string): string {
    if (!this.member(agentId)) throw new Error('Unknown agent')
    return join(this.dir, 'memory', agentId)
  }

  persistAgent(agentId: string): void {
    let f = this.agentFiles.get(agentId)
    if (!f) {
      const agent = this.agents.get(agentId)
      if (!agent) return
      f = new DebouncedJson(this.agentPath(agentId), () => agent.persisted(), 3000)
      this.agentFiles.set(agentId, f)
    }
    f.schedule()
  }

  // ------------------------------------------------------------ plumbing

  emit(ev: CrewEvent): void {
    this.sink(ev)
  }

  settings(): AppSettings {
    return this.library.getSettings()
  }

  refreshShell(): void {
    this.shell = detectShell(this.library.getSettings().shell)
  }

  shellName(): ShellInfo['name'] {
    return this.shell.name
  }

  profileOf(member: MemberConfig): ModelProfile | undefined {
    return this.library.get(member.profileId)
  }

  apiKeyOf(profileId: string): string {
    return this.library.apiKey(profileId)
  }

  toast(level: 'info' | 'warn' | 'error', text: string): void {
    this.emit({ type: 'toast', level, text })
  }

  logEvent(level: ProjectEvent['level'], text: string, agentId?: string): void {
    const ev: ProjectEvent = { id: randomUUID(), ts: Date.now(), level, text, agentId }
    this.events.push(ev)
    if (this.events.length > 600) this.events.splice(0, this.events.length - 500)
    this.emit({ type: 'event', event: ev })
    this.eventsFile.schedule()
  }

  filesChanged(): void {
    if (this.filesTimer) return
    this.filesTimer = setTimeout(() => {
      this.filesTimer = null
      this.emit({ type: 'files:changed' })
    }, 500)
  }

  // ------------------------------------------------------------ members

  member(id: string): MemberConfig | undefined {
    return this.members.find((m) => m.agentId === id)
  }

  agent(id: string): Agent | undefined {
    return this.agents.get(id)
  }

  memberName(id: string): string {
    if (id === USER_ID) return this.settings().userName
    if (id === SYSTEM_ID) return 'System'
    return this.member(id)?.name ?? 'former teammate'
  }

  memberHandle(id: string): string {
    if (id === USER_ID) return 'user'
    return this.member(id)?.handle ?? id
  }

  handleList(): string {
    return this.members.map((m) => '@' + m.handle).join(', ')
  }

  formatAuthor(id: string): string {
    if (id === USER_ID) return `★ ${this.settings().userName} (the user)`
    if (id === SYSTEM_ID) return 'system'
    return `${this.memberName(id)} (@${this.memberHandle(id)})`
  }

  formatMessage(m: ChatMessage, forAgent: string): string {
    const d = new Date(m.ts)
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    if (m.kind === 'event') return `[${time}] · ${m.text}`
    const who = m.author === forAgent ? 'you' : this.formatAuthor(m.author)
    return `[${time}] ${who}: ${m.text}`
  }

  resolveMembers(refs: string[]): { ids: string[]; unknown: string[] } {
    const ids: string[] = []
    const unknown: string[] = []
    for (const raw of refs) {
      const r = raw.trim().replace(/^@/, '').toLowerCase()
      if (!r) continue
      const m = this.members.find(
        (x) => x.handle.toLowerCase() === r || x.name.toLowerCase() === r || x.agentId === r || makeHandle(x.name).toLowerCase() === r.replace(/\s+/g, '')
      )
      if (m) {
        if (!ids.includes(m.agentId)) ids.push(m.agentId)
      } else unknown.push(raw)
    }
    return { ids, unknown }
  }

  addMember(profile: ModelProfile, overrides?: Partial<Pick<MemberConfig, 'name' | 'permission'>>): MemberConfig {
    const name = (overrides?.name || profile.name).trim()
    let handle = makeHandle(name)
    let n = 2
    while (this.members.some((m) => m.handle.toLowerCase() === handle.toLowerCase()) || handle.toLowerCase() === 'user') handle = `${makeHandle(name)}_${n++}`
    let agentId = slugify(handle).replace(/-/g, '') || 'agent'
    while (this.members.some((m) => m.agentId === agentId) || this.chats.some((c) => c.id === `dm-${agentId}`) || this.agentFiles.has(agentId) || existsSync(this.agentPath(agentId)) || existsSync(join(this.dir, 'memory', agentId))) agentId += 'x'
    const member: MemberConfig = {
      agentId,
      profileId: profile.id,
      name,
      handle,
      color: profile.color,
      permission: overrides?.permission ?? 'auto',
      dnd: false,
      paused: false,
      contextEconomy: normalizeContextEconomy(),
      joinedAt: Date.now()
    }
    this.members.push(member)
    const dm: Chat = { id: `dm-${agentId}`, kind: 'dm', name, members: [agentId], createdBy: USER_ID, createdAt: Date.now(), dmAgentId: agentId }
    this.chats.push(dm)
    this.messages.set(dm.id, [])
    const agent = new Agent(this, member)
    this.agents.set(agentId, agent)
    this.projectFile.schedule()
    this.emit({ type: 'members', members: this.members })
    this.emit({ type: 'chat:upsert', chat: dm })
    this.emit({ type: 'agent', state: agent.state })
    this.emit({ type: 'log:reset', agentId, items: [] })
    this.postMessage('general', SYSTEM_ID, tr(`${name} (@${handle}) joins the team`, `${name} (@${handle}) присоединяется к команде`), 'event')
    for (const other of this.agents.values()) {
      if (other.id !== agentId)
        other.deliver({ kind: 'system', text: `${name} (@${handle}) joined the team.`, wake: false })
    }
    return member
  }

  removeMember(agentId: string): void {
    const m = this.member(agentId)
    if (!m) return
    this.agents.get(agentId)?.dispose()
    this.agents.delete(agentId)
    this.members = this.members.filter((x) => x.agentId !== agentId)
    const dmId = `dm-${agentId}`
    this.chats = this.chats.filter((c) => c.id !== dmId)
    this.emit({ type: 'chat:removed', chatId: dmId })
    for (const c of this.chats) {
      if (c.members.includes(agentId)) {
        c.members = c.members.filter((x) => x !== agentId)
        this.emit({ type: 'chat:upsert', chat: c })
      }
    }
    this.projectFile.schedule()
    this.emit({ type: 'members', members: this.members })
    this.postMessage('general', SYSTEM_ID, tr(`${m.name} leaves the team`, `${m.name} покидает команду`), 'event')
    for (const other of this.agents.values()) other.deliver({ kind: 'system', text: `${m.name} (@${m.handle}) left the team.`, wake: false })
  }

  private updateMember(agentId: string, patch: Partial<MemberConfig>): MemberConfig | undefined {
    const idx = this.members.findIndex((m) => m.agentId === agentId)
    if (idx < 0) return undefined
    this.members[idx] = { ...this.members[idx], ...patch }
    this.projectFile.schedule()
    this.emit({ type: 'members', members: this.members })
    return this.members[idx]
  }

  setPermission(agentId: string, mode: PermissionMode): void {
    const prev = this.member(agentId)?.permission
    if (!prev || prev === mode) return
    this.updateMember(agentId, { permission: mode })
    const text: Record<PermissionMode, string> = {
      'read-only': 'read-only (edits and most commands now need the user\'s approval)',
      auto: 'auto (workspace edits and routine commands run freely; the rest needs approval)',
      full: 'full access (nothing needs approval)'
    }
    this.agents.get(agentId)?.deliver({ kind: 'system', text: `The user changed your permission mode to ${text[mode]}.`, wake: false })
  }

  setContextEconomy(agentId: string, config: ContextEconomyConfig): void {
    const member = this.member(agentId)
    if (!member) throw new Error(tr('Model not found', 'Модель не найдена'))
    const previous = normalizeContextEconomy(member.contextEconomy)
    const next = normalizeContextEconomy(config)
    if (JSON.stringify(previous) === JSON.stringify(next)) return
    this.updateMember(agentId, { contextEconomy: next })
    this.agents.get(agentId)?.onContextEconomyChanged(previous, next)
    this.logEvent('info', `${member.name}: ${tr('context economy', 'экономия контекста')} ${next.enabled ? `${tr('on', 'включена')} (${next.level}, ${next.focus})` : tr('off', 'выключена')}`, agentId)
  }

  setDnd(agentId: string, on: boolean, by: 'self' | 'user'): void {
    const m = this.member(agentId)
    if (!m || m.dnd === on) return
    this.updateMember(agentId, { dnd: on })
    if (by === 'user')
      this.agents.get(agentId)?.deliver({ kind: 'system', text: `The user turned your Do Not Disturb ${on ? 'on' : 'off'}.`, wake: false })
  }

  setPaused(agentId: string, paused: boolean): void {
    const m = this.member(agentId)
    if (!m || m.paused === paused) return
    this.updateMember(agentId, { paused })
    this.agents.get(agentId)?.onPausedChanged(paused)
  }

  teamStatusText(forAgent: string): string {
    return this.members
      .map((m) => {
        const a = this.agents.get(m.agentId)
        if (!a) return ''
        const s = a.state
        const where = s.location === 'working' ? 'Working' : `in #${this.chat(s.location)?.name ?? s.location}`
        const doing = s.todos.find((t) => t.status === 'in_progress')?.content
        const bits = [
          `${m.name} (@${m.handle})${m.agentId === forAgent ? ' — you' : ''}`,
          where + (s.statusNote ? ` (${s.statusNote})` : ''),
          m.paused ? 'paused by the user' : s.activity === 'idle' ? 'idle' : 'active',
          m.dnd ? 'Do Not Disturb' : '',
          doing ? `current task: ${doing}` : '',
          `mode: ${m.permission}`
        ].filter(Boolean)
        return '- ' + bits.join(' · ')
      })
      .filter(Boolean)
      .join('\n')
  }

  // ------------------------------------------------------------ chats

  chat(id: string): Chat | undefined {
    return this.chats.find((c) => c.id === id)
  }

  messagesOf(chatId: string): ChatMessage[] {
    return this.messages.get(chatId) ?? []
  }

  canRead(chat: Chat, agentId: string): boolean {
    if (chat.kind === 'general') return true
    if (chat.kind === 'dm') return chat.dmAgentId === agentId
    return chat.members.includes(agentId)
  }

  canPost(chat: Chat, agentId: string): boolean {
    return this.canRead(chat, agentId)
  }

  chatsVisibleTo(agentId: string): Chat[] {
    return this.chats.filter((c) => this.canRead(c, agentId))
  }

  resolveChat(ref: string, agentId: string): Chat | undefined {
    const r = ref.trim().replace(/^#/, '').toLowerCase()
    if (['dm', 'user', 'private', 'direct', `dm-${agentId}`].includes(r)) return this.chat(`dm-${agentId}`)
    const candidates = this.chats.filter((c) => c.kind !== 'dm')
    return (
      candidates.find((c) => c.id === r) ??
      candidates.find((c) => c.name.toLowerCase() === r) ??
      candidates.find((c) => slugify(c.name) === slugify(r))
    )
  }

  private uniqueChatId(name: string): string {
    const base = slugify(name).slice(0, 40) || 'chat'
    let id = base
    let n = 2
    while (id === 'general' || id.startsWith('dm-') || this.chats.some((c) => c.id === id)) id = `${base}-${n++}`
    return id
  }

  createChat(name: string, members: string[], createdBy: string, topic?: string): Chat {
    const clean = name.trim().replace(/^#/, '').slice(0, 60) || 'chat'
    const uniq = [...new Set(members.filter((id) => this.member(id)))]
    const chat: Chat = { id: this.uniqueChatId(clean), kind: 'group', name: clean, members: uniq, createdBy, createdAt: Date.now(), topic }
    this.chats.push(chat)
    this.messages.set(chat.id, [])
    this.projectFile.schedule()
    this.emit({ type: 'chat:upsert', chat })
    const creator = this.memberName(createdBy)
    this.postMessage(chat.id, SYSTEM_ID, `${creator} ${tr('creates the chat', 'создаёт чат')}${topic ? ` — ${topic}` : ''}`, 'event')
    for (const id of uniq) {
      if (id === createdBy) continue
      this.agents.get(id)?.deliver({
        kind: 'system',
        text:
          `${this.formatAuthor(createdBy)} added you to a new chat #${chat.name} (chat: "${chat.id}") with ` +
          `${uniq.map((x) => '@' + this.memberHandle(x)).join(', ')}.${topic ? ` Topic: ${topic}.` : ''}`
      })
    }
    return chat
  }

  addToChat(chatId: string, ids: string[], by: string): string[] {
    const chat = this.chat(chatId)
    if (!chat || chat.kind !== 'group') return []
    const added = ids.filter((id) => this.member(id) && !chat.members.includes(id))
    if (!added.length) return []
    chat.members = [...chat.members, ...added]
    this.projectFile.schedule()
    this.emit({ type: 'chat:upsert', chat })
    this.postMessage(chat.id, SYSTEM_ID, tr(`${this.memberName(by)} adds ${added.map((id) => this.memberName(id)).join(', ')}`, `${this.memberName(by)} добавляет ${added.map((id) => this.memberName(id)).join(', ')}`), 'event')
    for (const id of added) {
      this.agents.get(id)?.deliver({
        kind: 'system',
        text: `${this.formatAuthor(by)} added you to #${chat.name} (chat: "${chat.id}"). Use read_chat("${chat.id}") to catch up.`
      })
    }
    return added
  }

  leaveChat(chatId: string, agentId: string): void {
    const chat = this.chat(chatId)
    if (!chat || chat.kind !== 'group' || !chat.members.includes(agentId)) return
    chat.members = chat.members.filter((id) => id !== agentId)
    this.projectFile.schedule()
    this.emit({ type: 'chat:upsert', chat })
    this.postMessage(chat.id, SYSTEM_ID, tr(`${this.memberName(agentId)} leaves the chat`, `${this.memberName(agentId)} выходит из чата`), 'event')
    const a = this.agents.get(agentId)
    if (a && a.state.location === chatId) a.setLocation('general')
  }

  announceWorking(agentId: string, prevLocation: string, note?: string): void {
    const chat = this.chat(prevLocation)
    if (!chat) return
    this.postMessage(chat.id, SYSTEM_ID, `${this.memberName(agentId)} → Working${note ? `: ${note}` : ''}`, 'event')
  }

  /** Stores a message and routes it to the agents who should hear about it. */
  postMessage(chatId: string, author: string, text: string, kind: ChatMessage['kind'] = 'text'): ChatMessage | undefined {
    const chat = this.chat(chatId)
    if (!chat) return undefined
    const list = this.messages.get(chatId) ?? []
    const targets = [...this.members.map((m) => ({ id: m.agentId, handle: m.handle })), { id: USER_ID, handle: 'user' }]
    const mentions = kind === 'text' ? findMentions(text, targets) : []
    const msg: ChatMessage = {
      id: randomUUID(),
      chatId,
      seq: (list[list.length - 1]?.seq ?? 0) + 1,
      author,
      text,
      ts: Date.now(),
      mentions,
      kind
    }
    list.push(msg)
    this.messages.set(chatId, list)
    appendLineSync(this.messagePath(chatId), msg)
    this.emit({ type: 'message', message: msg })
    if (author === USER_ID) this.userReadSeq[chatId] = msg.seq
    this.emitUnread()
    if (kind === 'event') return msg

    // Mentioning a teammate in a group chat brings them in.
    const mentionedAgents = mentions.filter((id) => id !== USER_ID && id !== author)
    if (chat.kind === 'group') {
      const outsiders = mentionedAgents.filter((id) => !chat.members.includes(id))
      if (outsiders.length) this.addToChat(chat.id, outsiders, author)
    }

    const recipients =
      chat.kind === 'general' ? this.members.map((m) => m.agentId) : chat.kind === 'dm' ? [chat.dmAgentId!] : [...chat.members]
    // A teammate answered here: a team-wide question from the user no longer needs everyone to reply.
    if (this.member(author)) for (const a of this.agents.values()) if (a.id !== author) a.teamAnswered(chatId)
    for (const id of recipients) {
      if (id === author) continue
      const agent = this.agents.get(id)
      const member = this.member(id)
      if (!agent || !member) continue
      // The user: to this model directly (dm, @mention) -> it must answer; to the whole team -> someone must;
      // addressed to other models -> just for its information.
      const priority: Priority =
        author === USER_ID
          ? chat.kind === 'dm' || mentions.includes(id)
            ? 'user'
            : mentionedAgents.length === 0
              ? 'user_team'
              : 'normal'
          : mentions.includes(id)
            ? 'mention'
            : 'normal'
      if (priority === 'normal' && member.dnd) continue
      const full =
        priority !== 'normal' ||
        agent.state.location === chat.id ||
        chat.kind === 'dm' ||
        (chat.kind === 'group' && chat.members.length <= 2)
      agent.deliver({ kind: 'message', msg, delivery: full ? 'full' : 'notice', priority })
    }
    // @mention of someone who can't see this chat (e.g. the user's private chat with another model).
    if (chat.kind === 'dm') {
      for (const id of mentionedAgents) {
        if (id === chat.dmAgentId) continue
        this.agents.get(id)?.deliver({
          kind: 'system',
          text: `${this.formatAuthor(author)} mentioned you in a private chat you can't access (between the user and @${this.memberHandle(chat.dmAgentId!)}):\n${text}\nReply in #general or your own "dm" if needed.`
        })
      }
    }
    return msg
  }

  // ------------------------------------------------------------ user-facing actions

  async sendUserMessage(chatId: string, text: string): Promise<CommandResult | null> {
    const trimmed = text.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return runUserCommand(this, chatId, trimmed)
    const chat = this.chat(chatId)
    if (!chat) return { ok: false, text: tr('Chat not found', 'Чат не найден') }
    // A paused model still gets the message; it will answer once resumed.
    this.postMessage(chatId, USER_ID, trimmed.startsWith('//') ? trimmed.slice(1) : trimmed)
    return null
  }

  userCreateChat(name: string, members: string[]): string {
    return this.createChat(name, members, USER_ID).id
  }

  markRead(chatId: string): void {
    const list = this.messages.get(chatId)
    const last = list?.[list.length - 1]?.seq ?? 0
    if ((this.userReadSeq[chatId] ?? 0) >= last) return
    this.userReadSeq[chatId] = last
    this.projectFile.schedule()
    this.emitUnread()
  }

  private unreadCounts(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const c of this.chats) {
      const seen = this.userReadSeq[c.id] ?? 0
      out[c.id] = (this.messages.get(c.id) ?? []).filter((m) => m.seq > seen && m.kind === 'text' && m.author !== USER_ID).length
    }
    return out
  }

  private emitUnread(): void {
    this.emit({ type: 'unread', unread: this.unreadCounts() })
  }

  loadOlder(chatId: string, beforeSeq: number): { messages: ChatMessage[]; hasMore: boolean } {
    const list = (this.messages.get(chatId) ?? []).filter((m) => m.seq < beforeSeq)
    const page = list.slice(-SNAPSHOT_MESSAGES)
    return { messages: page, hasMore: list.length > page.length }
  }

  clearAgent(agentId: string): void {
    this.agents.get(agentId)?.clear()
  }

  // ------------------------------------------------------------ approvals

  requestApproval(agentId: string, tool: string, title: string, detail: string, scope?: string): Promise<{ decision: ApprovalDecision; reason?: string }> {
    const req: ApprovalRequest = { id: randomUUID(), agentId, tool, title, detail, ts: Date.now(), sessionScope: scope }
    return new Promise((resolve) => {
      this.approvals.set(req.id, { req, resolve })
      this.emit({ type: 'approval:add', approval: req })
    })
  }

  resolveApproval(id: string, decision: ApprovalDecision, reason?: string): void {
    const entry = this.approvals.get(id)
    if (!entry) return
    this.approvals.delete(id)
    this.emit({ type: 'approval:remove', id })
    const { req } = entry
    if (decision === 'allow-session' && req.sessionScope) {
      this.logEvent('info', tr(`${this.memberName(req.agentId)}: allowed until the end of the session — ${req.sessionScope}`, `${this.memberName(req.agentId)}: разрешено до конца сессии — ${req.sessionScope}`), req.agentId)
    }
    entry.resolve({ decision, reason })
  }

  cancelApprovals(agentId: string): void {
    for (const [id, { req, resolve }] of this.approvals) {
      if (req.agentId !== agentId) continue
      this.approvals.delete(id)
      this.emit({ type: 'approval:remove', id })
      resolve({ decision: 'deny', reason: 'interrupted' })
    }
  }

  // ------------------------------------------------------------ conflicts

  reportConflict(agentA: string, agentB: string, relPath: string, kind: 'stale' | 'overlap'): void {
    const a = this.formatAuthor(agentA)
    const b = this.agents.get(agentB)
    if (kind === 'stale') {
      b?.deliver({
        kind: 'system',
        text: `CONFLICT on ${relPath}: ${a} tried to edit it, but you changed it after they had read it, so their edit was rejected. They will re-read it. If you are both working on this file, agree who does what.`
      })
      this.logEvent('warn', tr(`Conflict: ${this.memberName(agentA)} and ${this.memberName(agentB)} — ${relPath} (edit rejected, both notified)`, `Конфликт: ${this.memberName(agentA)} и ${this.memberName(agentB)} — ${relPath} (правка отклонена, оба уведомлены)`))
    } else {
      b?.deliver({
        kind: 'system',
        text: `Heads-up on ${relPath}: ${a} just edited it, and you edited it recently too. Re-read it before your next edit, and coordinate if you are working on the same part.`
      })
      this.logEvent('warn', tr(`Overlap: ${this.memberName(agentA)} and ${this.memberName(agentB)} are both editing ${relPath} (both notified)`, `Пересечение: ${this.memberName(agentA)} и ${this.memberName(agentB)} правят ${relPath} (оба уведомлены)`))
    }
    this.toast('warn', tr(`File conflict in ${relPath}: ${this.memberName(agentA)} ↔ ${this.memberName(agentB)}`, `Конфликт файла ${relPath}: ${this.memberName(agentA)} ↔ ${this.memberName(agentB)}`))
  }

  // ------------------------------------------------------------ snapshot

  snapshot(): ProjectSnapshot {
    const messages: Record<string, ChatMessage[]> = {}
    const hasMore: Record<string, boolean> = {}
    for (const c of this.chats) {
      const list = this.messages.get(c.id) ?? []
      messages[c.id] = list.slice(-SNAPSHOT_MESSAGES)
      hasMore[c.id] = list.length > SNAPSHOT_MESSAGES
    }
    const agents: ProjectSnapshot['agents'] = {}
    const logs: ProjectSnapshot['logs'] = {}
    for (const [id, a] of this.agents) {
      agents[id] = a.state
      logs[id] = a.log.slice(-400)
    }
    return {
      meta: this.meta,
      members: this.members,
      chats: this.chats,
      messages,
      hasMoreMessages: hasMore,
      agents,
      logs,
      approvals: [...this.approvals.values()].map((x) => x.req),
      events: this.events.slice(-300),
      commands: this.processes.list().map((r) => ({ ...r, output: r.output.slice(-20_000) })),
      unread: this.unreadCounts()
    }
  }

  saveMetaNow(): void {
    writeJsonSync(join(this.dir, 'project.json'), { meta: this.meta, members: this.members, chats: this.chats, userReadSeq: this.userReadSeq })
  }
}
