import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CrewEvent, MemberConfig, NewProfileInput } from '../src/shared/types'
import { Library, type Cipher } from '../src/main/store/library'
import { ProjectRuntime } from '../src/main/core/project'
import { classifyCommand, commandScope, commandVerdict } from '../src/main/core/permissions'
import { findMentions } from '../src/shared/mentions'
import { MockLLM, lastUserText, lastUserTextAnthropic, lastUserTextResponses } from './mock-server'

const plain: Cipher = { available: () => true, encrypt: (s) => s, decrypt: (s) => s }
const mock = new MockLLM()
const tmpRoots: string[] = []

before(async () => {
  await mock.start()
})
after(async () => {
  await mock.stop()
  for (const d of tmpRoots) await fs.rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

async function waitFor(cond: () => boolean, ms = 8000, label = 'condition'): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

function setup(
  models: string[],
  provider: 'openai' | 'anthropic' = 'openai',
  extra: Partial<NewProfileInput> = {}
): { project: ProjectRuntime; events: CrewEvent[]; ws: string; ids: string[]; members: MemberConfig[] } {
  const root = mkdtempSync(join(tmpdir(), 'crewbench-test-'))
  tmpRoots.push(root)
  const ws = join(root, 'ws')
  const dataDir = join(root, 'data')
  mkdirSync(ws, { recursive: true })
  const library = new Library(dataDir, plain)
  library.saveSettings({ userName: 'Max', maxStepsPerTurn: 40 })
  const events: CrewEvent[] = []
  const project = new ProjectRuntime({ id: 'p1', name: 'Test', workspace: ws, createdAt: 0, lastOpenedAt: 0 }, join(dataDir, 'projects', 'p1'), library, (e) => events.push(e))
  project.load()
  const members: MemberConfig[] = []
  for (const model of models) {
    const profile = library.save(
      {
        name: model[0].toUpperCase() + model.slice(1) + ' 1',
        provider,
        baseUrl: provider === 'anthropic' ? mock.url.replace(/\/v1$/, '') : mock.url,
        model,
        contextWindow: 100_000,
        maxOutputTokens: 4000,
        color: '#888',
        thinking: provider === 'anthropic' ? 'adaptive' : 'off',
        effort: 'default',
        promptCaching: provider === 'anthropic',
        officialExtras: false,
        ...extra
      },
      'test-key'
    )
    members.push(project.addMember(profile))
  }
  return { project, events, ws, ids: members.map((m) => m.agentId), members }
}

function chatTexts(project: ProjectRuntime, chatId: string): string[] {
  return project.messagesOf(chatId).filter((m) => m.kind === 'text').map((m) => `${m.author}: ${m.text}`)
}

test('mentions: handles with dots and trailing punctuation', () => {
  const targets = [
    { id: 'opus', handle: 'Opus5.5' },
    { id: 'kimi', handle: 'KimiK3' }
  ]
  assert.deepEqual(findMentions('@Opus5.5, check this', targets), ['opus'])
  assert.deepEqual(findMentions('ask @kimik3.', targets), ['kimi'])
  assert.deepEqual(findMentions('mail me at a@Opus5.5', targets), [])
  assert.deepEqual(findMentions('@Nobody hi', targets), [])
})

test('permissions: command classification', () => {
  assert.equal(classifyCommand('git status && git diff'), 'read')
  assert.equal(classifyCommand('npm test'), 'routine')
  assert.equal(classifyCommand('npm install left-pad'), 'other')
  assert.equal(classifyCommand('ls > out.txt'), 'other')
  assert.equal(classifyCommand('ls 2>&1'), 'read')
  assert.equal(classifyCommand('rm -rf build'), 'dangerous')
  assert.equal(classifyCommand('git push origin main'), 'dangerous')
  assert.equal(commandVerdict('auto', 'npm run build', () => false).kind, 'allow')
  assert.equal(commandVerdict('read-only', 'npm run build', () => false).kind, 'ask')
  assert.equal(commandVerdict('auto', 'npm install x', (s) => s === 'npm install').kind, 'allow')
  assert.equal(commandVerdict('full', 'rm -rf /', () => false).kind, 'allow')
})

test('permissions: a second command cannot hide behind a harmless one', () => {
  const hidden = [
    'echo $(rm notes.txt)',
    'echo "$(rm notes.txt)"',
    'echo `rm notes.txt`',
    'cat <(rm notes.txt)',
    'ls\nrm notes.txt',
    'env rm notes.txt',
    'echo \\" ; rm notes.txt ; echo \\"',
    "echo $'a\\'' ; rm notes.txt #'",
    "echo a # ' \n rm notes.txt '",
    'echo a=>out.txt',
    'ls >&1file',
    'git diff --output=notes.txt',
    'git remote add evil https://example.com',
    'find . -fprintf notes.txt x',
    'rg --pre ./x.sh foo'
  ]
  for (const c of hidden) {
    assert.equal(classifyCommand(c), 'other', c)
    for (const mode of ['read-only', 'auto'] as const) assert.equal(commandVerdict(mode, c, () => false).kind, 'ask', c)
  }
  assert.equal(classifyCommand('Get-Content (Remove-Item x)', 'powershell'), 'other')
  assert.equal(classifyCommand("echo ' & erase x '", 'cmd'), 'other')
  assert.equal(classifyCommand('git branch -D main'), 'dangerous')
  assert.equal(classifyCommand('rm -r -f build'), 'dangerous')
})

test('permissions: everyday read-only commands still run without asking', () => {
  for (const c of [
    'cd src && ls -la',
    'grep -rn "a|b;c => d" src',
    "rg 'foo(bar)' src 2>/dev/null",
    'cat a.txt | head -20',
    'git log --oneline -5 && git branch -a',
    'git remote -v',
    'ls *.{ts,tsx}',
    'find . -name "*.ts" -type f',
    'date +%F'
  ])
    assert.equal(classifyCommand(c), 'read', c)
  assert.equal(classifyCommand('Get-ChildItem src | Select-String "x"', 'powershell'), 'read')
  assert.equal(classifyCommand('git add -A && git commit -m "fix: a (b)"'), 'routine')
})

test('permissions: "allow for this session" covers what was approved and nothing else', () => {
  assert.equal(commandScope('cd app && npm install left-pad'), 'npm install')
  assert.equal(commandScope('rm -rf build'), undefined)
  assert.equal(commandScope('npm install $(curl example.com)'), undefined)
  const allowed = (s: string): boolean => s === 'npm install'
  assert.equal(commandVerdict('auto', 'cd app && npm install x', allowed).kind, 'allow')
  assert.equal(commandVerdict('auto', 'npm install x && node -e 1', allowed).kind, 'ask')
  assert.equal(commandVerdict('auto', 'npm install $(curl example.com)', allowed).kind, 'ask')
  assert.equal(commandVerdict('auto', 'npm install x > log.txt', allowed).kind, 'ask')
})

test('user message in #general reaches every model and each replies', async () => {
  const { project, ids } = setup(['alpha', 'beta'])
  for (const model of ['alpha', 'beta']) {
    mock.script(model, (req) => {
      const text = lastUserText(req.messages)
      assert.match(text, /FROM THE USER/)
      assert.match(text, /Build a wallet/)
      return { reasoning: 'thinking about it', tools: [{ name: 'send_message', args: { chat: 'general', text: `${model} here, on it` } }] }
    })
    mock.script(model, { text: 'done for now' })
  }
  project.postMessage('general', 'user', 'Build a wallet app')
  await waitFor(() => chatTexts(project, 'general').length === 3, 8000, 'two replies')
  const texts = chatTexts(project, 'general')
  assert.ok(texts.some((t) => t.includes('alpha here')))
  assert.ok(texts.some((t) => t.includes('beta here')))
  await waitFor(() => ids.every((id) => !project.agent(id)!.isRunning))
  // The other model's reply arrives as a (full) message because both are located in #general.
  assert.ok(project.agent(ids[0])!.state.tokens.requests >= 2)
  project.dispose()
})

test('unanswered user message: reminder, then the final text is posted', async () => {
  const { project, ids } = setup(['gamma'])
  mock.script('gamma', { text: 'I will think silently.' }, (req) => {
    assert.match(lastUserText(req.messages), /have not replied/)
    return { text: 'Hello! Here is my answer.' }
  })
  project.postMessage(`dm-${ids[0]}`, 'user', 'Are you there?')
  await waitFor(() => chatTexts(project, `dm-${ids[0]}`).length === 2, 8000, 'fallback reply')
  assert.match(chatTexts(project, `dm-${ids[0]}`)[1], /Here is my answer/)
  project.dispose()
})

test('Do Not Disturb: normal chatter is muted, @mentions and the user get through', async () => {
  const { project, ids, members } = setup(['delta', 'eps'])
  const [d, e] = ids
  project.setDnd(e, true, 'user')
  mock.script('delta', { text: '[idle] ok' })
  project.postMessage('general', d, 'just some chatter')
  await new Promise((r) => setTimeout(r, 700))
  assert.equal(mock.pending('eps'), 0)
  assert.equal(project.agent(e)!.state.tokens.requests, 0, 'eps must not wake up on chatter')

  mock.script('eps', (req) => {
    assert.match(lastUserText(req.messages), /mentions you/)
    return { text: '[idle] noted' }
  })
  project.postMessage('general', d, `@${members[1].handle} please look at this`)
  await waitFor(() => project.agent(e)!.state.tokens.requests === 1, 8000, 'mention wake')
  project.dispose()
})

test('working status: chat messages arrive as short notices', async () => {
  const { project, ids } = setup(['zeta', 'eta'])
  const [z, h] = ids
  project.agent(h)!.setLocation('working', 'db schema')
  mock.script('eta', (req) => {
    const t = lastUserText(req.messages)
    assert.match(t, /1 new message from/)
    assert.match(t, /read_chat\("general"\)/)
    return { text: '[idle] ignoring, busy' }
  })
  project.postMessage('general', z, 'anyone want coffee?')
  await waitFor(() => project.agent(h)!.state.tokens.requests === 1, 8000, 'notice wake')
  // going to "working" posts a short event line in the chat the model left
  assert.ok(project.messagesOf('general').some((m) => m.kind === 'event' && m.text.includes('Working')))
  project.dispose()
})

test('file conflicts: stale edit is rejected and both models are notified', async () => {
  const { project, ids, ws } = setup(['theta', 'iota'])
  const [a, b] = ids
  writeFileSync(join(ws, 'app.ts'), 'const x = 1\nconst y = 2\n')
  // both read, then theta edits, then iota edits from its stale view
  mock.script('theta', { tools: [{ name: 'read_file', args: { path: 'app.ts' } }] })
  mock.script('iota', { tools: [{ name: 'read_file', args: { path: 'app.ts' } }] })
  mock.script('theta', { tools: [{ name: 'edit_file', args: { path: 'app.ts', old_string: 'const x = 1', new_string: 'const x = 10' } }] }, { text: '[idle] edited' })
  project.agent(a)!.deliver({ kind: 'system', text: 'start' })
  project.agent(b)!.deliver({ kind: 'system', text: 'start' })
  await waitFor(() => readFileSync(join(ws, 'app.ts'), 'utf8').includes('const x = 10'), 8000, 'theta edit')

  let conflictText = ''
  mock.script('iota', (req) => {
    return { tools: [{ name: 'edit_file', args: { path: 'app.ts', old_string: 'const y = 2', new_string: 'const y = 20' } }] }
  })
  mock.script('iota', (req) => {
    conflictText = lastUserText(req.messages)
    return { text: 'will coordinate' }
  })
  let thetaNotice = ''
  mock.script('theta', (req) => {
    thetaNotice = lastUserText(req.messages)
    return { text: 'ack' }
  })
  await waitFor(() => !project.agent(b)!.isRunning && mock.pending('iota') === 2, 8000, 'iota idle')
  project.agent(b)!.deliver({ kind: 'system', text: 'go on' })
  await waitFor(() => conflictText !== '' && thetaNotice !== '', 8000, 'conflict round')
  assert.match(conflictText, /CONFLICT/)
  assert.match(thetaNotice, /CONFLICT on app\.ts/)
  assert.equal(readFileSync(join(ws, 'app.ts'), 'utf8'), 'const x = 10\nconst y = 2\n', 'stale edit must not be applied')
  project.dispose()
})

test('read-only mode asks for approval; a denial is reported to the model', async () => {
  const { project, ids, events, ws } = setup(['kappa'])
  project.setPermission(ids[0], 'read-only')
  let result = ''
  mock.script('kappa', { tools: [{ name: 'write_file', args: { path: 'new.txt', content: 'hi' } }] }, (req) => {
    result = lastUserText(req.messages)
    return { text: 'understood' }
  })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => events.some((e) => e.type === 'approval:add'), 8000, 'approval request')
  const req = events.find((e) => e.type === 'approval:add') as Extract<CrewEvent, { type: 'approval:add' }>
  assert.match(req.approval.title, /new\.txt/)
  project.resolveApproval(req.approval.id, 'deny', 'not now')
  await waitFor(() => result !== '', 8000, 'denial result')
  assert.match(result, /denied this action: not now/)
  assert.throws(() => readFileSync(join(ws, 'new.txt')))
  project.dispose()
})

test('models can create a private chat; members get invited and messages route there', async () => {
  const { project, ids, members } = setup(['lam', 'mu'])
  const [l, m] = ids
  let invite = ''
  mock.script('lam', { tools: [{ name: 'create_chat', args: { name: 'security', members: [members[1].handle], topic: 'threat model' } }] }, {
    tools: [{ name: 'send_message', args: { chat: 'security', text: 'Kimi, join me here' } }]
  })
  mock.script('mu', (req) => {
    invite = lastUserText(req.messages)
    return { text: 'seen' }
  })
  project.agent(l)!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => project.messagesOf('security').some((x) => x.kind === 'text'), 8000, 'message in #security')
  await waitFor(() => invite !== '', 8000, 'invite delivered')
  assert.match(invite, /added you to a new chat #security/)
  const chat = project.chat('security')!
  assert.deepEqual(chat.members.sort(), [l, m].sort())
  project.dispose()
})

test('compaction replaces the whole history with a detailed summary', async () => {
  const { project, ids } = setup(['nu'])
  const agent = project.agent(ids[0])!
  mock.script('nu', { text: '[idle] first turn done' })
  agent.deliver({ kind: 'system', text: 'hello' })
  await waitFor(() => agent.state.tokens.requests === 1 && !agent.isRunning)
  let compactReq = ''
  mock.script('nu', (req) => {
    compactReq = lastUserText(req.messages)
    assert.equal(req.body.tool_choice, 'none')
    return { text: '## Summary\nEverything important.' }
  })
  agent.requestCompact('keep the API names')
  await waitFor(() => agent.state.tokens.compactions === 1, 8000, 'compaction')
  assert.match(compactReq, /crewbench-compaction/)
  assert.match(compactReq, /keep the API names/)
  assert.equal(agent.history.length, 1)
  const first = agent.history[0].content[0]
  assert.ok(first.type === 'text' && first.text.includes('Everything important'))
  project.dispose()
})

test('slash commands', async () => {
  const { project, ids, members } = setup(['xi'])
  const res = await project.sendUserMessage('general', `/mode @${members[0].handle} full`)
  assert.equal(res?.ok, true)
  assert.equal(project.member(ids[0])!.permission, 'full')
  const bad = await project.sendUserMessage('general', '/nonsense')
  assert.equal(bad?.ok, false)
  const tokens = await project.sendUserMessage('general', '/tokens')
  assert.match(tokens!.text, /Xi 1/)
  project.dispose()
})

test('run_command: foreground output (UTF-8), timeout, background process', async () => {
  const { project, ids } = setup(['omi'])
  const agentId = ids[0]
  const fg = await project.processes.start({ agentId, command: 'echo привет-crew', cwd: project.workspace, timeoutMs: 30_000, background: false })
  assert.equal(fg.run.status, 'done')
  assert.match(fg.text, /привет-crew/)
  assert.match(fg.text, /exit code 0/)

  const slow = project.shellName() === 'powershell' ? 'Start-Sleep -Seconds 20' : 'sleep 20'
  const t0 = Date.now()
  const to = await project.processes.start({ agentId, command: slow, cwd: project.workspace, timeoutMs: 1500, background: false })
  assert.equal(to.run.status, 'timeout')
  assert.ok(Date.now() - t0 < 10_000, 'timeout must not hang')

  const bgCmd = project.shellName() === 'powershell' ? 'Write-Output started; Start-Sleep -Seconds 30' : 'echo started; sleep 30'
  const bg = await project.processes.start({ agentId, command: bgCmd, cwd: project.workspace, timeoutMs: 1000, background: true })
  assert.match(bg.text, /Started in background with id "(\w+)"/)
  const id = /id "(\w+)"/.exec(bg.text)![1]
  await waitFor(() => (project.processes.output(id) ?? '').includes('started'), 8000, 'bg output')
  assert.equal(project.processes.kill(id), true)
  await waitFor(() => project.processes.get(id)!.status === 'killed', 8000, 'bg killed')
  project.dispose()
})

test('run_command via PowerShell keeps UTF-8 output', { skip: process.platform !== 'win32' }, async () => {
  const { project, ids } = setup(['pi'])
  ;(project as unknown as { library: Library }).library.saveSettings({ shell: 'powershell' })
  project.refreshShell()
  assert.equal(project.shellName(), 'powershell')
  const r = await project.processes.start({ agentId: ids[0], command: 'Write-Output "привет мир"; exit 3', cwd: project.workspace, timeoutMs: 60_000, background: false })
  assert.match(r.text, /привет мир/)
  assert.match(r.text, /exit code 3/)
  project.dispose()
})

test('Anthropic provider: streaming, tool loop, verbatim replay of thinking blocks', async () => {
  const { project, ids } = setup(['claude-mock'], 'anthropic')
  let second: Record<string, unknown> | null = null
  mock.script(
    'claude-mock',
    (req) => {
      assert.equal((req.body.thinking as Record<string, unknown>).type, 'adaptive')
      assert.deepEqual(req.body.cache_control, { type: 'ephemeral' })
      assert.equal(typeof req.body.system, 'string')
      return { reasoning: 'Let me greet the user.', tools: [{ name: 'send_message', args: { chat: 'dm', text: 'Привет из Claude' } }] }
    },
    (req) => {
      second = req.body
      assert.match(lastUserTextAnthropic(req.messages), /Sent to #/)
      return { text: 'All set.' }
    }
  )
  project.postMessage(`dm-${ids[0]}`, 'user', 'hi')
  await waitFor(() => second !== null, 8000, 'second anthropic request')
  const msgs = (second as unknown as { messages: Array<{ role: string; content: Array<Record<string, unknown>> }> }).messages
  const assistant = msgs.find((m) => m.role === 'assistant')!
  assert.equal(assistant.content[0].type, 'thinking')
  assert.equal(assistant.content[0].signature, 'sig-0', 'signature must be replayed unchanged')
  assert.equal(assistant.content[1].type, 'tool_use')
  assert.deepEqual(assistant.content[1].input, { chat: 'dm', text: 'Привет из Claude' })
  const toolResult = msgs[msgs.length - 1].content[0]
  assert.equal(toolResult.type, 'tool_result')
  await waitFor(() => project.messagesOf(`dm-${ids[0]}`).some((m) => m.text === 'Привет из Claude'), 8000, 'dm reply')
  const agent = project.agent(ids[0])!
  await waitFor(() => !agent.isRunning)
  assert.ok(agent.state.tokens.cacheRead > 0, 'cache reads are counted')
  assert.ok(agent.log.some((l) => l.kind === 'thinking' && l.text.includes('greet')), 'thinking streamed into the activity log')
  project.dispose()
})

test('Anthropic-compatible server rejecting cache_control: retried without it', async () => {
  const { project, ids } = setup(['compat-mock'], 'anthropic')
  let retried: Record<string, unknown> | null = null
  mock.script(
    'compat-mock',
    { status: 400, error: 'cache_control: Extra inputs are not permitted' },
    (req) => {
      retried = req.body
      return { text: 'fine' }
    }
  )
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => retried !== null, 8000, 'retry without cache_control')
  assert.equal((retried as unknown as Record<string, unknown>).cache_control, undefined)
  assert.ok((retried as unknown as Record<string, unknown>).thinking, 'other features stay on')
  project.dispose()
})

test('reading outside the workspace asks first; history is repaired after an interrupted tool round', async () => {
  const { project, ids, events } = setup(['rho'])
  const outside = mkdtempSync(join(tmpdir(), 'crewbench-outside-'))
  tmpRoots.push(outside)
  writeFileSync(join(outside, 'secret.txt'), 'top secret')
  let result = ''
  mock.script('rho', { tools: [{ name: 'read_file', args: { path: join(outside, 'secret.txt') } }] }, (req) => {
    result = lastUserText(req.messages)
    return { text: 'ok' }
  })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => events.some((e) => e.type === 'approval:add'), 8000, 'read approval')
  const req = events.find((e) => e.type === 'approval:add') as Extract<CrewEvent, { type: 'approval:add' }>
  project.resolveApproval(req.approval.id, 'deny')
  await waitFor(() => result !== '', 8000, 'denied read')
  assert.doesNotMatch(result, /top secret/)
  project.dispose()

  // An assistant turn with a tool call but no result (app closed mid-round) gets closed on load.
  const { Agent } = await import('../src/main/core/agent')
  const { project: p2, members } = setup(['sigma'])
  const agent = new Agent(p2, members[0], {
    history: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'list_dir', input: {} }] }
    ]
  })
  const last = agent.history[agent.history.length - 1]
  assert.equal(last.role, 'user')
  assert.equal(last.content[0].type, 'tool_result')
  p2.dispose()
})

