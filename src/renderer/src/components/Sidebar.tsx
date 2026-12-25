import { useCallback, useEffect, useState } from 'react'
import type { FileEntry } from '@shared/types'
import { tr } from '@shared/i18n'
import { useStore } from '../store'
import { ACTIVITY_LABEL, api, askConfirm, fmtTokens, locationLabel } from '../util'
import { Avatar, Icon } from './common'
import { SettingsView } from './SettingsView'

function Section({ title, children, actions, defaultOpen = true }: { title: string; children: React.ReactNode; actions?: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div>
      <div className="section-head" onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        <span className="title">{title}</span>
        <span className="actions" onClick={(e) => e.stopPropagation()}>
          {actions}
        </span>
      </div>
      {open && children}
    </div>
  )
}

function ChatsView() {
  const chats = useStore((s) => s.chats)
  const members = useStore((s) => s.members)
  const agents = useStore((s) => s.agents)
  const unread = useStore((s) => s.unread)
  const activeTab = useStore((s) => s.activeTab)
  const openTab = useStore((s) => s.openTab)
  const set = useStore((s) => s.set)

  const groups = chats.filter((c) => c.kind === 'group')
  const dms = chats.filter((c) => c.kind === 'dm')
  const row = (id: string, content: React.ReactNode, extraClass = ''): React.ReactNode => {
    const n = unread[id] ?? 0
    return (
      <div key={id} className={`list-row${activeTab === `chat:${id}` ? ' active' : ''}${n ? ' unread' : ''} ${extraClass}`} onClick={() => openTab({ kind: 'chat', id })}>
        {content}
        {n > 0 && <span className="count-badge">{n > 99 ? '99+' : n}</span>}
      </div>
    )
  }

  return (
    <>
      <Section title={tr('Team', 'Общий')}>
        {row(
          'general',
          <>
            <Icon name="comment-discussion" className="small" />
            <span className="label">general</span>
          </>
        )}
      </Section>
      <Section
        title={tr('Group chats', 'Групповые чаты') + (groups.length ? ` (${groups.length})` : '')}
        actions={
          <button className="icon-btn" title={tr('New chat', 'Новый чат')} onClick={() => set('modal', { kind: 'newchat' })}>
            <Icon name="add" className="small" />
          </button>
        }
      >
        {groups.length === 0 && <div className="empty-state" style={{ paddingTop: 4 }}>{tr('The models create these when they need them. You can also add one with “+”.', 'Модели создадут их сами, когда понадобится. Или создайте вручную: «+».')}</div>}
        {groups.map((c) =>
          row(
            c.id,
            <>
              <Icon name="organization" className="small" />
              <span className="label" title={c.topic}>
                {c.name}
              </span>
              <span className="member-stack">
                {c.members.slice(0, 4).map((id) => {
                  const m = members.find((x) => x.agentId === id)
                  return m ? <Avatar key={id} member={m} size={16} /> : null
                })}
              </span>
            </>
          )
        )}
      </Section>
      <Section title={tr('Private chats', 'Личные чаты')}>
        {dms.length === 0 && <div className="empty-state" style={{ paddingTop: 4 }}>{tr('Each model gets a private chat with you.', 'У каждой модели будет личный чат с вами.')}</div>}
        {dms.map((c) => {
          const m = members.find((x) => x.agentId === c.dmAgentId)
          const a = m ? agents[m.agentId] : undefined
          return row(
            c.id,
            <>
              <Avatar member={m} state={a} size={18} />
              <span className="label">{c.name}</span>
              <span className={`muted act-${a?.activity}`} style={{ fontSize: 11 }}>
                {a && a.activity !== 'idle' ? ACTIVITY_LABEL[a.activity] : ''}
              </span>
            </>
          )
        })}
      </Section>
    </>
  )
}

function TreeNode({ entry, depth, refreshKey }: { entry: FileEntry; depth: number; refreshKey: number }) {
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<FileEntry[] | null>(null)
  const openTab = useStore((s) => s.openTab)
  const active = useStore((s) => s.activeTab === `file:${entry.path}`)

  const load = useCallback(async () => {
    setChildren(await api.listFiles(entry.path))
  }, [entry.path])

  useEffect(() => {
    if (open) void load()
  }, [open, load, refreshKey])

  return (
    <>
      <div
        className={`list-row tree-row${active ? ' active' : ''}`}
        style={{ paddingLeft: 8 + depth * 12 }}
        onClick={() => (entry.dir ? setOpen(!open) : openTab({ kind: 'file', path: entry.path }))}
        title={entry.path}
      >
        {entry.dir ? <Icon name={open ? 'chevron-down' : 'chevron-right'} className="small" /> : <span style={{ width: 14 }} />}
        <Icon name={entry.dir ? (open ? 'folder-opened' : 'folder') : 'file'} className="small" />
        <span className="label">{entry.name}</span>
      </div>
      {open && children?.map((c) => <TreeNode key={c.path} entry={c} depth={depth + 1} refreshKey={refreshKey} />)}
    </>
  )
}

