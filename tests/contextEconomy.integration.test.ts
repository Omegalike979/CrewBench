import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import type { ContextEconomyConfig, CrewEvent, MemberConfig } from '../src/shared/types'
import { DEFAULT_CONTEXT_ECONOMY, normalizeContextEconomy } from '../src/shared/contextEconomy'
import { ProjectRuntime } from '../src/main/core/project'
import { Library, type Cipher } from '../src/main/store/library'
import { lastUserText, MockLLM } from './mock-server'

const cipher: Cipher = { available: () => true, encrypt: (text) => text, decrypt: (text) => text }
const mock = new MockLLM()
const temporaryRoots: string[] = []
const enabled: ContextEconomyConfig = { enabled: true, level: 'extreme', focus: 'standard' }

before(async () => { await mock.start() })
after(async () => {
  await mock.stop()
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true })
})

function setup(models: string[], provider: 'openai' | 'anthropic' = 'openai') {
  const root = mkdtempSync(join(tmpdir(), 'crewbench-economy-integration-'))
  temporaryRoots.push(root)
  const workspace = join(root, 'workspace')
  const data = join(root, 'data')
  const projectDir = join(data, 'projects', 'economy-test')
  mkdirSync(workspace, { recursive: true })
  const library = new Library(data, cipher)
  library.saveSettings({ userName: 'Max', maxStepsPerTurn: 12 })
  const events: CrewEvent[] = []
  const meta = { id: 'economy-test', name: 'Economy test', workspace, createdAt: 0, lastOpenedAt: 0 }
  const createRuntime = () => new ProjectRuntime(meta, projectDir, library, (event) => events.push(event))
  const project = createRuntime()
  project.load()
  const members: MemberConfig[] = models.map((model) => {
    const profile = library.save({
      name: model, provider, baseUrl: provider === 'anthropic' ? mock.url.replace(/\/v1$/, '') : mock.url, model,
      contextWindow: 100_000, maxOutputTokens: 4000, color: '#888',
      thinking: provider === 'anthropic' ? 'adaptive' : 'off', effort: 'default', promptCaching: false, officialExtras: false
    }, 'test-key')
    const member = project.addMember(profile)
    project.setPaused(member.agentId, true)
    return member
  })
  return { project, createRuntime, workspace, events, members, ids: members.map((member) => member.agentId) }
}

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 8000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

function modelRequests(model: string) {
  return mock.requests.filter((request) => request.model === model)
}

test('context economy: member settings and private memory persist independently across reloads', (t) => {
  const { project, createRuntime, workspace, ids } = setup(['economy-persist-a', 'economy-persist-b'])
  const [first, second] = ids
  project.setContextEconomy(first, { enabled: true, level: 'high', focus: 'tools' })
  project.setContextEconomy(second, { enabled: false, level: 'low', focus: 'memory' })
  project.agent(first)!.memory.write('first-agent-private-decision')
  project.agent(second)!.memory.write('second-agent-private-decision')
  const firstMemoryRoot = project.agent(first)!.memory.root
  const secondMemoryRoot = project.agent(second)!.memory.root
  assert.notEqual(firstMemoryRoot, secondMemoryRoot)
  const fromWorkspace = relative(workspace, firstMemoryRoot)
  assert.ok(fromWorkspace.startsWith('..') || isAbsolute(fromWorkspace), 'memory is outside project files')
  project.dispose()

  const reloaded = createRuntime()
  reloaded.load()
  t.after(() => reloaded.dispose())
  assert.deepEqual(reloaded.member(first)!.contextEconomy, { enabled: true, level: 'high', focus: 'tools' })
  assert.deepEqual(reloaded.member(second)!.contextEconomy, { enabled: false, level: 'low', focus: 'memory' })
  assert.match(reloaded.agent(first)!.memory.read(), /first-agent-private-decision/)
  assert.doesNotMatch(reloaded.agent(first)!.memory.read(), /second-agent-private-decision/)
  assert.match(reloaded.agent(second)!.memory.read(), /second-agent-private-decision/)
  assert.equal(modelRequests('economy-persist-a').length, 0)
  assert.equal(modelRequests('economy-persist-b').length, 0)
})