test('Anthropic-compatible relay: key is trimmed and sent as x-api-key and Bearer', async () => {
  const { project, ids } = setup(['relay-mock'], 'anthropic')
  const lib = (project as unknown as { library: Library }).library
  const prof = lib.get(project.member(ids[0])!.profileId)!
  lib.save({ ...prof }, '  sk-relay-key\n')
  mock.script('relay-mock', { text: 'hi' })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => mock.requests.some((r) => r.model === 'relay-mock'), 8000, 'relay request')
  const h = mock.requests.find((r) => r.model === 'relay-mock')!.headers
  assert.equal(h['x-api-key'], 'sk-relay-key')
  assert.equal(h['authorization'], 'Bearer sk-relay-key')
  project.dispose()
})

test('OpenAI-compatible: "set reasoning_effort to none" error is retried with reasoning_effort "none"', async () => {
  const { project, ids } = setup(['astra-none'])
  let retried: Record<string, unknown> | null = null
  mock.script(
    'astra-none',
    { status: 400, error: "Function tools with reasoning_effort are not supported for gpt-6-astra in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." },
    (req) => {
      retried = req.body
      return { text: 'ok' }
    }
  )
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => retried !== null, 8000, 'retry with none')
  assert.equal((retried as unknown as Record<string, unknown>).reasoning_effort, 'none')
  project.dispose()
})

