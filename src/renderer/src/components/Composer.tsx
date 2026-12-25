import { useEffect, useMemo, useRef, useState } from 'react'
import type { Chat } from '@shared/types'
import { useStore } from '../store'
import { api } from '../util'
import { Avatar, Icon } from './common'

const COMMANDS: Array<{ cmd: string; args: string; desc: string }> = [
  { cmd: '/compact', args: '[@модель|all] [инструкции]', desc: 'сжать контекст с сохранением важного' },
  { cmd: '/clear', args: '@модель', desc: 'очистить контекст модели' },
  { cmd: '/pause', args: '[@модель|all]', desc: 'пауза' },
  { cmd: '/resume', args: '[@модель|all]', desc: 'снять с паузы' },
  { cmd: '/stop', args: '[@модель|all]', desc: 'прервать текущий шаг' },
  { cmd: '/dnd', args: '@модель on|off', desc: '«Не беспокоить»' },
  { cmd: '/mode', args: '@модель read-only|auto|full', desc: 'права доступа' },
  { cmd: '/invite', args: '@модель', desc: 'добавить в этот групповой чат' },
  { cmd: '/newchat', args: 'название @модель…', desc: 'создать групповой чат' },
  { cmd: '/tokens', args: '', desc: 'расход токенов' },
  { cmd: '/status', args: '', desc: 'где сейчас каждая модель' },
  { cmd: '/help', args: '', desc: 'все команды' }
]

interface Suggestion {
  key: string
  label: string
  desc: string
  insert: string
  /** Index in the draft where the replaced token starts. */
  from: number
  memberId?: string
}

export function Composer({ chat }: { chat: Chat }) {
  const members = useStore((s) => s.members)
  const draft = useStore((s) => s.drafts[chat.id] ?? '')
  const notice = useStore((s) => s.notices[chat.id] ?? null)
  const [caret, setCaret] = useState(0)
  const [sel, setSel] = useState(0)
  const [sending, setSending] = useState(false)
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const ref = useRef<HTMLTextAreaElement>(null)

  const setDraft = (text: string): void => {
    const s = useStore.getState()
    s.set('drafts', { ...s.drafts, [chat.id]: text })
  }
  const setNotice = (n: typeof notice): void => {
    const s = useStore.getState()
    s.set('notices', { ...s.notices, [chat.id]: n })
  }

  useEffect(() => {
    ref.current?.focus()
  }, [chat.id])

  // autosize
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(260, el.scrollHeight) + 'px'
  }, [draft])

  const suggestions = useMemo<Suggestion[]>(() => {
    const before = draft.slice(0, caret)
    const cmdMatch = /^\/(\S*)$/.exec(before)
    if (cmdMatch) {
      const q = cmdMatch[1].toLowerCase()
      return COMMANDS.filter((c) => c.cmd.slice(1).startsWith(q)).map((c) => ({
        key: c.cmd,
        label: `${c.cmd} ${c.args}`,
        desc: c.desc,
        insert: c.cmd + ' ',
        from: 0
      }))
    }
    const at = /(^|\s)@([\p{L}\p{N}._-]*)$/u.exec(before)
    if (at) {
      const q = at[2].toLowerCase()
      const from = before.length - at[2].length - 1
      const list: Suggestion[] = members
        .filter((m) => m.handle.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
        .map((m) => ({ key: m.agentId, label: '@' + m.handle, desc: m.name, insert: '@' + m.handle + ' ', from, memberId: m.agentId }))
      if ('all'.startsWith(q) && before.trimStart().startsWith('/')) list.push({ key: 'all', label: 'all', desc: 'все модели', insert: 'all ', from })
      return list
    }
    return []
  }, [draft, caret, members])

  const popupKey = suggestions.length ? `${draft.slice(0, caret)}` : null
  const showPopup = suggestions.length > 0 && dismissedFor !== popupKey

  useEffect(() => setSel(0), [suggestions.length])

  const applySuggestion = (s: Suggestion): void => {
    const after = draft.slice(caret)
    const next = draft.slice(0, s.from) + s.insert + after.replace(/^\S*\s?/, '')
    setDraft(next)
    const pos = s.from + s.insert.length
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(pos, pos)
      setCaret(pos)
    })
  }

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    // Clear right away - the message shows up as soon as the main process posts it; restore on failure.
    const original = draft
    setDraft('')
    setCaret(0)
    try {
      setNotice(await api.sendMessage(chat.id, text))
    } catch (e) {
      setDraft(original)
      setNotice({ ok: false, text: (e as Error).message })
    } finally {
      setSending(false)
    }
  }

  const placeholder =
    chat.kind === 'general'
      ? 'Написать всей команде…'
      : chat.kind === 'dm'
        ? `Написать ${chat.name} лично…`
        : `Написать в #${chat.name}…`

  return (
    <div className="composer-wrap">
      {notice && (
        <div className={`notice${notice.ok ? '' : ' err'}`}>
          <Icon name={notice.ok ? 'info' : 'warning'} className="small" />
          <div className="text selectable">{notice.text}</div>
          <button className="icon-btn" onClick={() => setNotice(null)}>
            <Icon name="close" className="small" />
          </button>
        </div>
      )}
      {showPopup && (
        <div className="popup">
          {suggestions.map((s, i) => {
            const m = s.memberId ? members.find((x) => x.agentId === s.memberId) : undefined
            return (
              <div
                key={s.key}
                className={`opt${i === sel ? ' sel' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault()
                  applySuggestion(s)
                }}
                onMouseEnter={() => setSel(i)}
              >
                {m && <Avatar member={m} size={18} />}
                <span className="k">{s.label}</span>
                <span className="d">{s.desc}</span>
              </div>
            )
          })}
        </div>
      )}
      <div className="composer">
        <textarea
          ref={ref}
          value={draft}
          rows={1}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(e) => {
            setDraft(e.target.value)
            setCaret(e.target.selectionStart)
          }}
          onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart)}
          onKeyDown={(e) => {
            if (showPopup) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSel((sel + 1) % suggestions.length)
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSel((sel - 1 + suggestions.length) % suggestions.length)
                return
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                e.preventDefault()
                applySuggestion(suggestions[sel])
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                setDismissedFor(popupKey)
                return
              }
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <div className="bar">
          <span className="keys">
            <span className="kbd">Enter</span> отправить · <span className="kbd">Shift+Enter</span> перенос · <span className="kbd">@</span> упомянуть ·{' '}
            <span className="kbd">/</span> команды
          </span>
          <span className="grow" />
          <button className="send-btn" disabled={!draft.trim() || sending} onClick={() => void send()} title="Отправить" aria-label="Отправить">
            <Icon name={sending ? 'loading' : 'send'} className={sending ? 'spin' : ''} />
          </button>
        </div>
      </div>
    </div>
  )
}
