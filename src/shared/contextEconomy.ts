import type { ContextEconomyConfig, ContextEconomyFocus, ContextEconomyLevel } from './types'
import { tr } from './i18n'

export const DEFAULT_CONTEXT_ECONOMY: ContextEconomyConfig = { enabled: false, level: 'medium', focus: 'standard' }

export const CONTEXT_ECONOMY_LEVELS: { id: ContextEconomyLevel; label: string; maxTokens: number }[] = [
  { id: 'low', get label() { return tr('Low', 'Низкий') }, maxTokens: 50_000 },
  { id: 'medium', get label() { return tr('Medium', 'Средний') }, maxTokens: 30_000 },
  { id: 'moderate', get label() { return tr('Moderate', 'Умеренный') }, maxTokens: 15_000 },
  { id: 'high', get label() { return tr('High', 'Высокий') }, maxTokens: 10_000 },
  { id: 'very-high', get label() { return tr('Very high', 'Очень высокий') }, maxTokens: 5_000 },
  { id: 'extreme', get label() { return tr('Extreme', 'Экстремальный') }, maxTokens: 1_000 }
]

export const CONTEXT_ECONOMY_FOCUSES: { id: ContextEconomyFocus; label: string; description: string }[] = [
  { id: 'standard', get label() { return tr('Standard', 'Стандарт') }, get description() { return tr('Recommended: trim a little of everything.', 'Рекомендуется: сокращать всё понемногу.') } },
  { id: 'system', get label() { return tr('System prompt', 'Системный промпт') }, get description() { return tr('Trim the instructions more and keep more history.', 'Сильнее сокращать инструкции, оставляя больше истории.') } },
  { id: 'messages', get label() { return tr('Messages', 'Сообщения') }, get description() { return tr('Trim old messages more.', 'Сильнее сокращать старую переписку.') } },
  { id: 'tools', get label() { return tr('Tools', 'Инструменты') }, get description() { return tr('Trim tool descriptions and results more.', 'Сильнее сокращать описания и результаты инструментов.') } },
  { id: 'memory', get label() { return tr('Project memory', 'Память о проекте') }, get description() { return tr('Keep fewer old facts in context and look them up in local memory.', 'Держать меньше старых сведений в контексте; искать их в локальной памяти.') } }
]

export function normalizeContextEconomy(value?: Partial<ContextEconomyConfig> | null): ContextEconomyConfig {
  return {
    enabled: value?.enabled === true,
    level: CONTEXT_ECONOMY_LEVELS.some((l) => l.id === value?.level) ? value!.level! : DEFAULT_CONTEXT_ECONOMY.level,
    focus: CONTEXT_ECONOMY_FOCUSES.some((f) => f.id === value?.focus) ? value!.focus! : DEFAULT_CONTEXT_ECONOMY.focus
  }
}

export function contextEconomyLimit(config: ContextEconomyConfig): number {
  return CONTEXT_ECONOMY_LEVELS.find((l) => l.id === config.level)?.maxTokens ?? 30_000
}