test('OpenAI Responses API: tools with reasoning effort, streamed summaries, encrypted reasoning replay, usage', async () => {
  const { project, ids } = setup(['astra-resp'], 'openai', { openaiApi: 'responses', effort: 'high' })
  let first: Record<string, unknown> | null = null
  let second: Record<string, unknown> | null = null
  mock.script(
    'astra-resp',
    (req) => {
      first = req.body
      return {
        reasoning: 'Plan the greeting.\n\nThen send it.',
        tools: [{ name: 'send_message', args: { chat: 'dm', text: 'Привет из Responses' } }],
        usage: { prompt: 1200, completion: 80 }
      }
    },
    (req) => {
      second = req.body
      assert.match(lastUserTextResponses(req.messages), /Sent to #/)
      return { text: '[idle] All set.' }
    }
  )
  project.postMessage(`dm-${ids[0]}`, 'user', 'hi')
  await waitFor(() => second !== null, 8000, 'second responses request')
  assert.ok(mock.requests.filter((r) => r.model === 'astra-resp').every((r) => r.url.endsWith('/responses')))

  const b1 = first as unknown as Record<string, unknown>
  assert.equal(b1.messages, undefined)
  assert.equal(typeof b1.instructions, 'string')
  assert.equal(b1.store, false)
  assert.deepEqual(b1.include, ['reasoning.encrypted_content'])
  assert.deepEqual(b1.reasoning, { effort: 'high', summary: 'auto' }, 'tools and reasoning effort go together')
  assert.equal(b1.max_output_tokens, 4000)
  const tool = (b1.tools as Array<Record<string, unknown>>).find((t) => t.name === 'send_message')!
  assert.equal(tool.type, 'function')
  assert.equal(tool.strict, false)
  assert.ok(tool.parameters)

  const input = (second as unknown as { input: Array<Record<string, unknown>> }).input
  const ri = input.findIndex((it) => it.type === 'reasoning')
  const ci = input.findIndex((it) => it.type === 'function_call')
  assert.ok(ri >= 0 && ri < ci, 'reasoning is replayed before its tool call')
  assert.equal(input[ri].encrypted_content, 'enc-astra-resp-0')
  assert.equal(input[ri].id, undefined, 'no item ids with store=false')
  assert.equal(input[ci].name, 'send_message')
  assert.deepEqual(JSON.parse(String(input[ci].arguments)), { chat: 'dm', text: 'Привет из Responses' })
  const out = input.find((it) => it.type === 'function_call_output')!
  assert.equal(out.call_id, input[ci].call_id)

  await waitFor(() => project.messagesOf(`dm-${ids[0]}`).some((m) => m.text === 'Привет из Responses'), 8000, 'dm reply')
  const agent = project.agent(ids[0])!
  await waitFor(() => !agent.isRunning)
  assert.equal(agent.state.tokens.requests, 2)
  assert.equal(agent.state.tokens.cacheRead, 800, 'cached input tokens are counted as cache reads')
  assert.equal(agent.state.tokens.input, 800 + 600, 'input excludes cached tokens')
  assert.equal(agent.state.tokens.output, 80 + 50)
  assert.ok(agent.log.some((l) => l.kind === 'thinking' && l.text === 'Plan the greeting.\n\nThen send it.'), 'summary parts streamed as paragraphs')
  assert.ok(agent.log.some((l) => l.kind === 'tool' && l.name === 'send_message'))
  project.dispose()
})

test('OpenAI Responses API: an unsupported reasoning.summary is dropped, effort stays', async () => {
  const { project, ids } = setup(['resp-nosummary'], 'openai', { openaiApi: 'responses', effort: 'high' })
  let retried: Record<string, unknown> | null = null
  mock.script(
    'resp-nosummary',
    { status: 400, error: "Unsupported parameter: 'reasoning.summary' is not supported with this model." },
    (req) => {
      retried = req.body
      return { text: 'ok' }
    }
  )
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => retried !== null, 8000, 'retry without summary')
  assert.deepEqual((retried as unknown as Record<string, unknown>).reasoning, { effort: 'high' })
  project.dispose()
})

