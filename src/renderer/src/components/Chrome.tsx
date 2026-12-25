import { useEffect, useRef, useState } from 'react'
import { saveUi, useStore } from '../store'
import { ACTIVITY_LABEL, api, fmtTime, fmtTokens, inkColor, isBusy, locationLabel, MOD, plural } from '../util'
import { Avatar, Icon } from './common'
import { locale, tr } from '@shared/i18n'

/** Top strip: where every model is and what it is doing right now. */
export function TeamStrip() {
  const members = useStore((s) => s.members)
  const agents = useStore((s) => s.agents)
  const chats = useStore((s) => s.chats)
  const inspectorAgent = useStore((s) => s.inspectorAgent)
  const inspectorOpen = useStore((s) => s.inspectorOpen)
  const inspect = useStore((s) => s.inspect)
  const openTab = useStore((s) => s.openTab)
  const set = useStore((s) => s.set)

  return (
    <div className="teamstrip">
      {members.length === 0 && (
        <div className="empty">
          <Icon name="organization" />
          <span>{tr('No models on the team yet.', 'В команде пока нет моделей.')}</span>
          <button className="btn small" onClick={() => set('modal', { kind: 'addmember' })}>
            <Icon name="add" className="small" /> {tr('Add', 'Добавить')}
          </button>
        </div>
      )}
      {members.map((m) => {
        const a = agents[m.agentId]
        if (!a) return null
        const t = a.tokens
        const pct = t.contextWindow ? Math.min(100, (t.context / t.contextWindow) * 100) : 0
        const total = t.input + t.cacheRead + t.cacheWrite + t.output
        const loc = locationLabel(a, chats)
        return (
          <div
            key={m.agentId}
            className={`chip${inspectorOpen && inspectorAgent === m.agentId ? ' selected' : ''}`}
            style={{ ['--chip-color' as string]: inkColor(m.color) }}
            onClick={() => inspect(m.agentId)}
            onDoubleClick={() => {
              if (a.location !== 'working') openTab({ kind: 'chat', id: a.location })
            }}
            title={`${m.name} — ${loc}${a.statusNote ? ': ' + a.statusNote : ''}\n${tr('Double-click to open the chat the model is in', 'Двойной клик — перейти в чат, где модель сейчас')}`}
          >
            <Avatar member={m} state={a} size={30} />
            <div className="info">
              <div className="name">
                {m.name}
                {m.dnd && <Icon name="bell-slash" title={tr('Do not disturb', 'Не беспокоить')} />}
                {m.paused && <Icon name="debug-pause" title={tr('Paused', 'На паузе')} />}
              </div>
              <div className="where">
                <Icon name={a.location === 'working' ? 'tools' : 'comment-discussion'} className="small" style={{ fontSize: 12 }} />
                <span className="loc">{loc}</span>
                <span className={`act-${a.activity}`}>· {a.activity === 'tool' && a.activityDetail ? a.activityDetail.split(' ')[0] : ACTIVITY_LABEL[a.activity]}</span>
              </div>
            </div>
            <div>
              <div className="tokens" title={`${tr('Total tokens', 'Всего токенов')}: ${total.toLocaleString(locale())}\n${tr('Context', 'Контекст')}: ${t.context.toLocaleString(locale())} / ${t.contextWindow.toLocaleString(locale())}`}>
                {fmtTokens(total)}
              </div>
              <div className="ctxbar" title={tr(`Context ${Math.round(pct)}%`, `Контекст ${Math.round(pct)}%`)}>
                <div style={{ width: `${pct}%`, background: pct > 70 ? 'var(--warn)' : inkColor(m.color) }} />
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function StatusBar() {
  const meta = useStore((s) => s.meta)
  const members = useStore((s) => s.members)
  const agents = useStore((s) => s.agents)
  const approvals = useStore((s) => s.approvals)
  const commands = useStore((s) => s.commands)
  const panelOpen = useStore((s) => s.panelOpen)
  const set = useStore((s) => s.set)

  const busy = members.filter((m) => isBusy(agents[m.agentId])).length
  const running = commands.filter((c) => c.status === 'running').length
  let input = 0
  let output = 0
  for (const m of members) {
    const t = agents[m.agentId]?.tokens
    if (t) {
      input += t.input + t.cacheRead + t.cacheWrite
      output += t.output
    }
  }
  const togglePanel = (tab?: 'events' | 'terminal'): void => {
    if (tab) set('panelTab', tab)
    const open = tab ? true : !panelOpen
    set('panelOpen', open)
    saveUi('panelOpen', open)
  }

  return (
    <div className={`statusbar${busy ? ' busy' : ''}`}>
      {meta && (
        <div className="sb-item click" title={meta.workspace} onClick={() => void api.openExternal('.')}>
          <Icon name="folder" /> {meta.name}
        </div>
      )}
      {meta && (
        <div className="sb-item click" onClick={() => togglePanel()} title={tr(`Events and terminal panel (${MOD}+J)`, `Панель событий и терминала (${MOD}+J)`)}>
          <Icon name={busy ? 'sync' : 'check'} className={busy ? 'spin' : ''} />
          {busy ? tr(`working: ${busy} of ${members.length}`, `работают: ${busy} из ${members.length}`) : members.length ? tr('team is idle', 'команда ждёт') : tr('no models', 'нет моделей')}
        </div>
      )}
      {approvals.length > 0 && (
        <div className="sb-item warn-item" title={tr('Waiting for your approval', 'Ожидают подтверждения')}>
          <Icon name="shield" /> {approvals.length} {tr('to approve', 'на подтверждение')}
        </div>
      )}
      {running > 0 && (
        <div className="sb-item click" onClick={() => togglePanel('terminal')}>
          <Icon name="terminal" /> {plural(running, ['process', 'processes'], ['процесс', 'процесса', 'процессов'])}
        </div>
      )}
      <span className="grow" />
      {meta && (
        <div className="sb-item" title={tr('Tokens for the whole team: input (incl. cache) / output', 'Токены всей команды: вход (вкл. кэш) / выход')}>
          <Icon name="dashboard" /> ↑{fmtTokens(input)} ↓{fmtTokens(output)}
        </div>
      )}
    </div>
  )
}

export function BottomPanel() {
  const tab = useStore((s) => s.panelTab)
  const events = useStore((s) => s.events)
  const commands = useStore((s) => s.commands)
  const members = useStore((s) => s.members)
  const set = useStore((s) => s.set)
  const [selected, setSelected] = useState<string | null>(null)
  const evRef = useRef<HTMLDivElement>(null)
  const outRef = useRef<HTMLPreElement>(null)

  const run = commands.find((c) => c.id === selected) ?? commands[commands.length - 1]

  useEffect(() => {
    if (evRef.current) evRef.current.scrollTop = evRef.current.scrollHeight
  }, [events.length, tab])
  useEffect(() => {
    if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight
  }, [run?.output, tab])

  return (
    <>
      <div className="panel-tabs">
        <button className={`panel-tab${tab === 'events' ? ' active' : ''}`} onClick={() => set('panelTab', 'events')}>
          {tr('Events', 'События')}
        </button>
        <button className={`panel-tab${tab === 'terminal' ? ' active' : ''}`} onClick={() => set('panelTab', 'terminal')}>
          {tr('Model terminal ', 'Терминал моделей ')}{commands.some((c) => c.status === 'running') && <Icon name="loading" className="small spin" />}
        </button>
        <span className="grow" />
        <button className="icon-btn" title={tr(`Hide panel (${MOD}+J)`, `Скрыть панель (${MOD}+J)`)}
          aria-label={tr('Hide panel', 'Скрыть панель')}
          onClick={() => {
            set('panelOpen', false)
            saveUi('panelOpen', false)
          }}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="panel-body" ref={tab === 'events' ? evRef : undefined}>
        {tab === 'events' && (
          <div className="selectable">
            {events.length === 0 && <div className="empty-state">{tr('File conflicts, API errors and context compactions will appear here.', 'Здесь появятся конфликты файлов, ошибки API, сжатия контекста.')}</div>}
            {events.map((e) => (
              <div key={e.id} className={`ev-row ${e.level}`}>
                <span className="ts">{fmtTime(e.ts)}</span>
                <span className="txt">{e.text}</span>
              </div>
            ))}
          </div>
        )}
        {tab === 'terminal' && (
          <div className="term">
            <div className="runs">
              {commands.length === 0 && <div className="empty-state">{tr('Commands the models run will appear here.', 'Команды, которые запускают модели, будут здесь.')}</div>}
              {[...commands].reverse().map((c) => {
                const m = members.find((x) => x.agentId === c.agentId)
                return (
                  <div key={c.id} className={`run${run?.id === c.id ? ' sel' : ''}`} onClick={() => setSelected(c.id)}>
                    <div className="cmd" title={c.command}>
                      {c.command}
                    </div>
                    <div className="sub">
                      <span style={{ color: m ? inkColor(m.color) : undefined }}>{m?.name ?? '?'}</span>
                      <span>{fmtTime(c.startedAt)}</span>
                      <span className={c.status === 'running' ? 'st-running' : c.status === 'done' && c.exitCode === 0 ? 'st-ok' : 'st-error'}>
                        {c.status === 'running' ? tr('running', 'выполняется') : c.status === 'done' ? tr(`exit ${c.exitCode}`, `код ${c.exitCode}`) : c.status}
                      </span>
                      {c.background && <span>{tr('background', 'фон')}</span>}
                    </div>
                  </div>
                )
              })}
            </div>
            <pre className="out selectable" ref={outRef}>
              {run ? (
                <>
                  <span style={{ color: '#4fc1ff' }}>
                    {run.cwd}&gt; {run.command}
                  </span>
                  {'\n'}
                  {run.output}
                  {run.status === 'running' && (
                    <>
                      {'\n'}
                      <button className="btn danger small" onClick={() => void api.killCommand(run.id)}>
                        {tr('Stop', 'Остановить')}
                      </button>
                    </>
                  )}
                </>
              ) : null}
            </pre>
          </div>
        )}
      </div>
    </>
  )
}

/** Why a tool call needs approval (the core speaks English to the models). */
const REASON: Record<string, string> = {
  get 'read-only mode'() { return tr('Read-only mode', 'режим Read-only') },
  get 'writing outside the workspace'() { return tr('writes outside the project', 'запись вне проекта') },
  get 'reading outside the workspace'() { return tr('reads outside the project', 'чтение вне проекта') },
  get 'command needs approval'() { return tr('needs your approval', 'нужно разрешение') },
  get 'potentially destructive command'() { return tr('potentially destructive', 'опасная команда') }
}

export function Overlays() {
  const approvals = useStore((s) => s.approvals)
  const toasts = useStore((s) => s.toasts)
  const members = useStore((s) => s.members)
  const dismiss = useStore((s) => s.dismissToast)
  // Without the inspector the corner belongs to the composer; keep its send button reachable.
  const overChat = useStore((s) => s.meta !== null && !s.inspectorOpen)
  const [reasons, setReasons] = useState<Record<string, string>>({})

  return (
    <div className={`overlay-stack${overChat ? ' raised' : ''}`} aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.level}`} onClick={() => dismiss(t.id)}>
          <Icon name={t.level === 'error' ? 'error' : t.level === 'warn' ? 'warning' : 'info'} />
          <div className="grow selectable">{t.text}</div>
        </div>
      ))}
      {approvals.map((a) => {
        const m = members.find((x) => x.agentId === a.agentId)
        return (
          <div key={a.id} className="approval">
            <div className="who">
              <Avatar member={m} size={20} />
              <b style={{ color: m ? inkColor(m.color) : undefined }}>{m?.name}</b>
              <span>{tr('wants to run', 'хочет выполнить')}</span>
              <span className="mono">{a.tool}</span>
              <span className="grow" />
              <span className="faint">{REASON[a.detail] ?? a.detail}</span>
            </div>
            <div className="what">{a.title}</div>
            <div className="acts">
              <button className="btn small" onClick={() => void api.resolveApproval(a.id, 'allow')}>
                {tr('Allow', 'Разрешить')}
              </button>
              {a.sessionScope && (
                <button className="btn secondary small" title={tr(`Don't ask again until restart: ${a.sessionScope}`, `Не спрашивать до перезапуска: ${a.sessionScope}`)} onClick={() => void api.resolveApproval(a.id, 'allow-session')}>
                  {tr('Always this session', 'Всегда в этой сессии')}
                </button>
              )}
              <input
                placeholder={tr('reason for denying (optional)', 'причина отказа (необяз.)')}
                value={reasons[a.id] ?? ''}
                onChange={(e) => setReasons({ ...reasons, [a.id]: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && void api.resolveApproval(a.id, 'deny', reasons[a.id])}
              />
              <button className="btn danger small" onClick={() => void api.resolveApproval(a.id, 'deny', reasons[a.id])}>
                {tr('Deny', 'Отклонить')}
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
