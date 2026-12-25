import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentState, Chat, ChatMessage, MemberConfig } from '@shared/types'
import { USER_ID } from '@shared/types'
import { tr } from '@shared/i18n'
import { useStore } from '../store'
import { ACTIVITY_LABEL, api, fmtDay, fmtTime, inkColor, isBusy, locationLabel } from '../util'
import { Avatar, Icon } from './common'
import { Composer } from './Composer'
import { Markdown } from './Markdown'

interface Group {
  key: string
  author: string
  ts: number
  messages: ChatMessage[]
}

type Row = { type: 'day'; key: string; ts: number } | { type: 'event'; key: string; msg: ChatMessage } | { type: 'group'; key: string; group: Group }

const GROUP_WINDOW_MS = 5 * 60 * 1000

function buildRows(messages: ChatMessage[]): Row[] {
  const rows: Row[] = []
  let lastDay = ''
  let group: Group | null = null
  for (const m of messages) {
    const day = new Date(m.ts).toDateString()
    if (day !== lastDay) {
      rows.push({ type: 'day', key: 'day-' + m.id, ts: m.ts })
      lastDay = day
      group = null
    }
    if (m.kind === 'event') {
      rows.push({ type: 'event', key: m.id, msg: m })
      group = null
      continue
    }
    const prev = group?.messages[group.messages.length - 1]
    if (group && group.author === m.author && prev && m.ts - prev.ts < GROUP_WINDOW_MS) {
      group.messages.push(m)
    } else {
      group = { key: m.id, author: m.author, ts: m.ts, messages: [m] }
      rows.push({ type: 'group', key: m.id, group })
    }
  }
  return rows
}

/**
 * One author's run of messages. Memoized on what it actually shows, so the chat doesn't re-render
 * every message whenever some model's status changes (that happens many times a second).
 */
const MessageGroup = memo(
  function MessageGroup({ group, member, state, members, userName }: { group: Group; member?: MemberConfig; state?: AgentState; members: MemberConfig[]; userName: string }) {
    const inspect = useStore((s) => s.inspect)
    const isUser = group.author === USER_ID
    const mentionsUser = !isUser && group.messages.some((x) => x.mentions.includes(USER_ID))
    return (
      <div className={`msg-group${isUser ? ' from-user' : ''}${mentionsUser ? ' mentions-user' : ''}`}>
        <div className="avatar-col" onClick={() => member && inspect(member.agentId)} style={{ cursor: member ? 'pointer' : 'default' }}>
          {isUser ? <Avatar user={userName} size={32} /> : <Avatar member={member} state={state} size={32} />}
        </div>
        <div className="body">
          <div className="meta">
            <span className="author" style={{ color: isUser ? '#6fb3ff' : member ? inkColor(member.color) : '#999' }}>
              {isUser ? userName : (member?.name ?? tr('Former member', 'Бывший участник'))}
            </span>
            {isUser && <span className="tag">{tr('you', 'вы')}</span>}
            <span className="time">{fmtTime(group.ts)}</span>
          </div>
          {group.messages.map((msg) => (
            <div className="msg" key={msg.id} title={fmtTime(msg.ts)}>
              <Markdown text={msg.text} members={members} />
            </div>
          ))}
        </div>
      </div>
    )
  },
  (a, b) =>
    a.group.key === b.group.key &&
    a.group.messages.length === b.group.messages.length &&
    a.group.messages[a.group.messages.length - 1] === b.group.messages[b.group.messages.length - 1] &&
    a.member === b.member &&
    a.members === b.members &&
    a.userName === b.userName &&
    // Only the avatar ring depends on the state: busy / waiting / error / idle.
    avatarState(a.state) === avatarState(b.state)
)

function avatarState(s?: AgentState): string {
  if (!s) return ''
  return s.activity === 'waiting_approval' || s.activity === 'error' ? s.activity : isBusy(s) ? 'busy' : 'idle'
}