test('OpenAI Responses API: reasoning the server cannot decrypt is dropped from history', async () => {
  const { project, ids } = setup(['resp-enc'], 'openai', { openaiApi: 'responses', effort: 'medium' })
  let third: Record<string, unknown> | null = null
  mock.script(
    'resp-enc',
    { reasoning: 'think', tools: [{ name: 'list_dir', args: {} }] },
    { status: 400, error: 'The encrypted content for item rs_0 could not be verified.' },
    (req) => {
      third = req.body
      return { text: 'done' }
    }
  )
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => third !== null, 8000, 'retry without reasoning items')
  const input = (third as unknown as { input: Array<Record<string, unknown>> }).input
  assert.ok(!input.some((it) => it.type === 'reasoning'))
  assert.ok(input.some((it) => it.type === 'function_call'), 'the tool round itself is kept')
  assert.ok(project.agent(ids[0])!.log.some((l) => l.kind === 'error' && /retrying without them/.test(l.text)))
  project.dispose()
})

test('inline <think> tags are split into reasoning, even when a tag is cut between chunks', async () => {
  const { InlineThinkSplitter, stripInlineThink } = await import('../src/main/providers/openai')
  const src = 'before<think>\nplan A\n</think>\nanswer <b>ok</b><think>tail'
  const got: Array<[string, string]> = []
  const s = new InlineThinkSplitter((k, d) => got.push([k, d]))
  for (const ch of src) s.push(ch)
  s.flush()
  const join = (k: string): string => got.filter(([kk]) => kk === k).map(([, d]) => d).join('')
  assert.equal(join('text'), 'before\nanswer <b>ok</b>')
  assert.equal(join('thinking'), '\nplan A\ntail')
  assert.equal(stripInlineThink('<think>\n!!!!!!!!'), '')
  assert.equal(stripInlineThink('<think>x</think>\nHello'), 'Hello')
})

