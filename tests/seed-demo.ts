// Creates a demo data dir (3 models, a few chats) for screenshots / manual UI checks.
// Usage: node scripts/seed-demo.mjs <dataDir> <workspaceDir>  -> prints the project id
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { CrewApp } from '../src/main/app'

const [dataDir, ws] = process.argv.slice(2)
mkdirSync(join(ws, 'src'), { recursive: true })
writeFileSync(join(ws, 'README.md'), '# Wallet\n\nA monobank-style wallet.\n')
writeFileSync(join(ws, 'src', 'ledger.ts'), 'export interface Entry {\n  id: string\n  amount: bigint\n}\n')

const app = new CrewApp(dataDir, { available: () => true, encrypt: (s) => s, decrypt: (s) => s }, () => undefined, async () => null, async () => undefined)
const h = app.handlers()

async function main(): Promise<void> {
  const base = { contextWindow: 1_000_000, maxOutputTokens: 64_000, thinking: 'adaptive' as const, effort: 'high' as const, promptCaching: true, officialExtras: false }
  const opus = await h.saveProfile({ ...base, name: 'Opus 5.6', provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-6', color: '#d97757', priceInput: 4, priceOutput: 20 }, 'x')
  const astra = await h.saveProfile({ ...base, name: 'Astra 6', provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'astra-6', color: '#4fa3e0', contextWindow: 400_000 }, 'x')
  const kimi = await h.saveProfile({ ...base, name: 'Kimi K3', provider: 'openai', baseUrl: 'https://api.moonshot.ai/v1', model: 'kimi-k3', color: '#9d7cd8', contextWindow: 256_000 }, 'x')
  await h.saveSettings({ userName: 'Alex' })
  const meta = await h.createProject('Wallet', ws)
  await h.openProject(meta.id)
  const [o, a, k] = [await h.addMember(opus.id), await h.addMember(astra.id, { permission: 'read-only' }), await h.addMember(kimi.id)]
  const project = (app as unknown as { project: import('../src/main/core/project').ProjectRuntime }).project
  for (const m of [o, a, k]) project.setPaused(m.agentId, true)

  const post = (chat: string, author: string, text: string): void => void project.postMessage(chat, author, text)
  post('general', 'user', 'Привет всем. Ваша задача — написать очень грамотное приложение-кошелёк по типу monobank, с хорошей безопасностью и качеством, чтобы им могли пользоваться миллионы людей по всему миру.')
  post('general', o.agentId, 'Ответственная задача. Предлагаю разделить работу. Я начну с **архитектуры и базы**: ledger с двойной записью, идемпотентные переводы, `bigint` для сумм.')
  post('general', a.agentId, 'Тогда я беру безопасность: модель угроз, аутентификация (passkeys + device binding), шифрование PII.')
  post('general', k.agentId, `Я помогаю @${a.handle} и ищу дыры и уязвимости в коде. @${o.handle}, скинешь схему БД, когда будет черновик?`)
  post('general', o.agentId, 'По рукам, начинаем. Схему положу в `docs/schema.md`.')
  project.agent(o.agentId)!.setLocation('working', 'схема ledger')
  const sec = project.createChat('security', [a.agentId, k.agentId], a.agentId, 'модель угроз и аудит')
  post(sec.id, a.agentId, `@${k.handle}, принимай приглашение. Начнём с угроз для переводов: replay, race conditions на балансе, IDOR.`)
  post(sec.id, k.agentId, 'Принимаю. Первое, что вижу: без идемпотентного ключа двойной клик = двойной перевод.\n\n```ts\nPOST /transfers\nIdempotency-Key: <uuid>\n```')
  post(`dm-${o.agentId}`, 'user', 'Опус, не забудь про мультивалютность.')
  post(`dm-${o.agentId}`, o.agentId, 'Учту: суммы в минорных единицах + ISO 4217 код валюты в каждой записи, курсы — отдельной таблицей с историей.')

  const agentO = project.agent(o.agentId)!
  agentO.setTodos([
    { content: 'Схема ledger (double-entry)', status: 'in_progress' },
    { content: 'Идемпотентные переводы', status: 'pending' },
    { content: 'Мультивалютность', status: 'pending' }
  ])
  agentO.log.push(
    { id: randomUUID(), kind: 'inbox', ts: Date.now(), text: '[#general] ★ Alex (the user) [FROM THE USER - reply required]:\nПривет всем. Ваша задача — написать…' },
    { id: randomUUID(), kind: 'thinking', ts: Date.now(), text: 'Нужно договориться о границах модулей. Ledger должен быть append-only; баланс — производная величина…' },
    { id: randomUUID(), kind: 'tool', ts: Date.now(), name: 'send_message', input: { chat: 'general', text: 'Ответственная задача…' }, title: 'Message → #general', status: 'ok', output: 'Sent to #general.' },
    { id: randomUUID(), kind: 'tool', ts: Date.now(), name: 'read_file', input: { path: 'src/ledger.ts' }, title: 'Read src/ledger.ts', status: 'ok', output: '1\texport interface Entry {' },
    {
      id: randomUUID(),
      kind: 'tool',
      ts: Date.now(),
      name: 'edit_file',
      input: {},
      title: 'Edit src/ledger.ts',
      status: 'ok',
      output: 'Edited src/ledger.ts (1 replacement).',
      diff: 'Index: src/ledger.ts\n===================================================================\n--- src/ledger.ts\n+++ src/ledger.ts\n@@ -1,4 +1,6 @@\n export interface Entry {\n   id: string\n   amount: bigint\n+  currency: string // ISO 4217\n+  accountId: string\n }\n'
    },
    { id: randomUUID(), kind: 'tool', ts: Date.now(), name: 'run_command', input: { command: 'npx tsc --noEmit' }, title: '$ npx tsc --noEmit', status: 'running' }
  )
  agentO.update({ tokens: { ...agentO.state.tokens, input: 184_000, cacheRead: 920_000, output: 21_400, context: 212_000, requests: 37 }, activity: 'tool', activityDetail: '$ npx tsc --noEmit' })
  const agentA = project.agent(a.agentId)!
  agentA.setLocation(sec.id)
  agentA.update({ tokens: { ...agentA.state.tokens, input: 96_000, output: 12_800, context: 88_000, requests: 19 } })
  const agentK = project.agent(k.agentId)!
  agentK.setLocation(sec.id)
  agentK.update({ tokens: { ...agentK.state.tokens, input: 71_000, output: 9_100, context: 64_000, requests: 15 } })
  project.setDnd(k.agentId, true, 'self')

  for (const m of project.members) m.paused = false
  for (const ag of [agentO, agentA, agentK]) ag.inbox = []
  project.logEvent('warn', 'Конфликт: Astra 6 и Kimi K3 — src/auth.ts (правка отклонена, оба уведомлены)')
  project.saveMetaNow()
  for (const ag of [agentO, agentA, agentK]) project.persistAgent(ag.id)
  app.shutdown()
  process.stdout.write(meta.id)
}

void main()
