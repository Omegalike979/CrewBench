import type { CommandResult, PermissionMode } from '@shared/types'
import { tr } from '@shared/i18n'
import type { ProjectRuntime } from './project'

export const COMMAND_HELP: Array<{ cmd: string; args: string; desc: string }> = [
  { cmd: '/help', args: '', get desc() { return tr('list of commands', 'список команд') } },
  { cmd: '/compact', get args() { return tr('[@model|all] [instructions]', '[@модель|all] [инструкции]') }, get desc() { return tr('compact a model\'s context (keeping what matters)', 'сжать контекст модели (с сохранением важного)') } },
  { cmd: '/clear', get args() { return tr('@model', '@модель') }, get desc() { return tr('clear a model\'s context completely', 'полностью очистить контекст модели') } },
  { cmd: '/pause', get args() { return tr('[@model|all]', '[@модель|all]') }, get desc() { return tr('pause (stops the current step)', 'поставить на паузу (текущий шаг прерывается)') } },
  { cmd: '/resume', get args() { return tr('[@model|all]', '[@модель|all]') }, get desc() { return tr('resume', 'снять с паузы') } },
  { cmd: '/stop', get args() { return tr('[@model|all]', '[@модель|all]') }, get desc() { return tr('stop the current step without pausing', 'прервать текущий шаг, не ставя на паузу') } },
  { cmd: '/dnd', get args() { return tr('@model on|off', '@модель on|off') }, get desc() { return tr('Do not disturb', 'режим «Не беспокоить»') } },
  { cmd: '/mode', get args() { return tr('@model read-only|auto|full', '@модель read-only|auto|full') }, get desc() { return tr('permissions', 'права доступа') } },
  { cmd: '/invite', get args() { return tr('@model ...', '@модель ...') }, get desc() { return tr('add to the current group chat', 'добавить в текущий групповой чат') } },
  { cmd: '/newchat', get args() { return tr('name @model ...', 'название @модель ...') }, get desc() { return tr('create a group chat', 'создать групповой чат') } },
  { cmd: '/tokens', args: '', get desc() { return tr('token usage by model', 'расход токенов по моделям') } },
  { cmd: '/status', args: '', get desc() { return tr('where each model is now', 'где сейчас каждая модель') } }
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
  if (unknown.length) return { ok: false, text: tr(`Unknown models: ${unknown.join(', ')}`, `Неизвестные модели: ${unknown.join(', ')}`) }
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
      return { ok: true, text: tr(`Compacting context: ${names(list)}`, `Сжатие контекста: ${names(list)}`) }
    }

    case '/clear': {
      if (!ids.length && !(chat?.kind === 'dm')) return { ok: false, get text() { return tr('Name a model: /clear @Model', 'Укажите модель: /clear @Модель') } }
      const list = targets()
      for (const id of list) project.clearAgent(id)
      return { ok: true, text: tr(`Context cleared: ${names(list)}`, `Контекст очищен: ${names(list)}`) }
    }

    case '/pause':
    case '/resume': {
      const list = targets()
      for (const id of list) project.setPaused(id, cmd === '/pause')
      return { ok: true, text: `${cmd === '/pause' ? tr('Paused', 'На паузе') : tr('Resumed', 'Сняты с паузы')}: ${names(list)}` }
    }

    case '/stop': {
      const list = targets()
      for (const id of list) project.agent(id)?.stop()
      return { ok: true, text: tr(`Stopped: ${names(list)}`, `Остановлено: ${names(list)}`) }
    }

    case '/dnd': {
      const onOff = words[0]?.toLowerCase()
      if (!ids.length && chat?.kind !== 'dm') return { ok: false, get text() { return tr('Usage: /dnd @Model on|off', 'Использование: /dnd @Модель on|off') } }
      const list = targets()
      for (const id of list) {
        const on = onOff === 'on' ? true : onOff === 'off' ? false : !project.member(id)?.dnd
        project.setDnd(id, on, 'user')
      }
      return { ok: true, text: tr(`Do not disturb updated: ${names(list)}`, `«Не беспокоить» обновлено: ${names(list)}`) }
    }

    case '/mode': {
      const mode = words[0]?.toLowerCase() as PermissionMode | undefined
      if (!mode || !['read-only', 'auto', 'full'].includes(mode)) return { ok: false, get text() { return tr('Usage: /mode @Model read-only|auto|full', 'Использование: /mode @Модель read-only|auto|full') } }
      const list = targets()
      for (const id of list) project.setPermission(id, mode)
      return { ok: true, text: tr(`Mode ${mode}: ${names(list)}`, `Режим ${mode}: ${names(list)}`) }
    }

    case '/invite': {
      if (chat?.kind !== 'group') return { ok: false, get text() { return tr('You can only invite to a group chat', 'Приглашать можно только в групповой чат') } }
      if (!ids.length) return { ok: false, get text() { return tr('Usage: /invite @Model', 'Использование: /invite @Модель') } }
      const added = project.addToChat(chat.id, ids, 'user')
      return { ok: true, text: added.length ? tr(`Added: ${names(added)}`, `Добавлены: ${names(added)}`) : tr('Everyone is already in the chat', 'Все уже в чате') }
    }

    case '/newchat': {
      const name = words.join(' ').trim()
      if (!name) return { ok: false, get text() { return tr('Usage: /newchat name @Model ...', 'Использование: /newchat название @Модель ...') } }
      const id = project.userCreateChat(name, ids)
      return { ok: true, text: tr(`Created chat #${project.chat(id)?.name}`, `Создан чат #${project.chat(id)?.name}`) }
    }

    case '/tokens': {
      const lines = project.members.map((m) => {
        const t = project.agent(m.agentId)?.state.tokens
        if (!t) return ''
        const pct = t.contextWindow ? Math.round((t.context / t.contextWindow) * 100) : 0
        return tr(`${m.name}: input ${fmt(t.input + t.cacheRead + t.cacheWrite)} (cache ${fmt(t.cacheRead)}), output ${fmt(t.output)}, context ${fmt(t.context)}/${fmt(t.contextWindow)} (${pct}%), requests ${t.requests}, compactions ${t.compactions}`, `${m.name}: вход ${fmt(t.input + t.cacheRead + t.cacheWrite)} (кэш ${fmt(t.cacheRead)}), выход ${fmt(t.output)}, контекст ${fmt(t.context)}/${fmt(t.contextWindow)} (${pct}%), запросов ${t.requests}, сжатий ${t.compactions}`)
      })
      return { ok: true, text: lines.filter(Boolean).join('\n') || tr('No models', 'Нет моделей') }
    }

    case '/status':
      return { ok: true, text: project.teamStatusText('') || tr('No models', 'Нет моделей') }

    default:
      return { ok: false, text: tr(`Unknown command ${rawCmd}. /help lists the commands. To send text that starts with “/”, begin it with “//”.`, `Неизвестная команда ${rawCmd}. /help — список команд. Чтобы отправить текст, начинающийся с «/», начните его с «//».`) }
  }
}
