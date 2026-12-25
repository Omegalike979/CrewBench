import type { ContextEconomyConfig, ContextEconomyFocus, ContextEconomyLevel } from './types'

export const DEFAULT_CONTEXT_ECONOMY: ContextEconomyConfig = { enabled: false, level: 'medium', focus: 'standard' }

export const CONTEXT_ECONOMY_LEVELS: { id: ContextEconomyLevel; label: string; maxTokens: number }[] = [
  { id: 'low', label: 'Низкий', maxTokens: 50_000 },
  { id: 'medium', label: 'Средний', maxTokens: 30_000 },
  { id: 'moderate', label: 'Умеренный', maxTokens: 15_000 },
  { id: 'high', label: 'Высокий', maxTokens: 10_000 },
  { id: 'very-high', label: 'Очень высокий', maxTokens: 5_000 },
  { id: 'extreme', label: 'Экстремальный', maxTokens: 1_000 }
]

export const CONTEXT_ECONOMY_FOCUSES: { id: ContextEconomyFocus; label: string; description: string }[] = [
  { id: 'standard', label: 'Стандарт', description: 'Рекомендуется: сокращать всё понемногу.' },
  { id: 'system', label: 'Системный промпт', description: 'Сильнее сокращать инструкции, оставляя больше истории.' },
  { id: 'messages', label: 'Сообщения', description: 'Сильнее сокращать старую переписку.' },
  { id: 'tools', label: 'Инструменты', description: 'Сильнее сокращать описания и результаты инструментов.' },
  { id: 'memory', label: 'Память о проекте', description: 'Держать меньше старых сведений в контексте; искать их в локальной памяти.' }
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
