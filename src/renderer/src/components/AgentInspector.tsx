import { memo, useEffect, useRef, useState } from 'react'
import type { LogItem, PermissionMode } from '@shared/types'
import { useStore } from '../store'
import { ACTIVITY_ICON, ACTIVITY_LABEL, api, estimateCost, fmtTime, fmtTokens, inkColor, locationLabel, providerLabel } from '../util'
import { Avatar, Icon } from './common'
import { Markdown } from './Markdown'
import { ContextEconomyControl } from './ContextEconomyControl'

const TOOL_ICON: Record<string, string> = {
  read_file: 'file',
  write_file: 'new-file',
  edit_file: 'edit',
  list_dir: 'list-tree',
  glob: 'search',
  grep: 'search',
  run_command: 'terminal',
  command_output: 'output',
  kill_command: 'stop-circle',
  web_fetch: 'globe',
  send_message: 'comment',
  read_chat: 'comment-discussion',
  list_chats: 'list-flat',
  create_chat: 'add',
  invite_to_chat: 'person-add',
  leave_chat: 'sign-out',
  set_status: 'circle-filled',
  set_dnd: 'bell-slash',
  team_status: 'organization',
  update_todos: 'checklist'
}

function DiffView({ diff }: { diff: string }) {
  const lines = diff.replace(/\n+$/, '').split('\n').filter((l) => !l.startsWith('Index:') && !l.startsWith('===='))
  return (
    <pre className="diff">
      {lines.map((l, i) => {
        const cls = l.startsWith('+++') || l.startsWith('---') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : ''
        return cls ? (
          <span key={i} className={cls}>
            {l || ' '}
          </span>
        ) : (
          <span key={i}>
            {l}
            {'\n'}
          </span>
        )
      })}
    </pre>
  )
}

