import type { CommandResult, PermissionMode } from '@shared/types'
import type { ProjectRuntime } from './project'

export const COMMAND_HELP: Array<{ cmd: string; args: string; desc: string }> = [
  { cmd: '/help', args: '', desc: 'список команд' },
  { cmd: '/compact', args: '[@модель|all] [инструкции]', desc: 'сжать контекст модели (с сохранением важного)' },
  { cmd: '/clear', args: '@модель', desc: 'полностью очистить контекст модели' },
  { cmd: '/pause', args: '[@модель|all]', desc: 'поставить на паузу (текущий шаг прерывается)' },
  { cmd: '/resume', args: '[@модель|all]', desc: 'снять с паузы' },
  { cmd: '/stop', args: '[@модель|all]', desc: 'прервать текущий шаг, не ставя на паузу' },
  { cmd: '/dnd', args: '@модель on|off', desc: 'режим «Не беспокоить»' },
  { cmd: '/mode', args: '@модель read-only|auto|full', desc: 'права доступа' },
  { cmd: '/invite', args: '@модель ...', desc: 'добавить в текущий групповой чат' },
  { cmd: '/newchat', args: 'название @модель ...', desc: 'создать групповой чат' },
  { cmd: '/tokens', args: '', desc: 'расход токенов по моделям' },
  { cmd: '/status', args: '', desc: 'где сейчас каждая модель' }
]

function fmt(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

/** Parses "/cmd args" typed by the user in the composer. */
export function runUserCommand(project: ProjectRuntime, chatId: string, line: string): CommandResult {
  const [rawCmd, ...rest] = line.trim().split(/\s+/)
  const cmd = rawCmd.toLowerCase()
  const chat = project.chat(chatId)

  // Target resolution: explicit @handles, "all", or - in a model's private chat - that model.
  const mentions = rest.filter((w) => w.startsWith('@'))
  const words = rest.filter((w) => !w.startsWith('@'))
  const wantsAll = words[0]?.toLowerCase() === 'all'
  const { ids, unknown } = project.resolveMembers(mentions)
  if (unknown.length) return { ok: false, text: `Неизвестные модели: ${unknown.join(', ')}` }
  const targets = (): string[] => {
    if (ids.length) return ids
    if (!wantsAll && chat?.kind === 'dm' && chat.dmAgentId) return [chat.dmAgentId]
    if (!wantsAll && chat?.kind === 'group') return [...chat.members]
    return project.members.map((m) => m.agentId)
  }
  const names = (list: string[]): string => list.map((id) => project.memberName(id)).join(', ') || '—'

  switch (cmd) {
    case '/help':
    case '/?':
      return { ok: true, text: COMMAND_HELP.map((c) => `${c.cmd} ${c.args} — ${c.desc}`).join('\n') }

    case '/compact': {
      const list = targets()
      const instructions = words.filter((w, i) => !(i === 0 && w.toLowerCase() === 'all')).join(' ') || undefined
      for (const id of list) project.agent(id)?.requestCompact(instructions)
      return { ok: true, text: `Сжатие контекста: ${names(list)}` }
    }

    case '/clear': {
      if (!ids.length && !(chat?.kind === 'dm')) return { ok: false, text: 'Укажите модель: /clear @Модель' }
      const list = targets()
      for (const id of list) project.clearAgent(id)
      return { ok: true, text: `Контекст очищен: ${names(list)}` }
    }

    case '/pause':
    case '/resume': {
      const list = targets()
      for (const id of list) project.setPaused(id, cmd === '/pause')
      return { ok: true, text: `${cmd === '/pause' ? 'На паузе' : 'Сняты с паузы'}: ${names(list)}` }
    }

    case '/stop': {
      const list = targets()
      for (const id of list) project.agent(id)?.stop()
      return { ok: true, text: `Остановлено: ${names(list)}` }
    }

    case '/dnd': {
      const onOff = words[0]?.toLowerCase()
      if (!ids.length && chat?.kind !== 'dm') return { ok: false, text: 'Использование: /dnd @Модель on|off' }
      const list = targets()
      for (const id of list) {
        const on = onOff === 'on' ? true : onOff === 'off' ? false : !project.member(id)?.dnd
        project.setDnd(id, on, 'user')
      }
      return { ok: true, text: `«Не беспокоить» обновлено: ${names(list)}` }
    }

    case '/mode': {
      const mode = words[0]?.toLowerCase() as PermissionMode | undefined
      if (!mode || !['read-only', 'auto', 'full'].includes(mode)) return { ok: false, text: 'Использование: /mode @Модель read-only|auto|full' }
      const list = targets()
      for (const id of list) project.setPermission(id, mode)
      return { ok: true, text: `Режим ${mode}: ${names(list)}` }
    }

    case '/invite': {
      if (chat?.kind !== 'group') return { ok: false, text: 'Приглашать можно только в групповой чат' }
      if (!ids.length) return { ok: false, text: 'Использование: /invite @Модель' }
      const added = project.addToChat(chat.id, ids, 'user')
      return { ok: true, text: added.length ? `Добавлены: ${names(added)}` : 'Все уже в чате' }
    }

    case '/newchat': {
      const name = words.join(' ').trim()
      if (!name) return { ok: false, text: 'Использование: /newchat название @Модель ...' }
      const id = project.userCreateChat(name, ids)
      return { ok: true, text: `Создан чат #${project.chat(id)?.name}` }
    }

    case '/tokens': {
      const lines = project.members.map((m) => {
        const t = project.agent(m.agentId)?.state.tokens
        if (!t) return ''
        const pct = t.contextWindow ? Math.round((t.context / t.contextWindow) * 100) : 0
        return `${m.name}: вход ${fmt(t.input + t.cacheRead + t.cacheWrite)} (кэш ${fmt(t.cacheRead)}), выход ${fmt(t.output)}, контекст ${fmt(t.context)}/${fmt(t.contextWindow)} (${pct}%), запросов ${t.requests}, сжатий ${t.compactions}`
      })
      return { ok: true, text: lines.filter(Boolean).join('\n') || 'Нет моделей' }
    }

    case '/status':
      return { ok: true, text: project.teamStatusText('') || 'Нет моделей' }

    default:
      return { ok: false, text: `Неизвестная команда ${rawCmd}. /help — список команд. Чтобы отправить текст, начинающийся с «/», начните его с «//».` }
  }
}
