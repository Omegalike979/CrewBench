import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CrewApp } from '../src/main/app'
import { COMMAND_HELP } from '../src/main/core/commands'
import { CONTEXT_ECONOMY_LEVELS } from '@shared/contextEconomy'

const cipher = { available: () => true, encrypt: (s: string) => s, decrypt: (s: string) => s }
const open = (dir: string): ReturnType<CrewApp['handlers']> => new CrewApp(dir, cipher, () => undefined, async () => null, async () => undefined).handlers()

test('interface is English by default, switches to Russian and remembers it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-i18n-'))
  try {
    const h = open(dir)
    assert.equal((await h.getSettings()).language, 'en')
    await assert.rejects(h.openProject('nope'), /Project not found/)
    assert.equal(COMMAND_HELP[0].desc, 'list of commands')
    assert.equal(CONTEXT_ECONOMY_LEVELS[0].label, 'Low')

    await h.saveSettings({ language: 'ru' })
    await assert.rejects(h.openProject('nope'), /Проект не найден/)
    assert.equal(COMMAND_HELP[0].desc, 'список команд')
    assert.equal(CONTEXT_ECONOMY_LEVELS[0].label, 'Низкий')
    assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).language, 'ru')
    await assert.rejects(open(dir).openProject('nope'), /Проект не найден/, 'kept after a restart')

    // Settings saved by a version without the option, or edited by hand, fall back to English.
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ userName: 'Alex', language: 'xx' }))
    const s = await open(dir).getSettings()
    assert.deepEqual([s.language, s.userName], ['en', 'Alex'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