test('context economy: first enable is conveyed by the system prompt and needs no notification request', async (t) => {
  const model = 'economy-first-enable'
  const { project, ids } = setup([model])
  t.after(() => project.dispose())
  const agent = project.agent(ids[0])!
  project.setContextEconomy(agent.id, enabled)
  assert.equal(modelRequests(model).length, 0)
  assert.ok(!agent.inbox.some((item) => item.kind === 'system' && /economy|экономи/i.test(item.text)))
  let firstPrompt = ''
  mock.script(model, (request) => {
    firstPrompt = String(request.messages[0].content)
    return { tools: [{ name: 'crew_tool', args: { name: 'send_message', input: { chat: 'dm', text: 'I will keep context small.' } } }] }
  }, { text: '[idle] answered' })
  project.setPaused(agent.id, false)
  project.postMessage(`dm-${agent.id}`, 'user', 'Please confirm.')
  await waitFor(() => modelRequests(model).length === 2 && !agent.isRunning, 'first economy turn')
  assert.match(firstPrompt, /Economy ON/)
  assert.match(firstPrompt, /1000 tokens/)
  assert.match(firstPrompt, /memory_write/)
  assert.ok(project.messagesOf(`dm-${agent.id}`).some((message) => message.author === agent.id && message.text === 'I will keep context small.'))
  assert.equal(agent.state.tokens.compactions, 0)
})

test('context economy: disabling and enabling again enqueue notices without waking an idle model', async (t) => {
  const model = 'economy-toggle'
  const { project, ids } = setup([model])
  t.after(() => project.dispose())
  const agent = project.agent(ids[0])!
  project.setContextEconomy(agent.id, enabled)
  mock.script(model, { text: '[idle] ready' })
  agent.deliver({ kind: 'system', text: 'Start.' })
  project.setPaused(agent.id, false)
  await waitFor(() => modelRequests(model).length === 1 && !agent.isRunning, 'initial economy response')

  project.setContextEconomy(agent.id, { ...enabled, enabled: false })
  const disabledNotice = agent.inbox.find((item) => item.kind === 'system' && /economy|экономи/i.test(item.text))
  assert.ok(disabledNotice?.kind === 'system')
  assert.equal(disabledNotice.wake, false)
  assert.match(disabledNotice.text, /OFF|disabled|выключ/i)
  project.setContextEconomy(agent.id, enabled)
  const notices = agent.inbox.filter((item) => item.kind === 'system' && /economy|экономи/i.test(item.text))
  assert.ok(notices.some((item) => item.kind === 'system' && /ON|enabled|включ/i.test(item.text)))
  assert.ok(notices.every((item) => item.kind === 'system' && item.wake === false))
  await new Promise((resolve) => setTimeout(resolve, 550))
  assert.equal(modelRequests(model).length, 1, 'settings changes must not incur a model request')
  assert.equal(agent.isRunning, false)
})

