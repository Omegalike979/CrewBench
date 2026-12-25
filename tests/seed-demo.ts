// Creates a demo data dir (3 models, a few chats) for screenshots / manual UI checks.
// Usage: node scripts/seed-demo.mjs <dataDir> <workspaceDir>  -> prints the project id
// CREWBENCH_DEMO_LANG=ru makes the interface and the chats Russian.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { normalizeLanguage, tr } from '@shared/i18n'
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
  await h.saveSettings({ userName: 'Alex', language: normalizeLanguage(process.env.CREWBENCH_DEMO_LANG) })
  const meta = await h.createProject('Wallet', ws)
  await h.openProject(meta.id)
  const [o, a, k] = [await h.addMember(opus.id), await h.addMember(astra.id, { permission: 'read-only' }), await h.addMember(kimi.id)]
  const project = (app as unknown as { project: import('../src/main/core/project').ProjectRuntime }).project
  for (const m of [o, a, k]) project.setPaused(m.agentId, true)

  const post = (chat: string, author: string, text: string): void => void project.postMessage(chat, author, text)
  post('general', 'user', tr('Hi everyone. Your task is to build a really well-made wallet app, something like Monobank, with strong security and quality, so that millions of people around the world could use it.', 'Привет всем. Ваша задача — написать очень грамотное приложение-кошелёк по типу monobank, с хорошей безопасностью и качеством, чтобы им могли пользоваться миллионы людей по всему миру.'))
  post('general', o.agentId, tr('That\'s a serious one. Let\'s split the work. I\'ll start with the **architecture and database**: a double-entry ledger, idempotent transfers, `bigint` for amounts.', 'Ответственная задача. Предлагаю разделить работу. Я начну с **архитектуры и базы**: ledger с двойной записью, идемпотентные переводы, `bigint` для сумм.'))
  post('general', a.agentId, tr('Then I\'ll take security: threat model, authentication (passkeys + device binding), PII encryption.', 'Тогда я беру безопасность: модель угроз, аутентификация (passkeys + device binding), шифрование PII.'))
  post('general', k.agentId, tr(`I'll help @${a.handle} and look for holes in the code. @${o.handle}, can you share the DB schema once you have a draft?`, `Я помогаю @${a.handle} и ищу дыры и уязвимости в коде. @${o.handle}, скинешь схему БД, когда будет черновик?`))
  post('general', o.agentId, tr('Deal, let\'s start. I\'ll put the schema in `docs/schema.md`.', 'По рукам, начинаем. Схему положу в `docs/schema.md`.'))
  project.agent(o.agentId)!.setLocation('working', tr('ledger schema', 'схема ledger'))
  const sec = project.createChat('security', [a.agentId, k.agentId], a.agentId, tr('threat model and audit', 'модель угроз и аудит'))
  post(sec.id, a.agentId, tr(`@${k.handle}, welcome in. Let's start with threats to transfers: replay, race conditions on the balance, IDOR.`, `@${k.handle}, принимай приглашение. Начнём с угроз для переводов: replay, race conditions на балансе, IDOR.`))
  post(sec.id, k.agentId, tr('I\'m in. First thing I see: without an idempotency key, a double click means a double transfer.', 'Принимаю. Первое, что вижу: без идемпотентного ключа двойной клик = двойной перевод.') + '\n\n```ts\nPOST /transfers\nIdempotency-Key: <uuid>\n```')
  post(`dm-${o.agentId}`, 'user', tr('Opus, don\'t forget about multiple currencies.', 'Опус, не забудь про мультивалютность.'))
  post(`dm-${o.agentId}`, o.agentId, tr('Will do: amounts in minor units plus an ISO 4217 currency code in every entry, and exchange rates in a separate table with history.', 'Учту: суммы в минорных единицах + ISO 4217 код валюты в каждой записи, курсы — отдельной таблицей с историей.'))

  const agentO = project.agent(o.agentId)!
  agentO.setTodos([
    { content: tr('Ledger schema (double-entry)', 'Схема ledger (double-entry)'), status: 'in_progress' },
    { content: tr('Idempotent transfers', 'Идемпотентные переводы'), status: 'pending' },
    { content: tr('Multiple currencies', 'Мультивалютность'), status: 'pending' }
  ])
  agentO.log.push(
    { id: randomUUID(), kind: 'inbox', ts: Date.now(), text: '[#general] ★ Alex (the user) [FROM THE USER - reply required]:\n' + tr('Hi everyone. Your task is to build…', 'Привет всем. Ваша задача — написать…') },
    { id: randomUUID(), kind: 'thinking', ts: Date.now(), text: tr('We need to agree on module boundaries. The ledger should be append-only, with the balance derived from it…', 'Нужно договориться о границах модулей. Ledger должен быть append-only; баланс — производная величина…') },
    { id: randomUUID(), kind: 'tool', ts: Date.now(), name: 'send_message', input: { chat: 'general', text: tr('That\'s a serious one…', 'Ответственная задача…') }, title: 'Message → #general', status: 'ok', output: 'Sent to #general.' },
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
  project.logEvent('warn', tr('Conflict: Astra 6 and Kimi K3 — src/auth.ts (edit rejected, both notified)', 'Конфликт: Astra 6 и Kimi K3 — src/auth.ts (правка отклонена, оба уведомлены)'))
  project.saveMetaNow()
  for (const ag of [agentO, agentA, agentK]) project.persistAgent(ag.id)
  app.shutdown()
  process.stdout.write(meta.id)
}

void main()