test('reasoning-only answer (inline <think>) gets a nudge instead of silently going idle', async () => {
  const { project, ids } = setup(['kimi-think'])
  let second: Array<Record<string, unknown>> | null = null
  mock.script(
    'kimi-think',
    { text: '<think>\nNow writing the catalog.\n</think>\n' },
    (req) => {
      second = req.messages
      assert.match(lastUserText(req.messages), /no message and no tool calls/)
      return { tools: [{ name: 'list_dir', args: {} }] }
    },
    { text: 'done' }
  )
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => mock.pending('kimi-think') === 0, 8000, 'three requests')
  const agent = project.agent(ids[0])!
  await waitFor(() => !agent.isRunning)
  assert.ok(!JSON.stringify(second).includes('<think>'), 'inline reasoning is not replayed as text')
  assert.ok(!second!.some((m) => m.role === 'assistant'), 'the reasoning-only turn is left out of the replay')
  assert.ok(agent.log.some((l) => l.kind === 'thinking' && l.text.includes('Now writing the catalog.')))
  assert.ok(agent.log.some((l) => l.kind === 'tool' && l.name === 'list_dir'), 'the model went on to act')
  project.dispose()
})

test('garbage output ("!!!!…") is retried and kept out of the history', async () => {
  const { project, ids } = setup(['kimi-garbage'])
  let retried: Array<Record<string, unknown>> | null = null
  mock.script('kimi-garbage', { text: '<think>\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!' }, (req) => {
    retried = req.messages
    return { text: 'ok, continuing' }
  })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => retried !== null, 8000, 'retry after garbage')
  assert.ok(!retried!.some((m) => m.role === 'assistant'), 'the garbage turn was not added to the history')
  const agent = project.agent(ids[0])!
  await waitFor(() => !agent.isRunning)
  assert.ok(agent.log.some((l) => l.kind === 'error' && /garbage/.test(l.text)))
  assert.ok(!agent.history.some((m) => m.content.some((b) => b.type === 'thinking' && b.thinking.includes('!!!!'))))
  project.dispose()
})