/** "[#general] 19:24 ★ Max (the user) [FROM THE USER…]:\ntext" -> "★ Max: text" for a one-line header. */
function inboxPreview(text: string): string {
  const first = text.split('\n\n')[0]
  const m = /^\[#([^\]]+)\] (?:\d\d:\d\d )?(.+?)(?: \[[^\]]*\])?:\n([\s\S]*)$/.exec(first)
  const line = m ? `#${m[1].replace(/ \(private with the user\)$/, '')} · ${m[2].replace(/ \((the user|@[^)]+)\)$/, '')}: ${m[3]}` : first.replace(/^\[notice\] /, '')
  // Each event starts a line with "[#chat]" or "[notice]"; message bodies may contain blank lines themselves.
  const more = (text.match(/(^|\n\n)\[(#|notice\])/g)?.length ?? 1) - 1
  return line.replace(/\s+/g, ' ').slice(0, 110) + (more > 0 ? `  (+${more})` : '')
}

function toolInputPreview(item: Extract<LogItem, { kind: 'tool' }>): string | null {
  const input = (item.input ?? {}) as Record<string, unknown>
  if (item.name === 'send_message') return String(input.text ?? '')
  if (item.name === 'write_file' || item.name === 'edit_file') return null
  const s = JSON.stringify(input, null, 2)
  return s === '{}' ? null : s
}

const FeedItem = memo(function FeedItem({ item }: { item: LogItem }) {
  const members = useStore((s) => s.members)
  const [open, setOpen] = useState(item.kind === 'error' || (item.kind === 'tool' && !!item.diff && item.name === 'edit_file'))
  switch (item.kind) {
    case 'inbox': {
      // Collapsed to one line by default: the feed is about what the model does, not what it received.
      const fromUser = item.text.includes('[FROM THE USER')
      return (
        <div className={`feed-item inbox${fromUser ? ' from-user' : ''}`}>
          <div className="fhead" onClick={() => setOpen(!open)}>
            <Icon name={open ? 'chevron-down' : 'mail'} className="small" />
            <span className="t" style={{ fontFamily: 'var(--sans)' }}>
              {open ? 'Входящие' : inboxPreview(item.text)}
            </span>
            <span className="when">{fmtTime(item.ts)}</span>
          </div>
          {open && <div className="content selectable">{item.text}</div>}
        </div>
      )
    }
    case 'thinking':
      if (!item.text.trim()) return null
      return (
        <div className="feed-item thinking">
          <div className="fhead" onClick={() => setOpen(!open)}>
            <Icon name={item.streaming ? 'loading' : 'lightbulb'} className={`small${item.streaming ? ' spin' : ''}`} />
            <span className="t" style={{ fontFamily: 'var(--sans)', fontStyle: 'italic' }}>
              {open || item.streaming ? 'Размышления' : item.text.replace(/\s+/g, ' ').slice(0, 90)}
            </span>
            <span className="when">{fmtTime(item.ts)}</span>
          </div>
          {(open || item.streaming) && <div className="content selectable">{item.text}</div>}
        </div>
      )
    case 'text':
      if (!item.text.trim()) return null
      return (
        <div className="feed-item text">
          <div className="content">
            <Markdown text={item.text} members={members} />
          </div>
        </div>
      )
    case 'tool': {
      const preview = toolInputPreview(item)
      const icon = item.status === 'running' ? 'loading' : (TOOL_ICON[item.name] ?? 'tools')
      return (
        <div className="feed-item tool">
          <div className="fhead" onClick={() => setOpen(!open)}>
            <Icon name={icon} className={`small st-${item.status}${item.status === 'running' ? ' spin' : ''}`} />
            <span className="t" title={item.title}>
              {item.title}
            </span>
            {item.status === 'denied' && <span className="st-denied">отклонено</span>}
            {item.status === 'error' && <Icon name="error" className="small st-error" />}
            <span className="when">{fmtTime(item.ts)}</span>
          </div>
          {open && (
            <div className="tool-body selectable">
              {preview && (
                <>
                  <div className="sec">вход</div>
                  <pre>{preview}</pre>
                </>
              )}
              {item.diff && (
                <>
                  <div className="sec">изменения</div>
                  <DiffView diff={item.diff} />
                </>
              )}
              {item.output !== undefined && (
                <>
                  <div className="sec">результат</div>
                  <pre>{item.output}</pre>
                </>
              )}
            </div>
          )}
        </div>
      )
    }
    case 'error':
      return (
        <div className="feed-item error">
          <div className="content selectable">{item.text}</div>
        </div>
      )
    case 'compaction':
      return (
        <div className="feed-item compaction">
          <div className="content">
            <div className="fhead" onClick={() => setOpen(!open)}>
              <Icon name="fold" className="small" />
              <span className="t" style={{ fontFamily: 'var(--sans)' }}>
                {item.before ? `Контекст сжат: ${fmtTokens(item.before)} → ${fmtTokens(item.after)}` : item.summary}
              </span>
              <span className="when">{fmtTime(item.ts)}</span>
            </div>
            {open && item.before > 0 && (
              <div style={{ marginTop: 6 }}>
                <Markdown text={item.summary} />
              </div>
            )}
          </div>
        </div>
      )
  }
})

const MODES: Array<{ id: PermissionMode; label: string; title: string }> = [
  { id: 'read-only', label: 'Read-only', title: 'Только чтение; правки и команды — с подтверждения' },
  { id: 'auto', label: 'Auto', title: 'Правки в папке проекта и типовые команды — сами; остальное — с подтверждения' },
  { id: 'full', label: 'Full', title: 'Полный доступ без подтверждений' }
]

export function AgentInspector({ agentId }: { agentId: string }) {
  const member = useStore((s) => s.members.find((m) => m.agentId === agentId))
  const state = useStore((s) => s.agents[agentId])
  const log = useStore((s) => s.logs[agentId])
  const chats = useStore((s) => s.chats)
  const profile = useStore((s) => s.profiles.find((p) => p.id === member?.profileId))
  const openTab = useStore((s) => s.openTab)
  const feed = useRef<HTMLDivElement>(null)
  const [stick, setStick] = useState(true)

  useEffect(() => {
    const el = feed.current
    if (el && stick) el.scrollTop = el.scrollHeight
  }, [log, stick])

  useEffect(() => setStick(true), [agentId])

  if (!member || !state) return <div className="empty-state">Выберите модель</div>

  const t = state.tokens
  const pct = t.contextWindow ? Math.min(100, (t.context / t.contextWindow) * 100) : 0
  const cost = estimateCost(profile, state)
  const busy = state.activity !== 'idle' && state.activity !== 'paused' && state.activity !== 'error'

  return (
    <>
      <div className="insp-head">
        <div className="row1">
          <Avatar member={member} state={state} size={34} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="nm">
              {member.name} <span className="faint mono" style={{ fontSize: 11.5, fontWeight: 400 }}>@{member.handle}</span>
            </div>
            <div className="model-id" title={profile?.model}>
              {profile ? `${profile.model} · ${providerLabel(profile.baseUrl)}` : 'подключение удалено'}
            </div>
          </div>
          <button className="icon-btn" title="Личный чат" onClick={() => openTab({ kind: 'chat', id: `dm-${agentId}` })}>
            <Icon name="comment" />
          </button>
        </div>
        <div className="state-line">
          <Icon name={ACTIVITY_ICON[state.activity]} className={`small act-${state.activity}${state.activity === 'thinking' ? ' spin' : ''}`} />
          <span className={`act-${state.activity}`}>{ACTIVITY_LABEL[state.activity]}</span>
          <span className="faint">·</span>
          <span>{locationLabel(state, chats)}</span>
          {state.statusNote && <span className="detail">— {state.statusNote}</span>}
        </div>
        {state.activityDetail && (
          <div className="state-line">
            <span className="detail mono" title={state.activityDetail}>
              {state.activityDetail}
            </span>
          </div>
        )}
        <div className="insp-controls">
          {member.paused ? (
            <button className="btn small" onClick={() => void api.setPaused(agentId, false)}>
              <Icon name="debug-start" className="small" /> Продолжить
            </button>
          ) : (
            <button className="btn secondary small" onClick={() => void api.setPaused(agentId, true)} title="Пауза: прервать и не запускать, пока не снимете">
              <Icon name="debug-pause" className="small" /> Пауза
            </button>
          )}
          <button className="btn secondary small" disabled={!busy} onClick={() => void api.stopAgent(agentId)} title="Прервать текущий шаг">
            <Icon name="debug-stop" className="small" /> Стоп
          </button>
          {state.activity === 'error' && !member.paused && (
            <button className="btn secondary small" onClick={() => void api.wakeAgent(agentId)} title="Повторить">
              <Icon name="refresh" className="small" /> Повторить
            </button>
          )}
          <button className="btn secondary small" onClick={() => void api.compactAgent(agentId)} title={member.contextEconomy?.enabled ? 'Сократить контекст локально и сохранить историю в памяти' : 'Сжать контекст с сохранением важного'}>
            <Icon name="collapse-all" className="small" /> Сжать
          </button>
          <ContextEconomyControl key={agentId} member={member} />
          <button
            className={`btn small ${member.dnd ? '' : 'secondary'}`}
            onClick={() => void api.setDnd(agentId, !member.dnd)}
            title="Не беспокоить: уведомления только от вас и прямых @упоминаний"
          >
            <Icon name={member.dnd ? 'bell-slash' : 'bell'} className="small" /> Не беспокоить: {member.dnd ? 'вкл' : 'выкл'}
          </button>
        </div>
        <div className="insp-controls">
          <span className="faint" style={{ fontSize: 11.5 }}>
            Права:
          </span>
          <div className="seg">
            {MODES.map((m) => (
              <button key={m.id} className={`${member.permission === m.id ? 'on' : ''}${m.id === 'full' ? ' warn' : ''}`} title={m.title} onClick={() => void api.setPermission(agentId, m.id)}>
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="stats">
        <div className="stat ctx">
          <div className="row">
            <span className="l">Контекст</span>
            <span className="grow" />
            <span className="mono" style={{ fontSize: 11.5 }}>
              {fmtTokens(t.context)} / {fmtTokens(t.contextWindow)} ({Math.round(pct)}%)
            </span>
          </div>
          <div className="bar">
            <div className={pct > 70 ? 'hot' : ''} style={{ width: `${pct}%` }} />
          </div>
        </div>
        <div className="stat">
          <div className="v">{fmtTokens(t.input + t.cacheRead + t.cacheWrite)}</div>
          <div className="l">вход</div>
        </div>
        <div className="stat">
          <div className="v">{fmtTokens(t.output)}</div>
          <div className="l">выход</div>
        </div>
        <div className="stat">
          <div className="v">{fmtTokens(t.cacheRead)}</div>
          <div className="l">из кэша</div>
        </div>
        <div className="stat">
          <div className="v">{t.requests}</div>
          <div className="l">запросов</div>
        </div>
        <div className="stat">
          <div className="v">{t.compactions}</div>
          <div className="l">сжатий</div>
        </div>
        <div className="stat">
          <div className="v">{cost === null ? '—' : `$${cost.toFixed(2)}`}</div>
          <div className="l">стоимость</div>
        </div>
      </div>
      {state.todos.length > 0 && (
        <div className="todos">
          {state.todos.map((todo, i) => (
            <div key={i} className={`t ${todo.status}`}>
              <Icon
                name={todo.status === 'done' ? 'pass-filled' : todo.status === 'in_progress' ? 'circle-large-filled' : 'circle-large-outline'}
                className="small"
                style={{ color: todo.status === 'in_progress' ? inkColor(member.color) : undefined }}
              />
              <span>{todo.content}</span>
            </div>
          ))}
        </div>
      )}
      <div
        className="feed"
        ref={feed}
        onScroll={(e) => {
          const el = e.currentTarget
          const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60
          if (bottom !== stick) setStick(bottom)
        }}
      >
        {(!log || log.length === 0) && <div className="empty-state">Здесь будет видно, что делает {member.name}: мысли, вызовы инструментов, правки файлов.</div>}
        {log?.map((item) => <FeedItem key={item.id} item={item} />)}
      </div>
    </>
  )
}
