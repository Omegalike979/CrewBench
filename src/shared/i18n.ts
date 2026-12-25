import type { Language } from './types'

/**
 * Interface language. Both texts sit next to each other at the place they are used: tr('Save', 'Сохранить').
 * The main process and the renderer each keep their own copy, set from AppSettings.language.
 * Text for the models (prompts, tool results) is always English and does not go through here.
 */
let current: Language = 'en'

export function normalizeLanguage(value: unknown): Language {
  return value === 'ru' ? 'ru' : 'en'
}

export function setLanguage(language: Language): void {
  current = language
}

export function getLanguage(): Language {
  return current
}

/** Call it when the text is shown, not in a module-level constant: the language can change at any time. */
export function tr(en: string, ru: string): string {
  return current === 'ru' ? ru : en
}

/** Locale for dates and numbers. */
export function locale(): string {
  return current === 'ru' ? 'ru-RU' : 'en-US'
}
