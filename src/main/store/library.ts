import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AppSettings, ModelProfile, NewProfileInput } from '@shared/types'
import { normalizeLanguage } from '@shared/i18n'
import { readJsonSync, writeJsonSync } from './persist'

/** Encrypts secrets at rest. In Electron this is safeStorage (DPAPI on Windows). */
export interface Cipher {
  available(): boolean
  encrypt(plain: string): string
  decrypt(data: string): string
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'en',
  shell: 'auto',
  autoCompactPercent: 80,
  maxStepsPerTurn: 150,
  userName: 'User'
}

const PALETTE = ['#d97757', '#4fa3e0', '#9d7cd8', '#5fb872', '#e0b44f', '#e06c9f', '#4fc1c9', '#c9824f']

/** Global model library + app settings + encrypted API keys. */
export class Library {
  private profiles: ModelProfile[]
  private keys: Record<string, string>
  private settings: AppSettings

  constructor(
    private readonly root: string,
    private readonly cipher: Cipher
  ) {
    this.profiles = readJsonSync<ModelProfile[]>(join(root, 'library.json'), [])
    this.keys = readJsonSync<Record<string, string>>(join(root, 'keys.json'), {})
    this.settings = { ...DEFAULT_SETTINGS, ...readJsonSync<Partial<AppSettings>>(join(root, 'settings.json'), {}) }
    this.settings.language = normalizeLanguage(this.settings.language)
    for (const p of this.profiles) p.hasKey = Boolean(this.keys[p.id])
  }

  list(): ModelProfile[] {
    return this.profiles.map((p) => ({ ...p }))
  }

  get(id: string): ModelProfile | undefined {
    return this.profiles.find((p) => p.id === id)
  }

  nextColor(): string {
    return PALETTE[this.profiles.length % PALETTE.length]
  }

  save(input: NewProfileInput, apiKey?: string): ModelProfile {
    const id = input.id ?? randomUUID()
    const cleanKey = apiKey?.trim()
    if (cleanKey) {
      // Keys pasted from a site often carry a trailing newline or spaces - that alone gives a 401.
      this.keys[id] = this.cipher.encrypt(cleanKey)
      writeJsonSync(join(this.root, 'keys.json'), this.keys)
    }
    const profile: ModelProfile = {
      ...input,
      id,
      baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
      model: input.model.trim(),
      name: input.name.trim(),
      hasKey: Boolean(this.keys[id])
    }
    const idx = this.profiles.findIndex((p) => p.id === id)
    if (idx >= 0) this.profiles[idx] = profile
    else this.profiles.push(profile)
    writeJsonSync(join(this.root, 'library.json'), this.profiles)
    return { ...profile }
  }

  delete(id: string): void {
    this.profiles = this.profiles.filter((p) => p.id !== id)
    delete this.keys[id]
    writeJsonSync(join(this.root, 'library.json'), this.profiles)
    writeJsonSync(join(this.root, 'keys.json'), this.keys)
  }

  apiKey(id: string): string {
    const enc = this.keys[id]
    if (!enc) return ''
    try {
      return this.cipher.decrypt(enc).trim()
    } catch {
      return ''
    }
  }

  getSettings(): AppSettings {
    return { ...this.settings }
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    this.settings = { ...this.settings, ...patch }
    writeJsonSync(join(this.root, 'settings.json'), this.settings)
    return this.getSettings()
  }
}