function ChatHeader({ chat }: { chat: Chat }) {
  const members = useStore((s) => s.members)
  const agents = useStore((s) => s.agents)
  const chats = useStore((s) => s.chats)
  const set = useStore((s) => s.set)
  const inspect = useStore((s) => s.inspect)

  if (chat.kind === 'dm') {
    const m = members.find((x) => x.agentId === chat.dmAgentId)
    const a = m ? agents[m.agentId] : undefined
    return (
      <div className="chat-header">
        <Avatar member={m} state={a} size={30} />
        <div className="grow">
          <div className="title">{chat.name}</div>
          <div className="sub">
            {tr('Private chat · now: ', 'Личный чат · сейчас: ')}{locationLabel(a, chats)} · <span className={`act-${a?.activity}`}>{a ? ACTIVITY_LABEL[a.activity] : ''}</span>
          </div>
        </div>
        {m && (
          <button className="btn secondary small" onClick={() => inspect(m.agentId)}>
            <Icon name="pulse" className="small" /> {tr('Activity', 'Активность')}
          </button>
        )}
      </div>
    )
  }
  const list = chat.kind === 'general' ? members : members.filter((m) => chat.members.includes(m.agentId))
  const creator = chat.createdBy === USER_ID ? tr('you', 'вы') : members.find((m) => m.agentId === chat.createdBy)?.name
  return (
    <div className="chat-header">
      <div className="grow">
        <div className="title">
          <Icon name={chat.kind === 'general' ? 'comment-discussion' : 'organization'} className="small" />#{chat.name}
        </div>
        <div className="sub">
          {chat.kind === 'general'
            ? tr('Chat for the whole team', 'Общий чат всей команды')
            : [chat.topic, creator && tr(`created by ${creator}`, `создатель: ${creator}`), list.map((m) => m.name).join(', ') || tr('no members', 'нет участников')].filter(Boolean).join(' · ')}
        </div>
      </div>
      <div className="member-stack">
        {list.slice(0, 8).map((m) => (
          <div key={m.agentId} onClick={() => inspect(m.agentId)} style={{ cursor: 'pointer' }}>
            <Avatar member={m} state={agents[m.agentId]} size={26} />
          </div>
        ))}
      </div>
      {chat.kind === 'general' && (
        <button className="btn secondary small" onClick={() => set('modal', { kind: 'addmember' })}>
          <Icon name="add" className="small" /> {tr('Model', 'Модель')}
        </button>
      )}
    </div>
  )
}

function TypingLine({ chat }: { chat: Chat }) {
  const members = useStore((s) => s.members)
  const agents = useStore((s) => s.agents)
  const active = members.filter((m) => {
    const a = agents[m.agentId]
    if (!a) return false
    if (a.activity === 'waiting_approval' && a.focusChat === chat.id) return true
    return a.focusChat === chat.id && (isBusy(a) || a.activity === 'writing')
  })
  return (
    <div className="typing">
      {active.map((m) => {
        const a = agents[m.agentId]
        return (
          <span className="who" key={m.agentId}>
            <span style={{ color: inkColor(m.color), fontWeight: 600 }}>{m.name}</span>
            <span className={`act-${a.activity}`}>{a.activity === 'tool' ? tr('working', 'работает') : ACTIVITY_LABEL[a.activity].replace('…', '')}</span>
            <span className="dots">
              <i />
              <i />
              <i />
            </span>
          </span>
        )
      })}
    </div>
  )
}