function ExplorerView() {
  const meta = useStore((s) => s.meta)
  const [root, setRoot] = useState<FileEntry[]>([])
  const [refreshKey, setRefreshKey] = useState(0)

  const load = useCallback(async () => setRoot(await api.listFiles('.')), [])
  useEffect(() => {
    void load()
    const onChange = (): void => {
      setRefreshKey((k) => k + 1)
      void load()
    }
    window.addEventListener('crew:files-changed', onChange)
    return () => window.removeEventListener('crew:files-changed', onChange)
  }, [load])

  return (
    <Section
      title={meta?.name ?? tr('Project', 'Проект')}
      actions={
        <>
          <button className="icon-btn" title={tr('Refresh', 'Обновить')} onClick={() => void load()}>
            <Icon name="refresh" className="small" />
          </button>
          <button className="icon-btn" title={tr('Open folder', 'Открыть папку в системе')} onClick={() => void api.openExternal('.')}>
            <Icon name="folder-opened" className="small" />
          </button>
        </>
      }
    >
      {root.length === 0 && <div className="empty-state">{tr('The folder is empty', 'Папка пуста')}</div>}
      {root.map((e) => (
        <TreeNode key={e.path} entry={e} depth={0} refreshKey={refreshKey} />
      ))}
    </Section>
  )
}

function TeamView() {
  const members = useStore((s) => s.members)
  const agents = useStore((s) => s.agents)
  const chats = useStore((s) => s.chats)
  const profiles = useStore((s) => s.profiles)
  const inspectorAgent = useStore((s) => s.inspectorAgent)
  const inspect = useStore((s) => s.inspect)
  const set = useStore((s) => s.set)

  return (
    <>
      <Section
        title={tr(`Team (${members.length})`, `Команда (${members.length})`)}
        actions={
          <button className="icon-btn" title={tr('Add a model', 'Добавить модель')} onClick={() => set('modal', { kind: 'addmember' })}>
            <Icon name="add" className="small" />
          </button>
        }
      >
        {members.map((m) => {
          const a = agents[m.agentId]
          const p = profiles.find((x) => x.id === m.profileId)
          return (
            <div
              key={m.agentId}
              className={`list-row${inspectorAgent === m.agentId ? ' active' : ''}`}
              style={{ height: 44, paddingLeft: 14 }}
              onClick={() => inspect(m.agentId)}
            >
              <Avatar member={m} state={a} size={26} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row" style={{ gap: 6 }}>
                  <span style={{ fontWeight: 600 }}>{m.name}</span>
                  <span className="faint" style={{ fontSize: 11 }}>
                    {m.permission}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {locationLabel(a, chats)} · <span className={`act-${a?.activity}`}>{a ? ACTIVITY_LABEL[a.activity] : ''}</span> · {fmtTokens((a?.tokens.input ?? 0) + (a?.tokens.cacheRead ?? 0) + (a?.tokens.cacheWrite ?? 0) + (a?.tokens.output ?? 0))} {tr('tok.', 'ток.')}
                </div>
                {!p && <div style={{ color: 'var(--error)', fontSize: 11 }}>{tr('connection deleted from the library', 'подключение удалено из библиотеки')}</div>}
              </div>
              <button
                className="icon-btn"
                title={tr('Remove from the team', 'Убрать из команды')}
                aria-label={tr(`Remove ${m.name} from the team`, `Убрать ${m.name} из команды`)}
                onClick={async (e) => {
                  e.stopPropagation()
                  if (await askConfirm({ title: tr(`Remove ${m.name} from the team?`, `Убрать ${m.name} из команды?`), text: tr('The model will stop, and its private chat with you will be hidden.', 'Модель остановится, а её личный чат с вами будет скрыт.'), action: tr('Remove', 'Убрать') })) void api.removeMember(m.agentId)
                }}
              >
                <Icon name="trash" className="small" />
              </button>
            </div>
          )
        })}
        {members.length === 0 && (
          <div className="empty-state">
            {tr('No one on the team yet. ', 'В команде пока никого. ')}<a onClick={() => set('modal', { kind: 'addmember' })}>{tr('Add a model', 'Добавить модель')}</a>
          </div>
        )}
      </Section>
    </>
  )
}

const TITLES = {
  get chats() { return tr('Chats', 'Чаты') },
  get files() { return tr('Files', 'Проводник') },
  get team() { return tr('Team', 'Команда') },
  get settings() { return tr('Settings', 'Настройки') }
}

export function Sidebar() {
  const view = useStore((s) => s.sideView)
  return (
    <>
      <div className="sidebar-header">
        <span className="title">{TITLES[view]}</span>
      </div>
      <div className="sidebar-body">
        {view === 'chats' && <ChatsView />}
        {view === 'files' && <ExplorerView />}
        {view === 'team' && <TeamView />}
        {view === 'settings' && <SettingsView />}
      </div>
    </>
  )
}