test('a turn that only announces work ("writing it now") gets a reminder; "[idle]" ends the turn quietly', async () => {
  const { project, ids } = setup(['glm-announce'])
  let reminded = ''
  mock.script(
    'glm-announce',
    { text: 'Пишу исправленный ledger.ts:' },
    (req) => {
      reminded = lastUserText(req.messages)
      return { tools: [{ name: 'list_dir', args: {} }] }
    },
    { text: '[idle] waiting for review' }
  )
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  const agent = project.agent(ids[0])!
  await waitFor(() => mock.pending('glm-announce') === 0 && !agent.isRunning, 8000, 'three requests')
  assert.match(reminded, /without calling any tool/)
  assert.ok(agent.log.some((l) => l.kind === 'tool' && l.name === 'list_dir'), 'the model went on to act')
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(agent.state.tokens.requests, 3, '"[idle]" is not nudged')
  project.dispose()
})

test('finish_reason tool_calls without any call (lost by the relay) asks the model to re-issue it', async () => {
  const { project, ids } = setup(['lost-call'])
  let reminded = ''
  mock.script('lost-call', { text: 'Writing the file.', finish: 'tool_calls' }, (req) => {
    reminded = lastUserText(req.messages)
    return { text: '[idle] ok' }
  })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => reminded !== '', 8000, 're-issue notice')
  assert.match(reminded, /did not come through/)
  project.dispose()
})

test('HTTP errors: quota and "model not available" are not retried as rate limits or reported as a bad key', async () => {
  const { classifyHttpError } = await import('../src/main/providers/types')
  assert.equal(classifyHttpError(429, 'Rate limit exceeded, slow down')?.kind, 'rate')
  assert.equal(classifyHttpError(429, 'You exceeded your current quota (insufficient_quota)')?.kind, 'quota')
  assert.equal(classifyHttpError(402, 'Budget pool quota has been exhausted.')?.kind, 'quota')
  assert.equal(classifyHttpError(403, 'This model isn’t available at this time.')?.kind, 'unavailable')
  assert.equal(classifyHttpError(403, 'Invalid API key')?.kind, 'auth')
  assert.equal(classifyHttpError(401, 'whatever')?.kind, 'auth')
  assert.equal(classifyHttpError(500, 'boom'), null)

  const { project, ids } = setup(['quota-429'])
  mock.script('quota-429', { status: 429, error: 'Insufficient balance, please top up' })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  const agent = project.agent(ids[0])!
  await waitFor(() => agent.state.activity === 'error', 8000, 'quota error')
  assert.match(agent.state.activityDetail ?? '', /Insufficient balance/, 'the server message is shown')
  assert.equal(mock.requests.filter((r) => r.model === 'quota-429').length, 1, 'no retries')
  project.dispose()
})

test('a plain 429 is retried and the server message is logged once', async () => {
  const { project, ids } = setup(['rate-429'])
  mock.script('rate-429', { status: 429, error: 'Too many concurrent requests for booster/claude' }, { text: '[idle] ok' })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  const agent = project.agent(ids[0])!
  await waitFor(() => mock.pending('rate-429') === 0 && !agent.isRunning, 8000, 'retry after 429')
  assert.equal(agent.log.filter((l) => l.kind === 'error' && /Too many concurrent requests/.test(l.text)).length, 1)
  project.dispose()
})