export function ChatView({ chatId }: { chatId: string }) {
  const chat = useStore((s) => s.chats.find((c) => c.id === chatId))
  const messages = useStore((s) => s.messages[chatId])
  const hasMore = useStore((s) => s.hasMore[chatId])
  const members = useStore((s) => s.members)
  const agents = useStore((s) => s.agents)
  const userName = useStore((s) => s.settings?.userName ?? tr('You', 'Вы'))
  const set = useStore((s) => s.set)
  const scroller = useRef<HTMLDivElement>(null)
  const [atBottom, setAtBottom] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const rows = useMemo(() => buildRows(messages ?? []), [messages])
  const prevHeight = useRef<number | null>(null)

  // Stick to the bottom while the user is there; keep position when older messages are prepended.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (prevHeight.current !== null) {
      el.scrollTop = el.scrollHeight - prevHeight.current
      prevHeight.current = null
    } else if (atBottom) el.scrollTop = el.scrollHeight
  }, [rows.length, messages?.length]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
    setAtBottom(true)
  }, [chatId])

  useEffect(() => {
    if (atBottom && document.hasFocus()) void api.markRead(chatId)
  }, [chatId, messages?.length, atBottom])

  useEffect(() => {
    const onFocus = (): void => {
      if (atBottom) void api.markRead(chatId)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [chatId, atBottom])

  if (!chat) return <div className="chat-empty">{tr('Chat not found', 'Чат не найден')}</div>

  const loadOlder = async (): Promise<void> => {
    const first = messages?.[0]
    if (!first || loadingOlder) return
    setLoadingOlder(true)
    try {
      const res = await api.loadOlderMessages(chatId, first.seq)
      const s = useStore.getState()
      prevHeight.current = scroller.current?.scrollHeight ?? null
      s.set('messages', { ...s.messages, [chatId]: [...res.messages, ...(s.messages[chatId] ?? [])] })
      s.set('hasMore', { ...s.hasMore, [chatId]: res.hasMore })
    } finally {
      setLoadingOlder(false)
    }
  }

  const empty = (messages?.length ?? 0) === 0

  return (
    <div className="chat">
      <ChatHeader chat={chat} />
      <div
        className="messages"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40
          if (bottom !== atBottom) setAtBottom(bottom)
          if (el.scrollTop < 60 && hasMore && !loadingOlder) void loadOlder()
        }}
      >
        {hasMore && (
          <div className="load-older">
            <button className="btn secondary small" onClick={() => void loadOlder()} disabled={loadingOlder}>
              {loadingOlder ? tr('Loading…', 'Загрузка…') : tr('Load earlier messages', 'Загрузить ранние сообщения')}
            </button>
          </div>
        )}
        {empty && chat.kind === 'general' && (
          <div className="chat-empty">
            <div className="big">
              <Icon name="organization" />
            </div>
            <h3>{members.length ? tr('Give the team a task', 'Дайте команде задачу') : tr('Build your team', 'Соберите команду')}</h3>
            <p>
              {members.length
                ? tr('Write what needs to be done. The models will agree on who does what, create the chats they need and get to work.', 'Напишите, что нужно сделать. Модели сами договорятся, кто за что отвечает, создадут нужные чаты и начнут работу.')
                : tr('Add a few models to the project and they will work together like a real team.', 'Добавьте в проект несколько моделей — они будут работать вместе, как настоящая команда.')}
            </p>
            {!members.length && (
              <button className="btn" onClick={() => set('modal', { kind: 'addmember' })}>
                <Icon name="add" /> {tr('Add a model', 'Добавить модель')}
              </button>
            )}
          </div>
        )}
        {empty && chat.kind !== 'general' && <div className="chat-empty">{tr('Nothing here yet', 'Здесь пока пусто')}</div>}
        {rows.map((row) => {
          if (row.type === 'day')
            return (
              <div className="day-sep" key={row.key}>
                {fmtDay(row.ts)}
              </div>
            )
          if (row.type === 'event')
            return (
              <div className="event-line selectable" key={row.key}>
                {row.msg.text} · {fmtTime(row.msg.ts)}
              </div>
            )
          const m = members.find((x) => x.agentId === row.group.author)
          return <MessageGroup key={row.key} group={row.group} member={m} state={m ? agents[m.agentId] : undefined} members={members} userName={userName} />
        })}
      </div>
      {!atBottom && (
        <div className="jump-anchor">
        <button
          className="btn secondary small jump-bottom"
          onClick={() => {
            const el = scroller.current
            if (el) el.scrollTop = el.scrollHeight
          }}
        >
          <Icon name="arrow-down" className="small" /> {tr('Jump to latest', 'К новым')}
        </button>
        </div>
      )}
      <TypingLine chat={chat} />
      <Composer chat={chat} />
    </div>
  )
}
