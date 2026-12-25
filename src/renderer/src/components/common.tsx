import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentState, MemberConfig } from '@shared/types'
import { tr } from '@shared/i18n'
import { useStore } from '../store'
import { avatarTextColor, changeLanguage, initials, inkColor, isBusy, isDarkColor } from '../util'

export function Icon({ name, className, title, style }: { name: string; className?: string; title?: string; style?: React.CSSProperties }) {
  return <i className={`codicon codicon-${name}${className ? ' ' + className : ''}`} title={title} style={style} />
}

/** EN/RU switch in the title bar, so it is in reach on every screen. */
export function LanguageSwitch() {
  const current = useStore((s) => s.settings?.language ?? 'en')
  const pick = (language: 'en' | 'ru'): void => {
    changeLanguage(language).catch((e) => useStore.getState().toast('error', (e as Error).message))
  }
  return (
    <div className="seg lang-switch no-drag" role="group" aria-label={tr('Interface language', 'Язык интерфейса')}>
      <button type="button" lang="en" className={current === 'en' ? 'on' : ''} aria-pressed={current === 'en'} title="English" onClick={() => pick('en')}>
        EN
      </button>
      <button type="button" lang="ru" className={current === 'ru' ? 'on' : ''} aria-pressed={current === 'ru'} title="Русский" onClick={() => pick('ru')}>
        RU
      </button>
    </div>
  )
}

export function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <rect width="48" height="48" rx="12" fill="#23262d" />
      <circle cx="24" cy="15.5" r="6.5" fill="#d97757" />
      <circle cx="15" cy="31" r="6.5" fill="#9d7cd8" />
      <circle cx="33" cy="31" r="6.5" fill="#4fa3e0" />
    </svg>
  )
}

export function Avatar({ member, state, size = 28, user }: { member?: MemberConfig; state?: AgentState; size?: number; user?: string }) {
  if (user !== undefined) {
    return (
      <div className="avatar user" style={{ width: size, height: size, fontSize: size * 0.4 }}>
        {initials(user || tr('You', 'Вы'))}
      </div>
    )
  }
  if (!member) {
    return (
      <div className="avatar" style={{ width: size, height: size, background: '#444', color: '#aaa', fontSize: size * 0.4 }}>
        ?
      </div>
    )
  }
  const busy = isBusy(state)
  const ring = state?.activity === 'waiting_approval' ? 'warn' : state?.activity === 'error' ? 'err' : busy ? 'busy' : ''
  const dark = isDarkColor(member.color)
  return (
    <div
      className="avatar"
      style={{
        width: size,
        height: size,
        background: member.color,
        color: avatarTextColor(member.color),
        fontSize: size * 0.38,
        boxShadow: dark ? 'inset 0 0 0 1px rgba(255,255,255,0.28)' : undefined,
        ['--ring-color' as string]: inkColor(member.color)
      }}
      title={member.name}
    >
      {initials(member.name)}
      {ring && <span className={`ring ${ring}`} />}
      {member.dnd && size >= 24 && <span className="dot" style={{ background: '#c74e39' }} title={tr('Do not disturb', 'Не беспокоить')} />}
    </div>
  )
}

/** Small color dot for model lists; dark colors get an outline so they don't vanish on the dark theme. */
export function ColorDot({ color, size = 10 }: { color: string; size?: number }) {
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: color,
        flexShrink: 0,
        boxShadow: isDarkColor(color) ? 'inset 0 0 0 1px rgba(255,255,255,0.35)' : undefined
      }}
    />
  )
}

/** Separator between connection groups in model lists, e.g. "anthropic.com · 2". */
export function ProviderHeader({ label, count }: { label: string; count: number }) {
  return (
    <div className="provider-sep" title={label}>
      <Icon name="globe" className="small" />
      <span className="name">{label}</span>
      <span className="n">{count}</span>
    </div>
  )
}

/**
 * Number input that lets you type freely: clamping on every keystroke would turn "2" into the
 * minimum before you could finish "200000". The limits are applied when the field loses focus.
 */
export function NumberField({ value, onCommit, min, max, id }: { value: number; onCommit(n: number): void; min: number; max?: number; id?: string }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = (): void => {
    const n = Math.round(Number(text))
    const next = text.trim() === '' || !Number.isFinite(n) ? value : Math.min(max ?? Infinity, Math.max(min, n))
    setText(String(next))
    if (next !== value) onCommit(next)
  }
  return <input id={id} type="number" min={min} max={max} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
}

/** Open dialogs, topmost last: Esc closes only the top one. */
const openModals: symbol[] = []

export function Modal({ title, onClose, children, footer, width }: { title: ReactNode; onClose(): void; children: ReactNode; footer?: ReactNode; width?: number }) {
  const close = useRef(onClose)
  close.current = onClose
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const id = Symbol('modal')
    const before = document.activeElement as HTMLElement | null
    openModals.push(id)
    if (!box.current?.contains(before)) box.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && openModals[openModals.length - 1] === id) {
        e.stopImmediatePropagation()
        close.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      openModals.splice(openModals.indexOf(id), 1)
      if (before?.isConnected) before.focus()
    }
  }, [])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" ref={box} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} tabIndex={-1} style={width ? { width } : undefined}>
        <div className="modal-head">
          <div className="grow">{title}</div>
          <button className="icon-btn" onClick={onClose} title={tr('Close (Esc)', 'Закрыть (Esc)')} aria-label={tr('Close', 'Закрыть')}>
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

/** Drag handle that resizes a neighbouring panel. */
export function Resizer({ onResize, direction = 'x', onDone }: { onResize(delta: number): void; direction?: 'x' | 'y'; onDone?(): void }) {
  return (
    <div
      className={direction === 'x' ? 'resizer' : 'resizer-h'}
      onMouseDown={(e) => {
        e.preventDefault()
        const el = e.currentTarget
        el.classList.add('dragging')
        let last = direction === 'x' ? e.clientX : e.clientY
        const move = (ev: MouseEvent): void => {
          const cur = direction === 'x' ? ev.clientX : ev.clientY
          onResize(cur - last)
          last = cur
        }
        const up = (): void => {
          el.classList.remove('dragging')
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
          onDone?.()
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      }}
    />
  )
}