test('context economy: the 1k dispatcher executes chat tools and retains normal permission checks', async (t) => {
  const model = 'economy-permissions'
  const { project, ids, events, workspace } = setup([model])
  t.after(() => project.dispose())
  const agent = project.agent(ids[0])!
  project.setPermission(agent.id, 'read-only')
  project.setContextEconomy(agent.id, enabled)
  let denial = ''
  mock.script(model,
    { tools: [{ name: 'crew_tool', args: { name: 'write_file', input: { path: 'denied.txt', content: 'must not be written' } } }] },
    (request) => {
      denial = lastUserText(request.messages)
      return { tools: [{ name: 'crew_tool', args: { name: 'send_message', input: { chat: 'general', text: 'Write was denied; continuing with read-only access.' } } }] }
    },
    { text: '[idle] finished' }
  )
  agent.deliver({ kind: 'system', text: 'Try writing denied.txt.' })
  project.setPaused(agent.id, false)
  await waitFor(() => events.some((event) => event.type === 'approval:add'), 'dispatcher permission approval')
  const approvalEvent = events.find((event) => event.type === 'approval:add') as Extract<CrewEvent, { type: 'approval:add' }>
  assert.match(approvalEvent.approval.title, /denied\.txt/)
  project.resolveApproval(approvalEvent.approval.id, 'deny', 'permission-denial-sentinel')
  await waitFor(() => modelRequests(model).length === 3 && !agent.isRunning, 'denied dispatcher turn')
  assert.match(denial, /permission-denial-sentinel/)
  assert.equal(existsSync(join(workspace, 'denied.txt')), false)
  assert.ok(project.messagesOf('general').some((message) => message.author === agent.id && message.text.startsWith('Write was denied')))
  assert.ok(agent.log.some((item) => item.kind === 'tool' && item.name === 'write_file' && item.status === 'denied'))
  for (const request of modelRequests(model)) {
    const tools = request.body.tools as Array<{ function: { name: string } }>
    assert.deepEqual(tools.map((tool) => tool.function.name), ['crew_tool'])
    assert.ok(Number(request.body.max_tokens) <= 1000)
  }
  assert.equal(agent.state.tokens.compactions, 0)
})

test('context economy: large tool output is shortened locally and remains recoverable without compaction calls', async (t) => {
  const model = 'economy-large-output'
  const { project, ids, workspace } = setup([model])
  t.after(() => project.dispose())
  const agent = project.agent(ids[0])!
  const sentinel = 'durable-tail-sentinel-4917'
  const contents = Array.from({ length: 300 }, (_, index) => `line-${index} ${'meaningful-data '.repeat(9)}`).join('\n') + `\n${sentinel}\n`
  writeFileSync(join(workspace, 'large.txt'), contents)
  project.setContextEconomy(agent.id, enabled)
  let replayedOutput = ''
  mock.script(model,
    { tools: [{ name: 'crew_tool', args: { name: 'read_file', input: { path: 'large.txt', limit: 400 } } }] },
    (request) => {
      replayedOutput = lastUserText(request.messages)
      return { text: '[idle] inspected' }
    }
  )
  agent.deliver({ kind: 'system', text: 'Inspect large.txt briefly.' })
  project.setPaused(agent.id, false)
  await waitFor(() => modelRequests(model).length === 2 && !agent.isRunning, 'shortened tool result')
  assert.ok(replayedOutput.length > 0 && replayedOutput.length < 2500, 'large output should fit the small context budget')
  assert.match(replayedOutput, /trimmed|memory|recall/i)
  assert.match(agent.memory.search(sentinel), new RegExp(sentinel))
  assert.equal(agent.state.tokens.compactions, 0)
  assert.equal(modelRequests(model).length, 2, 'no extra summarization request')
})

test('context economy: an initially disabled agent keeps the ordinary prompt and direct tools', async (t) => {
  const model = 'economy-disabled'
  const { project, ids } = setup([model])
  t.after(() => project.dispose())
  const agent = project.agent(ids[0])!
  assert.deepEqual(normalizeContextEconomy(agent.member.contextEconomy), DEFAULT_CONTEXT_ECONOMY)
  mock.script(model,
    { tools: [{ name: 'send_message', args: { chat: 'general', text: 'Ordinary tool loop works.' } }] },
    { text: '[idle] finished' }
  )
  agent.deliver({ kind: 'system', text: 'Say hello to the team.' })
  project.setPaused(agent.id, false)
  await waitFor(() => modelRequests(model).length === 2 && !agent.isRunning, 'ordinary disabled turn')
  const request = modelRequests(model)[0]
  const messages = request.body.messages as Array<{ role: string; content: string }>
  assert.doesNotMatch(messages[0].content, /Economy ON/)
  const tools = request.body.tools as Array<{ function: { name: string } }>
  assert.ok(tools.some((tool) => tool.function.name === 'send_message'))
  assert.ok(!tools.some((tool) => tool.function.name === 'crew_tool'))
  assert.equal(request.body.max_tokens, 4000)
  assert.ok(project.messagesOf('general').some((message) => message.author === agent.id && message.text === 'Ordinary tool loop works.'))
})

