import { create } from 'zustand'
import type {
  AgentState,
  AppSettings,
  ApprovalRequest,
  Chat,
  ChatMessage,
  CommandResult,
  CommandRun,
  CrewEvent,
  LogItem,
  MemberConfig,
  ModelProfile,
  ProjectEvent,
  ProjectMeta
} from '@shared/types'

export type SideView = 'chats' | 'files' | 'team' | 'settings'
export type Tab = { kind: 'chat'; id: string } | { kind: 'file'; path: string }
export type PanelTab = 'events' | 'terminal'

export type Modal =
  | null
  | { kind: 'profile'; profile?: ModelProfile; preset?: 'partner' }
  | { kind: 'newchat' }
  | { kind: 'addmember' }
  | { kind: 'newproject' }
  | { kind: 'settings' }

export interface ConfirmRequest {
  title: string
  text: string
  action: string
  resolve(ok: boolean): void
}

export interface Toast {
  id: number
  level: 'info' | 'warn' | 'error'
  text: string
}

export function tabKey(t: Tab): string {
  return t.kind === 'chat' ? `chat:${t.id}` : `file:${t.path}`
}

interface State {
  // app level
  projects: ProjectMeta[]
  profiles: ModelProfile[]
  settings: AppSettings | null

  // open project
  meta: ProjectMeta | null
  members: MemberConfig[]
  chats: Chat[]
  messages: Record<string, ChatMessage[]>
  hasMore: Record<string, boolean>
  agents: Record<string, AgentState>
  logs: Record<string, LogItem[]>
  approvals: ApprovalRequest[]
  events: ProjectEvent[]
  commands: CommandRun[]
  unread: Record<string, number>

  // UI
  sideView: SideView
  sidebarVisible: boolean
  sidebarWidth: number
  tabs: Tab[]
  activeTab: string | null
  inspectorAgent: string | null
  inspectorOpen: boolean
  inspectorWidth: number
  panelOpen: boolean
  panelTab: PanelTab
  panelHeight: number
  toasts: Toast[]
  notices: Record<string, CommandResult | null>
  drafts: Record<string, string>
  modal: Modal
  confirm: ConfirmRequest | null

  apply(ev: CrewEvent): void
  set<K extends keyof State>(key: K, value: State[K]): void
  openTab(tab: Tab): void
  closeTab(key: string): void
  toast(level: Toast['level'], text: string): void
  dismissToast(id: number): void
  inspect(agentId: string): void
}

let toastSeq = 1

function loadUi<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem('crewbench.ui.' + key)
    return v === null ? fallback : (JSON.parse(v) as T)
  } catch {
    return fallback
  }
}

export function saveUi(key: string, value: unknown): void {
  try {
    localStorage.setItem('crewbench.ui.' + key, JSON.stringify(value))
  } catch {
    // storage unavailable - layout just won't be remembered
  }
}

const emptyProject = {
  meta: null,
  members: [],
  chats: [],
  messages: {},
  hasMore: {},
  agents: {},
  logs: {},
  approvals: [],
  events: [],
  commands: [],
  unread: {},
  tabs: [],
  activeTab: null,
  inspectorAgent: null,
  notices: {},
  // Chat ids repeat between projects ("general"), so a draft must not outlive its project.
  drafts: {}
}