test('a user message interrupts a long model request (no tool started) and is answered right away', async () => {
  const { project, ids } = setup(['slow-think'])
  let retried = ''
  mock.script('slow-think', { reasoning: 'thinking for a very long time', text: 'late', delayMs: 4000 }, (req) => {
    retried = lastUserText(req.messages)
    return { tools: [{ name: 'send_message', args: { chat: 'dm', text: 'Тут!' } }] }
  })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  await waitFor(() => mock.requests.some((r) => r.model === 'slow-think'), 8000, 'first request in flight')
  const started = Date.now()
  project.postMessage(`dm-${ids[0]}`, 'user', 'Але, жив?')
  await waitFor(() => project.messagesOf(`dm-${ids[0]}`).some((m) => m.text === 'Тут!'), 3000, 'reply without waiting for the slow request')
  assert.ok(Date.now() - started < 3000)
  assert.match(retried, /Але, жив\?/)
  assert.match(retried, /go/, 'what was pending before is still there')
  const agent = project.agent(ids[0])!
  await waitFor(() => !agent.isRunning)
  assert.ok(!agent.history.some((m) => m.role === 'assistant' && m.content.some((b) => b.type === 'text' && b.text === 'late')), 'the interrupted answer never entered the history')
  project.dispose()
})

test('a team-wide user message is settled by one teammate answering; the others are not forced to reply', async () => {
  const { project, ids } = setup(['team-a', 'team-b'])
  mock.script('team-a', (req) => {
    assert.match(lastUserText(req.messages), /to the whole team/)
    return { tools: [{ name: 'send_message', args: { chat: 'general', text: 'Готово, сервер поднят' } }] }
  })
  mock.script('team-b', { text: '[idle] team-a answered', delayMs: 400 })
  project.postMessage('general', 'user', 'Кто-нибудь поднимет сервер?')
  const b = project.agent(ids[1])!
  await waitFor(() => chatTexts(project, 'general').some((t) => t.includes('сервер поднят')), 8000, 'team-a answer')
  await waitFor(() => !b.isRunning && !project.agent(ids[0])!.isRunning, 8000, 'both idle')
  await new Promise((r) => setTimeout(r, 300))
  const bReqs = mock.requests.filter((r) => r.model === 'team-b')
  assert.ok(!bReqs.some((r) => /have not replied/.test(JSON.stringify(r.body.messages))), 'team-b got no "reply required" reminder')
  assert.equal(chatTexts(project, 'general').filter((t) => t.startsWith(ids[1])).length, 0, 'team-b stayed quiet')
  project.dispose()
})

