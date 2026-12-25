import type { Activity, AgentState, Chat, Language, MemberConfig, ModelProfile } from '@shared/types'
import { getLanguage, locale, setLanguage, tr } from '@shared/i18n'
import { useStore, type ConfirmRequest } from './store'

export const api = window.crew

export type Platform = 'win' | 'mac' | 'linux'
export const PLATFORM: Platform = /Windows/.test(navigator.userAgent) ? 'win' : /Mac OS/.test(navigator.userAgent) ? 'mac' : 'linux'
export const MOD = PLATFORM === 'mac' ? '⌘' : 'Ctrl'

/** Switches the interface language and remembers it. App remounts on the new setting, so every text updates. */
export async function changeLanguage(language: Language): Promise<void> {
  if (language === getLanguage()) return
  const settings = await api.saveSettings({ language })
  applyLanguage(settings.language)
  useStore.getState().set('settings', settings)
}

export function applyLanguage(language: Language): void {
  setLanguage(language)
  document.documentElement.lang = language
}

/** In-app replacement for window.confirm(), which freezes the UI and steals input focus on Windows. */
export function askConfirm(req: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  return new Promise((done) => {
    useStore.getState().confirm?.resolve(false)
    const resolve = (ok: boolean): void => {
      useStore.getState().set('confirm', null)
      done(ok)
    }
    useStore.getState().set('confirm', { ...req, resolve })
  })
}

/** plural(5, ['process', 'processes'], ['процесс', 'процесса', 'процессов']) -> "5 processes" / "5 процессов". */
export function plural(n: number, en: [one: string, many: string], ru: [one: string, few: string, many: string]): string {
  if (getLanguage() === 'en') return `${n} ${n === 1 ? en[0] : en[1]}`
  const [one, few, many] = ru
  const d = n % 10
  const h = n % 100
  const word = d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many
  return `${n} ${word}`
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

export function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function fmtDay(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  const yesterday = new Date(Date.now() - 86_400_000)
  if (d.toDateString() === today.toDateString()) return tr('Today', 'Сегодня')
  if (d.toDateString() === yesterday.toDateString()) return tr('Yesterday', 'Вчера')
  return d.toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: d.getFullYear() !== today.getFullYear() ? 'numeric' : undefined })
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/)
  if (parts.length === 1) return parts[0].slice(0, 2)
  return (parts[0][0] + (parts[1].match(/[\p{L}\p{N}]/u)?.[0] ?? '')).slice(0, 2)
}

export const ACTIVITY_LABEL: Record<Activity, string> = {
  get idle() { return tr('idle', 'ожидает') },
  get thinking() { return tr('thinking…', 'думает…') },
  get writing() { return tr('writing…', 'пишет…') },
  get tool() { return tr('working', 'работает') },
  get waiting_approval() { return tr('waiting for approval', 'ждёт подтверждения') },
  get compacting() { return tr('compacting context…', 'сжимает контекст…') },
  get retrying() { return tr('retrying', 'повтор запроса') },
  get error() { return tr('error', 'ошибка') },
  get paused() { return tr('paused', 'на паузе') }
}

export const ACTIVITY_ICON: Record<Activity, string> = {
  idle: 'circle-small',
  thinking: 'loading',
  writing: 'edit',
  tool: 'tools',
  waiting_approval: 'shield',
  compacting: 'collapse-all',
  retrying: 'sync',
  error: 'error',
  paused: 'debug-pause'
}

export function isBusy(a: AgentState | undefined): boolean {
  return !!a && ['thinking', 'writing', 'tool', 'compacting', 'retrying'].includes(a.activity)
}

export function locationLabel(a: AgentState | undefined, chats: Chat[]): string {
  if (!a) return ''
  if (a.location === 'working') return 'Working'
  const c = chats.find((x) => x.id === a.location)
  if (!c) return a.location
  return c.kind === 'dm' ? tr('Private chat', 'Личный чат') : `#${c.name}`
}

export function chatTitle(c: Chat | undefined): string {
  if (!c) return ''
  if (c.kind === 'dm') return c.name
  return `#${c.name}`
}

export function memberById(members: MemberConfig[], id: string): MemberConfig | undefined {
  return members.find((m) => m.agentId === id)
}

export function estimateCost(p: ModelProfile | undefined, a: AgentState | undefined): number | null {
  if (!p || !a || (!p.priceInput && !p.priceOutput)) return null
  const t = a.tokens
  const inputPrice = p.priceInput ?? 0
  // Cache reads are billed at a fraction of input; 10% is a reasonable generic estimate.
  const input = (t.input * inputPrice + t.cacheRead * inputPrice * 0.1 + t.cacheWrite * inputPrice * 1.25) / 1_000_000
  const output = (t.output * (p.priceOutput ?? 0)) / 1_000_000
  return input + output
}

export const COLORS = ['#d97757', '#4fa3e0', '#9d7cd8', '#5fb872', '#e0b44f', '#e06c9f', '#4fc1c9', '#c9824f', '#8f9bb3', '#b5cea8', '#111111']

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return 0.5
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Colors too dark to see on the dark theme (e.g. black for Grok). */
export function isDarkColor(color: string): boolean {
  return luminance(color) < 0.06
}

/** A model's color for text, bars and rings: dark colors are swapped for light grey so they stay readable. */
export function inkColor(color: string): string {
  return isDarkColor(color) ? '#d4d4d4' : color
}

/** Initials color on an avatar filled with the model's color. */
export function avatarTextColor(color: string): string {
  return isDarkColor(color) ? '#f0f0f0' : '#111'
}

/** Provider name derived from the base URL: "https://api.anthropic.com" -> "anthropic.com". */
export function providerLabel(baseUrl: string): string {
  try {
    const u = new URL(baseUrl)
    let host = u.hostname.replace(/^www\./, '')
    if (host.startsWith('api.') && host.split('.').length > 2) host = host.slice(4)
    return u.port ? `${host}:${u.port}` : host
  } catch {
    return baseUrl.trim() || tr('no address', 'без адреса')
  }
}

/** Groups connections by provider (alphabetically); order inside a group is kept. */
export function groupByProvider<T extends { baseUrl: string }>(list: T[]): Array<{ label: string; items: T[] }> {
  const groups = new Map<string, T[]>()
  for (const item of list) {
    const label = providerLabel(item.baseUrl)
    groups.set(label, [...(groups.get(label) ?? []), item])
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, items]) => ({ label, items }))
}