export const useStore = create<State>((set, get) => ({
  projects: [],
  profiles: [],
  settings: null,
  ...emptyProject,
  sideView: 'chats',
  sidebarVisible: true,
  sidebarWidth: loadUi('sidebarWidth', 260),
  inspectorOpen: loadUi('inspectorOpen', true),
  inspectorWidth: loadUi('inspectorWidth', 400),
  panelOpen: loadUi('panelOpen', false),
  panelTab: 'events',
  panelHeight: loadUi('panelHeight', 220),
  toasts: [],
  modal: null,
  confirm: null,

  set: (key, value) => set({ [key]: value } as Partial<State>),

  openTab: (tab) => {
    const key = tabKey(tab)
    const tabs = get().tabs
    set({ tabs: tabs.some((t) => tabKey(t) === key) ? tabs : [...tabs, tab], activeTab: key })
  },

  closeTab: (key) => {
    const tabs = get().tabs
    const idx = tabs.findIndex((t) => tabKey(t) === key)
    const next = tabs.filter((t) => tabKey(t) !== key)
    let active = get().activeTab
    if (active === key) active = next.length ? tabKey(next[Math.min(idx, next.length - 1)]) : null
    set({ tabs: next, activeTab: active })
  },

  toast: (level, text) => {
    const id = toastSeq++
    set({ toasts: [...get().toasts.slice(-4), { id, level, text }] })
    setTimeout(() => get().dismissToast(id), level === 'error' ? 9000 : 5000)
  },

  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  inspect: (agentId) => {
    const s = get()
    if (s.inspectorAgent === agentId && s.inspectorOpen) return
    set({ inspectorAgent: agentId, inspectorOpen: true })
    saveUi('inspectorOpen', true)
  },

  apply: (ev) => {
    const s = get()
    switch (ev.type) {
      case 'project:opened': {
        const snap = ev.snapshot
        const firstAgent = snap.members[0]?.agentId ?? null
        set({
          ...emptyProject,
          meta: snap.meta,
          members: snap.members,
          chats: snap.chats,
          messages: snap.messages,
          hasMore: snap.hasMoreMessages,
          agents: snap.agents,
          logs: snap.logs,
          approvals: snap.approvals,
          events: snap.events,
          commands: snap.commands,
          unread: snap.unread,
          tabs: [{ kind: 'chat', id: 'general' }],
          activeTab: 'chat:general',
          inspectorAgent: firstAgent,
          sideView: 'chats'
        })
        break
      }
      case 'project:closed':
        set({ ...emptyProject })
        break
      case 'members':
        set({ members: ev.members })
        break
      case 'chat:upsert': {
        const exists = s.chats.some((c) => c.id === ev.chat.id)
        set({
          chats: exists ? s.chats.map((c) => (c.id === ev.chat.id ? ev.chat : c)) : [...s.chats, ev.chat],
          messages: s.messages[ev.chat.id] ? s.messages : { ...s.messages, [ev.chat.id]: [] }
        })
        break
      }
      case 'chat:removed': {
        const key = `chat:${ev.chatId}`
        set({ chats: s.chats.filter((c) => c.id !== ev.chatId) })
        if (s.tabs.some((t) => tabKey(t) === key)) get().closeTab(key)
        break
      }
      case 'message': {
        const list = s.messages[ev.message.chatId] ?? []
        if (list.some((m) => m.id === ev.message.id)) break
        set({ messages: { ...s.messages, [ev.message.chatId]: [...list, ev.message] } })
        break
      }
      case 'unread':
        set({ unread: ev.unread })
        break
      case 'agent':
        set({ agents: { ...s.agents, [ev.state.agentId]: ev.state } })
        break
      case 'log:reset':
        set({ logs: { ...s.logs, [ev.agentId]: ev.items } })
        break
      case 'log:upsert': {
        const list = s.logs[ev.agentId] ?? []
        const idx = list.findIndex((l) => l.id === ev.item.id)
        let next: LogItem[]
        if (idx >= 0) {
          next = list.slice()
          // keep text streamed via deltas if the upsert carries less (it never should, but be safe)
          next[idx] = ev.item
        } else next = [...list, ev.item].slice(-600)
        set({ logs: { ...s.logs, [ev.agentId]: next } })
        break
      }
      case 'log:delta': {
        const list = s.logs[ev.agentId]
        if (!list) break
        const idx = list.findIndex((l) => l.id === ev.itemId)
        if (idx < 0) break
        const item = list[idx]
        if (item.kind !== 'text' && item.kind !== 'thinking') break
        const next = list.slice()
        next[idx] = { ...item, text: item.text + ev.delta }
        set({ logs: { ...s.logs, [ev.agentId]: next } })
        break
      }
      case 'approval:add':
        set({ approvals: [...s.approvals.filter((a) => a.id !== ev.approval.id), ev.approval] })
        break
      case 'approval:remove':
        set({ approvals: s.approvals.filter((a) => a.id !== ev.id) })
        break
      case 'event':
        set({ events: [...s.events, ev.event].slice(-500) })
        break
      case 'command': {
        const idx = s.commands.findIndex((c) => c.id === ev.run.id)
        const next = idx >= 0 ? s.commands.map((c) => (c.id === ev.run.id ? ev.run : c)) : [...s.commands, ev.run].slice(-100)
        set({ commands: next })
        break
      }
      case 'files:changed':
        window.dispatchEvent(new CustomEvent('crew:files-changed'))
        break
      case 'library':
        set({ profiles: ev.profiles })
        break
      case 'toast':
        get().toast(ev.level, ev.text)
        break
    }
  }
}))
