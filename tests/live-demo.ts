// Live UI check: a scripted mock LLM plays three models while the real Electron app runs.
// Usage: node scripts/live-demo.mjs <scratchDir> [screenshot.png]
import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
// Outside Electron this module is the path to its executable (downloaded on first use).
import electronPath from 'electron'
import { CrewApp } from '../src/main/app'
import { MockLLM } from './mock-server'

const [scratch, shot] = process.argv.slice(2)
const dataDir = join(scratch, 'live', 'data')
const ws = join(scratch, 'live', 'ws')
rmSync(join(scratch, 'live'), { recursive: true, force: true })
mkdirSync(ws, { recursive: true })

async function main(): Promise<void> {
  const mock = new MockLLM()
  await mock.start()
  const app = new CrewApp(dataDir, { available: () => true, encrypt: (s) => s, decrypt: (s) => s }, () => undefined, async () => null, async () => undefined)
  const h = app.handlers()
  await h.saveSettings({ userName: 'Alex' })
  const base = { contextWindow: 200_000, maxOutputTokens: 32_000, thinking: 'adaptive' as const, effort: 'high' as const, promptCaching: true, officialExtras: false }
  const opus = await h.saveProfile({ ...base, name: 'Opus 5.6', provider: 'anthropic', baseUrl: mock.url.replace(/\/v1$/, ''), model: 'opus', color: '#d97757' }, 'k')
  const astra = await h.saveProfile({ ...base, name: 'Astra 6', provider: 'openai', baseUrl: mock.url, model: 'astra', color: '#4fa3e0' }, 'k')
  const kimi = await h.saveProfile({ ...base, name: 'Kimi K3', provider: 'openai', baseUrl: mock.url, model: 'kimi', color: '#9d7cd8' }, 'k')
  const meta = await h.createProject('Wallet', ws)
  await h.openProject(meta.id)
  await h.addMember(opus.id)
  await h.addMember(astra.id, { permission: 'read-only' })
  await h.addMember(kimi.id)
  app.shutdown()

  mock.script(
    'opus',
    { delayMs: 1500, reasoning: 'Кошелёк на миллионы пользователей: начать с ledger и границ модулей.', tools: [{ name: 'send_message', args: { chat: 'general', text: 'Ответственная задача. Предлагаю разделить работу — я начну с **архитектуры и базы** (ledger с двойной записью).' } }] },
    { delayMs: 2500, tools: [{ name: 'set_status', args: { status: 'working', note: 'схема ledger' } }, { name: 'update_todos', args: { todos: [{ content: 'Схема ledger', status: 'in_progress' }, { content: 'Идемпотентные переводы', status: 'pending' }] } }] },
    { delayMs: 60_000, text: 'working…' }
  )
  mock.script(
    'astra',
    { delayMs: 2600, tools: [{ name: 'send_message', args: { chat: 'general', text: 'Я тогда беру безопасность и методы защиты.' } }] },
    { delayMs: 1500, tools: [{ name: 'create_chat', args: { name: 'security', members: ['KimiK3'], topic: 'модель угроз' } }, { name: 'send_message', args: { chat: 'security', text: '@KimiK3, принимай приглашение — начнём с угроз для переводов.' } }] },
    { delayMs: 800, tools: [{ name: 'write_file', args: { path: 'docs/threat-model.md', content: '# Threat model\n' } }] },
    { delayMs: 60_000, text: '…' }
  )
  mock.script(
    'kimi',
    { delayMs: 3800, tools: [{ name: 'send_message', args: { chat: 'general', text: 'Я буду помогать @Astra6 и искать дыры и уязвимости в коде.' } }] },
    { delayMs: 60_000, text: 'Принимаю…' }
  )

  // Post the user's task while the models are paused, then let the app resume them on open.
  const app2 = new CrewApp(dataDir, { available: () => true, encrypt: (s) => s, decrypt: (s) => s }, () => undefined, async () => null, async () => undefined)
  const h2 = app2.handlers()
  await h2.openProject(meta.id)
  const project = (app2 as unknown as { project: import('../src/main/core/project').ProjectRuntime }).project
  for (const m of project.members) project.setPaused(m.agentId, true)
  project.postMessage('general', 'user', 'Привет всем. Ваша задача — написать очень грамотное приложение-кошелёк по типу monobank, с хорошей безопасностью и качеством.')
  for (const m of project.members) m.paused = false
  project.saveMetaNow()
  app2.shutdown()

  const env = { ...process.env, CREWBENCH_DATA_DIR: dataDir, CREWBENCH_OPEN_PROJECT: meta.id } as NodeJS.ProcessEnv
  delete env.ELECTRON_RUN_AS_NODE
  if (shot) {
    env.CREWBENCH_SCREENSHOT = shot
    env.CREWBENCH_SCREENSHOT_DELAY = process.env.DELAY ?? '9000'
  }
  const child = spawn(electronPath as unknown as string, ['.', `--user-data-dir=${resolve(scratch, 'live', 'profile')}`], { env, stdio: 'inherit' })
  child.on('exit', async (code) => {
    await mock.stop()
    process.exit(code ?? 0)
  })
}

void main()
