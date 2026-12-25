import { useEffect } from 'react'
import { saveUi, tabKey, useStore, type SideView } from './store'
import { api, chatTitle, MOD } from './util'
import { AgentInspector } from './components/AgentInspector'
import { ChatView } from './components/ChatView'
import { BottomPanel, Overlays, StatusBar, TeamStrip } from './components/Chrome'
import { Icon, LanguageSwitch, Logo, Resizer } from './components/common'
import { FileView } from './components/FileView'
import { ConfirmDialog, Modals } from './components/Modals'
import { Sidebar } from './components/Sidebar'
import { Welcome } from './components/Welcome'
import { tr } from '@shared/i18n'

function ActivityBar() {
  const view = useStore((s) => s.sideView)
  const visible = useStore((s) => s.sidebarVisible)
  const unread = useStore((s) => s.unread)
  const approvals = useStore((s) => s.approvals.length)
  const set = useStore((s) => s.set)
  const totalUnread = Object.values(unread).reduce((a, b) => a + b, 0)

  const item = (id: SideView, icon: string, title: string, badge?: number): React.ReactNode => (
    <button
      className={`item${view === id && visible ? ' active' : ''}`}
      title={title}
      aria-label={title}
      onClick={() => {
        if (view === id) set('sidebarVisible', !visible)
        else {
          set('sideView', id)
          set('sidebarVisible', true)
        }
      }}
    >
      <Icon name={icon} />
      {!!badge && <span className="badge">{badge > 99 ? '99+' : badge}</span>}
    </button>
  )

  return (
    <div className="activitybar">
      {item('chats', 'comment-discussion', tr(`Chats (${MOD}+1)`, `Чаты (${MOD}+1)`), totalUnread)}
      {item('files', 'files', tr(`Files (${MOD}+2)`, `Проводник (${MOD}+2)`))}
      {item('team', 'organization', tr(`Team (${MOD}+3)`, `Команда (${MOD}+3)`), approvals)}
      <div className="grow" />
      {item('settings', 'settings-gear', tr('Settings', 'Настройки'))}
    </div>
  )
}