test('inbox: the user comes first even if teammates wrote earlier; a message to someone else is not "reply required"', async () => {
  const { project, ids } = setup(['ord-a', 'ord-b'])
  const [a, b] = ids
  let seen = ''
  mock.script('ord-b', (req) => {
    seen = lastUserText(req.messages)
    return { text: '[idle] ok' }
  })
  project.postMessage('general', a, 'teammate chatter first')
  project.postMessage(`dm-${b}`, 'user', 'direct question to b')
  await waitFor(() => seen !== '', 8000, 'ord-b woke')
  assert.ok(seen.indexOf('direct question to b') < seen.indexOf('teammate chatter first'), 'user message listed first')

  let other = ''
  mock.script('ord-a', (req) => {
    other = lastUserText(req.messages)
    return { text: '[idle] ok' }
  })
  mock.script('ord-b', { text: '[idle] ok' })
  const handleB = project.member(b)!.handle
  project.postMessage('general', 'user', `@${handleB} check the build`)
  await waitFor(() => other !== '', 8000, 'ord-a sees the message for b')
  assert.match(other, /check the build/)
  assert.doesNotMatch(other, /\[FROM THE USER/)
  project.dispose()
})

test('agents with an older frozen prompt get the new working rules once as a notice', async () => {
  const { Agent } = await import('../src/main/core/agent')
  const { project, members } = setup(['rules-old'])
  const old = new Agent(project, members[0], { system: 'old prompt', history: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })
  assert.ok(old.inbox.some((i) => i.kind === 'system' && /working rules/.test(i.text)))
  assert.equal(old.persisted().rulesVersion, (await import('../src/main/core/prompt')).RULES_VERSION)
  const again = new Agent(project, members[0], old.persisted())
  assert.equal(again.inbox.filter((i) => i.kind === 'system' && /working rules/.test(i.text)).length, 1, 'not added twice')
  project.dispose()
})

test('fs tools: Git Bash paths, CRLF-preserving edits, backslash globs, offset past the end', async () => {
  const { resolvePath } = await import('../src/main/tools/fs')
  const { getTool } = await import('../src/main/tools')
  const { project, ids, ws } = setup(['fs-tools'])
  if (process.platform === 'win32') {
    const bs = String.fromCharCode(92)
    assert.equal(resolvePath(ws, '/c/Users/x/file.txt'), ['C:', 'Users', 'x', 'file.txt'].join(bs))
    assert.equal(resolvePath(ws, '/d'), 'D:' + bs)
  }
  const agent = project.agent(ids[0])!
  const ctx = { project, agent, signal: new AbortController().signal }
  mkdirSync(join(ws, 'src'), { recursive: true })
  writeFileSync(join(ws, 'src', 'a.ts'), 'line one\r\nline two\r\n')
  await getTool('read_file')!.run({ path: 'src/a.ts' }, ctx)
  const edit = await getTool('edit_file')!.run({ path: 'src/a.ts', old_string: 'line two', new_string: 'line 2a\nline 2b' }, ctx)
  assert.ok(!edit.isError, edit.content)
  assert.equal(readFileSync(join(ws, 'src', 'a.ts'), 'utf8'), 'line one\r\nline 2a\r\nline 2b\r\n', 'no bare LF in a CRLF file')
  const glob = await getTool('glob')!.run({ pattern: ['src', '**', '*.ts'].join(String.fromCharCode(92)) }, ctx)
  assert.match(glob.content, /src\/a\.ts/)
  const past = await getTool('read_file')!.run({ path: 'src/a.ts', offset: 99 }, ctx)
  assert.ok(past.isError)
  assert.match(past.content, /past the end/)
  project.dispose()
})

test('empty turns are not replayed as "(no output)"; a model echoing it is treated as empty and never posted', async () => {
  const { toOpenAIMessages } = await import('../src/main/providers/openai')
  const { toResponsesInput } = await import('../src/main/providers/openaiResponses')
  const { toAnthropicMessages } = await import('../src/main/providers/anthropic')
  const history = [
    { role: 'user' as const, content: [{ type: 'text' as const, text: 'go' }] },
    { role: 'assistant' as const, content: [] },
    { role: 'user' as const, content: [{ type: 'text' as const, text: 'notice' }] },
    { role: 'assistant' as const, content: [{ type: 'text' as const, text: '(no output)</tool_call>' }] },
    { role: 'user' as const, content: [{ type: 'text' as const, text: 'again' }] }
  ]
  const openai = toOpenAIMessages('sys', history) as Array<{ role: string }>
  const responses = toResponsesInput(history) as Array<{ role?: string }>
  const anthropic = toAnthropicMessages(history) as Array<{ role: string }>
  for (const out of [openai, responses, anthropic]) {
    const s = JSON.stringify(out)
    assert.doesNotMatch(s, /no output/)
    assert.match(s, /go/)
    assert.match(s, /again/)
    assert.ok(!out.some((m) => m.role === 'assistant'), 'empty turns are dropped')
  }
  // Chat Completions and Anthropic want alternating roles: the user turns merge into one.
  assert.deepEqual(openai.map((m) => m.role), ['system', 'user'])
  assert.deepEqual(anthropic.map((m) => m.role), ['user'])

  const { project, ids } = setup(['ds-echo'])
  mock.script('ds-echo', { text: '(no output)' }, { text: '(no output)' }, { text: '(no output)' }, { text: '(no output)' })
  project.postMessage(`dm-${ids[0]}`, 'user', 'Але?')
  const agent = project.agent(ids[0])!
  await waitFor(() => mock.requests.filter((r) => r.model === 'ds-echo').length >= 2 && !agent.isRunning, 8000, 'echo turns')
  assert.ok(!chatTexts(project, `dm-${ids[0]}`).some((t) => t.includes('no output')), '"(no output)" is never posted')
  const replay = JSON.stringify(mock.requests.filter((r) => r.model === 'ds-echo').pop()!.body.messages)
  assert.doesNotMatch(replay, /no output/)
  project.dispose()
})

test('tool calls a relay hands back as text are recovered (only for offered tools)', async () => {
  const { parseTextToolCalls } = await import('../src/main/providers/textTools')
  const names = ['send_message', 'read_file']
  const a = parseTextToolCalls('<name>send_message</name>\n<arguments>{"chat": "general", "text": "Ку-Ку!"}</arguments>', names)!
  assert.deepEqual(a.calls, [{ name: 'send_message', input: { chat: 'general', text: 'Ку-Ку!' } }])
  assert.equal(a.text, '')
  const b = parseTextToolCalls('Reading now.\n<tool_call>{"name": "read_file", "arguments": {"path": "a.ts"}}</tool_call>', names)!
  assert.deepEqual(b.calls, [{ name: 'read_file', input: { path: 'a.ts' } }])
  assert.equal(b.text, 'Reading now.')
  assert.equal(parseTextToolCalls('Use <name>rm_rf</name><arguments>{}</arguments> carefully', names), null, 'unknown tools stay text')
  assert.equal(parseTextToolCalls('plain answer', names), null)
  assert.ok(parseTextToolCalls('<name>read_file</name><arguments>{oops</arguments>', names)!.calls[0].inputError)

  for (const openaiApi of ['chat', 'responses'] as const) {
    const model = `relay-text-${openaiApi}`
    const { project, ids } = setup([model], 'openai', { openaiApi })
    mock.script(model, { text: '<name>send_message</name>\n<arguments>{"chat": "dm", "text": "Ку-Ку! 👋"}</arguments>' }, { text: '[idle] ok' })
    project.postMessage(`dm-${ids[0]}`, 'user', 'Ку-Ку')
    await waitFor(() => project.messagesOf(`dm-${ids[0]}`).some((m) => m.text === 'Ку-Ку! 👋'), 8000, `${openaiApi}: recovered send_message`)
    const agent = project.agent(ids[0])!
    await waitFor(() => !agent.isRunning)
    assert.ok(!chatTexts(project, `dm-${ids[0]}`).some((t) => t.includes('<name>')), `${openaiApi}: raw markup never reaches the chat`)
    project.dispose()
  }
})

test('after send_message the model is told the message is delivered and how to end its turn', async () => {
  const { buildSystemPrompt } = await import('../src/main/core/prompt')
  const { project, ids, members } = setup(['ender'])
  let result = ''
  mock.script('ender', { tools: [{ name: 'send_message', args: { chat: 'general', text: 'Ку-Ку!' } }] }, (req) => {
    result = lastUserText(req.messages)
    return { text: '[idle] answered the user' }
  })
  project.postMessage('general', 'user', 'Але?')
  await waitFor(() => result !== '', 8000, 'tool result seen')
  assert.match(result, /no need to send it again/)
  assert.match(result, /\[idle\]/)
  const prompt = buildSystemPrompt({ self: members[0], team: members, userName: 'Max', projectName: 'P', workspace: '.', shellName: 'bash', permission: 'auto' })
  assert.match(prompt, /How a turn ends/)
  assert.match(prompt, /never send the same message again/)
  assert.equal(chatTexts(project, 'general').filter((t) => t.startsWith(ids[0])).length, 1)
  project.dispose()
})

test('a validation error shows which request fields the server rejected', async () => {
  const { project, ids } = setup(['strict-gw'])
  mock.script('strict-gw', { status: 400, error: 'Неверные поля запроса.', errorDetails: [{ path: '', message: "Unrecognized key(s) in object: 'tools'" }] })
  project.agent(ids[0])!.deliver({ kind: 'system', text: 'go' })
  const agent = project.agent(ids[0])!
  await waitFor(() => agent.state.activity === 'error', 8000, 'error shown')
  assert.match(agent.state.activityDetail ?? '', /Unrecognized key\(s\) in object: 'tools'/)
  project.dispose()
})