test('context economy: toggling during a paid request defers its notice instead of starting another request', async (t) => {
  const model = 'economy-in-flight-toggle'
  const { project, ids } = setup([model])
  t.after(() => project.dispose())
  const agent = project.agent(ids[0])!
  project.setContextEconomy(agent.id, enabled)
  mock.script(model, { text: '[idle] finished', delayMs: 300 })
  agent.deliver({ kind: 'system', text: 'Start real work.' })
  project.setPaused(agent.id, false)
  await waitFor(() => modelRequests(model).length === 1 && agent.isRunning, 'active request')
  project.setContextEconomy(agent.id, { ...enabled, enabled: false })
  await waitFor(() => !agent.isRunning, 'request finished after toggle')
  assert.equal(modelRequests(model).length, 1)
  assert.ok(agent.inbox.some((item) => item.kind === 'system' && /economy OFF/.test(item.text)))
  mock.script(model, (request) => {
    assert.doesNotMatch(String(request.messages[0].content), /Economy ON/)
    assert.match(lastUserText(request.messages), /economy OFF/)
    return { text: '[idle] notified' }
  })
  agent.deliver({ kind: 'system', text: 'Continue new work.' })
  await waitFor(() => modelRequests(model).length === 2 && !agent.isRunning, 'next real request')
})

test('context economy: manual compaction stays offline and removed models do not share memory with replacements', async (t) => {
  const model = 'economy-manual'
  const { project, ids } = setup([model])
  t.after(() => project.dispose())
  const agent = project.agent(ids[0])!
  project.setContextEconomy(agent.id, { ...enabled, level: 'medium' })
  agent.memory.write('Only the original model owns this note.')
  agent.history = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: [{ type: 'text' as const, text: 'obsolete '.repeat(700) }] }))
  agent.requestCompact()
  await waitFor(() => !agent.isRunning && agent.state.tokens.compactions === 1, 'offline manual compaction')
  assert.equal(modelRequests(model).length, 0)
  assert.match(agent.memory.search('obsolete'), /obsolete/)
  const profile = project.profileOf(agent.member)!
  project.removeMember(agent.id)
  const replacement = project.addMember(profile)
  assert.notEqual(replacement.agentId, agent.id)
  assert.doesNotMatch(project.agent(replacement.agentId)!.memory.read(), /original model/)
})

test('context economy: Anthropic adaptive thinking starts a valid new epoch after local pruning', async (t) => {
  const model = 'economy-anthropic-epoch'
  const { project, ids, workspace } = setup([model], 'anthropic')
  t.after(() => project.dispose())
  const agent = project.agent(ids[0])!
  writeFileSync(join(workspace, 'big.txt'), 'line of important information\n'.repeat(1000))
  project.setContextEconomy(agent.id, enabled)
  mock.script(model,
    { reasoning: 'signed reasoning'.repeat(300), tools: [{ name: 'crew_tool', args: { name: 'read_file', input: { path: 'big.txt', limit: 1000 } } }] },
    (request) => {
      const blocks = request.messages.flatMap((message) => message.content as Array<{ type: string; text?: string }>)
      assert.ok(blocks.every((block) => block.type !== 'thinking' && block.type !== 'tool_use' && block.type !== 'tool_result'), 'new prefix has no unsigned reasoning/tool round')
      assert.ok(blocks.some((block) => /read_file|Tool result/.test(block.text ?? '')))
      return { text: '[idle] done' }
    }
  )
  agent.deliver({ kind: 'system', text: 'Inspect big.txt.' })
  project.setPaused(agent.id, false)
  await waitFor(() => modelRequests(model).length === 2 && !agent.isRunning, 'Anthropic economy loop')
  assert.equal(agent.state.activity, 'idle')
  assert.equal(agent.state.tokens.compactions, 0)
})