function Tabs() {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTab)
  const chats = useStore((s) => s.chats)
  const unread = useStore((s) => s.unread)
  const set = useStore((s) => s.set)
  const closeTab = useStore((s) => s.closeTab)
  return (
    <div className="tabs">
      {tabs.map((t) => {
        const key = tabKey(t)
        const chat = t.kind === 'chat' ? chats.find((c) => c.id === t.id) : undefined
        const label = t.kind === 'chat' ? chatTitle(chat) : t.path.split('/').pop()
        const n = t.kind === 'chat' && active !== key ? (unread[t.id] ?? 0) : 0
        return (
          <div
            key={key}
            className={`tab${active === key ? ' active' : ''}`}
            onClick={() => set('activeTab', key)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault()
                closeTab(key)
              }
            }}
            title={t.kind === 'file' ? t.path : undefined}
          >
            <Icon name={t.kind === 'file' ? 'file' : chat?.kind === 'dm' ? 'comment' : chat?.kind === 'group' ? 'organization' : 'comment-discussion'} className="small" />
            <span className="label">{label}</span>
            {n > 0 && <span className="count-badge">{n}</span>}
            <button
              className="icon-btn close"
              title={tr(`Close (${MOD}+W)`, `Закрыть (${MOD}+W)`)}
              aria-label={tr(`Close tab ${label}`, `Закрыть вкладку ${label}`)}
              onClick={(e) => {
                e.stopPropagation()
                closeTab(key)
              }}
            >
              <Icon name="close" className="small" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

function Editor() {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTab)
  const tab = tabs.find((t) => tabKey(t) === active)
  if (!tab)
    return (
      <div className="chat-empty">
        <div className="big">
          <Icon name="comment-discussion" />
        </div>
        <p>{tr('Open a chat on the left', 'Откройте чат слева')}</p>
      </div>
    )
  if (tab.kind === 'chat') return <ChatView chatId={tab.id} key={tab.id} />
  return <FileView path={tab.path} key={tab.path} />
}

function Workbench() {
  const sidebarVisible = useStore((s) => s.sidebarVisible)
  const sidebarWidth = useStore((s) => s.sidebarWidth)
  const inspectorOpen = useStore((s) => s.inspectorOpen)
  const inspectorWidth = useStore((s) => s.inspectorWidth)
  const inspectorAgent = useStore((s) => s.inspectorAgent)
  const members = useStore((s) => s.members)
  const panelOpen = useStore((s) => s.panelOpen)
  const panelHeight = useStore((s) => s.panelHeight)
  const set = useStore((s) => s.set)
  const agentId = inspectorAgent && members.some((m) => m.agentId === inspectorAgent) ? inspectorAgent : members[0]?.agentId

  return (
    <div className="workbench">
      <ActivityBar />
      {sidebarVisible && (
        <>
          <div className="sidebar" style={{ width: sidebarWidth }}>
            <Sidebar />
          </div>
          <Resizer
            onResize={(d) => set('sidebarWidth', Math.min(520, Math.max(180, useStore.getState().sidebarWidth + d)))}
            onDone={() => saveUi('sidebarWidth', useStore.getState().sidebarWidth)}
          />
        </>
      )}
      <div className="main">
        <TeamStrip />
        <Tabs />
        <div className="center">
          <Editor />
        </div>
        {panelOpen && (
          <>
            <Resizer
              direction="y"
              onResize={(d) => set('panelHeight', Math.min(700, Math.max(100, useStore.getState().panelHeight - d)))}
              onDone={() => saveUi('panelHeight', useStore.getState().panelHeight)}
            />
            <div className="panel" style={{ height: panelHeight }}>
              <BottomPanel />
            </div>
          </>
        )}
      </div>
      {inspectorOpen && agentId && (
        <>
          <Resizer
            onResize={(d) => set('inspectorWidth', Math.min(760, Math.max(280, useStore.getState().inspectorWidth - d)))}
            onDone={() => saveUi('inspectorWidth', useStore.getState().inspectorWidth)}
          />
          <div className="inspector" style={{ width: inspectorWidth }}>
            <AgentInspector agentId={agentId} key={agentId} />
          </div>
        </>
      )}
    </div>
  )
}

function TitleBar() {
  const meta = useStore((s) => s.meta)
  const inspectorOpen = useStore((s) => s.inspectorOpen)
  const panelOpen = useStore((s) => s.panelOpen)
  const sidebarVisible = useStore((s) => s.sidebarVisible)
  const set = useStore((s) => s.set)
  return (
    <div className="titlebar">
      <div className="logo">
        <Logo />
        CrewBench
      </div>
      {meta && <span className="project-name">{meta.name}</span>}
      <span className="spacer" />
      <LanguageSwitch />
      {meta && (
        <div className="row no-drag" style={{ gap: 2 }}>
          <button className={`icon-btn${sidebarVisible ? ' active' : ''}`} title={tr(`Sidebar (${MOD}+B)`, `Боковая панель (${MOD}+B)`)} onClick={() => set('sidebarVisible', !sidebarVisible)}>
            <Icon name="layout-sidebar-left" />
          </button>
          <button
            className={`icon-btn${panelOpen ? ' active' : ''}`}
            title={tr(`Bottom panel (${MOD}+J)`, `Нижняя панель (${MOD}+J)`)}
            onClick={() => {
              set('panelOpen', !panelOpen)
              saveUi('panelOpen', !panelOpen)
            }}
          >
            <Icon name="layout-panel" />
          </button>
          <button
            className={`icon-btn${inspectorOpen ? ' active' : ''}`}
            title={tr(`Model activity (${MOD}+Shift+A)`, `Активность модели (${MOD}+Shift+A)`)}
            onClick={() => {
              set('inspectorOpen', !inspectorOpen)
              saveUi('inspectorOpen', !inspectorOpen)
            }}
          >
            <Icon name="layout-sidebar-right" />
          </button>
          <button className="icon-btn" title={tr('Close project', 'Закрыть проект')} onClick={() => void api.closeProject()}>
            <Icon name="close-all" />
          </button>
        </div>
      )}
    </div>
  )
}

export function App() {
  const meta = useStore((s) => s.meta)
  const apply = useStore((s) => s.apply)
  const set = useStore((s) => s.set)
  const language = useStore((s) => s.settings?.language)

  useEffect(() => {
    const off = api.onEvent(apply)
    void (async () => {
      set('profiles', await api.listProfiles())
      set('projects', await api.listProjects())
    })()
    return off
  }, [apply, set])

  useEffect(() => {
    if (!meta) void api.listProjects().then((p) => set('projects', p))
  }, [meta, set])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const s = useStore.getState()
      if (!(e.ctrlKey || e.metaKey) || e.altKey || !s.meta || s.modal || s.confirm) return
      // Physical keys, not characters: on a Russian layout Ctrl+B arrives as "и".
      if (e.code === 'KeyB') {
        e.preventDefault()
        s.set('sidebarVisible', !s.sidebarVisible)
      } else if (e.code === 'KeyJ') {
        e.preventDefault()
        s.set('panelOpen', !s.panelOpen)
        saveUi('panelOpen', !s.panelOpen)
      } else if (e.shiftKey && e.code === 'KeyA') {
        e.preventDefault()
        s.set('inspectorOpen', !s.inspectorOpen)
        saveUi('inspectorOpen', !s.inspectorOpen)
      } else if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') {
        e.preventDefault()
        s.set('sideView', (['chats', 'files', 'team'] as const)[Number(e.code.slice(5)) - 1])
        s.set('sidebarVisible', true)
      } else if (e.code === 'KeyW') {
        e.preventDefault()
        if (s.activeTab) s.closeTab(s.activeTab)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    // The key remounts the whole tree when the language changes: texts are plain function calls, not state.
    <div className="app" key={language}>
      <TitleBar />
      {meta ? <Workbench /> : <Welcome />}
      {meta && <StatusBar />}
      <Overlays />
      <Modals />
      <ConfirmDialog />
    </div>
  )
}
