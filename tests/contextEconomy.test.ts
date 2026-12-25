import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ContextEconomyConfig, MemberConfig } from '../src/shared/types'
import { CONTEXT_ECONOMY_FOCUSES, CONTEXT_ECONOMY_LEVELS } from '../src/shared/contextEconomy'
import { budgetHistory, economySystem, economyToolSpecs, rebuildEconomyEpoch } from '../src/main/core/contextEconomy'
import type { Block, Msg } from '../src/main/providers/types'
import type { PromptInput } from '../src/main/core/prompt'
import { toAnthropicMessages } from '../src/main/providers/anthropic'
import { estimateEconomyTokens } from '../src/main/core/contextEconomy'

const member: MemberConfig = {
  agentId: 'agent-1', profileId: 'profile-1', name: 'Agent 1', handle: 'Agent1',
  color: '#888', permission: 'auto', dnd: false, paused: false, joinedAt: 0
}
const prompt: PromptInput = {
  self: member, team: [member], userName: 'Max', projectName: 'CrewBench',
  workspace: 'C:\\Projects\\CrewBench-workspace', shellName: 'powershell', permission: 'auto'
}
const REQUEST = '[FROM THE USER - reply required] Preserve billing API; finish the security fix.'

function fixture(): Msg[] {
  return [
    ...Array.from({ length: 40 }, (_, index): Msg => ({
      role: index % 2 ? 'assistant' : 'user',
      content: [{ type: 'text', text: `Old chatter ${index}: ${'obsolete details '.repeat(700)}` }],
      ...(index % 2 ? { anthropicRaw: [{ type: 'text', text: 'old raw' }], reasoning: 'obsolete thinking' } : {})
    })),
    { role: 'user', content: [{ type: 'text', text: REQUEST }] },
    { role: 'assistant', content: [
      { type: 'thinking', thinking: 'old reasoning'.repeat(500) },
      { type: 'tool_use', id: 'read-1', name: 'crew_tool', input: { name: 'read_file', input: { path: 'billing.ts', limit: 20 } } },
      { type: 'tool_use', id: 'test-1', name: 'crew_tool', input: { name: 'run_command', input: { command: 'npm test' } } }
    ], anthropicRaw: [{ type: 'thinking', thinking: 'old reasoning', signature: 'prefix-bound' }], openaiItems: [{ encrypted_content: 'prefix-bound' }] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'read-1', content: 'File contents\n'.repeat(10000) },
      { type: 'tool_result', tool_use_id: 'test-1', content: 'Tests passed\n'.repeat(10000) }
    ] }
  ]
}

function allText(history: Msg[]): string {
  return history.flatMap((m) => m.content.filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text').map((b) => b.text)).join('\n')
}

function assertToolPairs(history: Msg[]): void {
  const used = new Set<string>()
  const results = new Set<string>()
  for (let i = 0; i < history.length; i++) {
    for (const b of history[i].content) {
      if (b.type === 'tool_use') {
        used.add(b.id)
        assert.ok(history[i + 1]?.content.some((r) => r.type === 'tool_result' && r.tool_use_id === b.id), `call ${b.id} needs its following result`)
      }
      if (b.type === 'tool_result') results.add(b.tool_use_id)
    }
  }
  assert.deepEqual([...used].sort(), [...results].sort())
}

for (const level of CONTEXT_ECONOMY_LEVELS) for (const focus of CONTEXT_ECONOMY_FOCUSES) {
  test(`context economy: ${level.id}/${focus.id} fits the whole request and preserves current work`, () => {
    const config: ContextEconomyConfig = { enabled: true, level: level.id, focus: focus.id }
    const history = fixture()
    const before = JSON.stringify(history)
    const system = economySystem(prompt, config)
    const tools = economyToolSpecs(config)
    const result = budgetHistory({ history, system, tools, config, contextWindow: 200000, maxOutputTokens: 32000, memory: 'The billing API is fixed; finish security.' })
    assert.ok(result.inputTokens + result.maxTokens <= level.maxTokens)
    assert.ok(result.maxTokens > 0)
    assert.ok(result.trimmed)
    assert.ok(allText(result.history).includes(REQUEST), 'keep the latest user requirements verbatim when they fit')
    assertToolPairs(result.history)
    assert.ok(result.history.every((m) => !m.anthropicRaw && !m.openaiItems && !m.reasoning))
    assert.equal(JSON.stringify(history), before, 'offline budgeting must not mutate the source archive')
    assert.equal(tools.length, 1)
    assert.equal(tools[0].name, 'crew_tool')
    assert.match(system, /memory_write\(content\)/)
  })
}

test('context economy: fitting history retains exact provider reasoning and cache prefix', () => {
  const config: ContextEconomyConfig = { enabled: true, level: 'low', focus: 'standard' }
  const history: Msg[] = [
    { role: 'user', content: [{ type: 'text', text: 'Work on the API.' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Done.' }],
      anthropicRaw: [{ type: 'thinking', thinking: 'signed content', signature: 'keep-exact' }, { type: 'text', text: 'Done.' }],
      reasoning: 'replay me', openaiItems: [{ type: 'reasoning', encrypted_content: 'keep-exact' }] }
  ]
  const result = budgetHistory({ history, system: economySystem(prompt, config), tools: economyToolSpecs(config), config, contextWindow: 200000, maxOutputTokens: 32000, memory: 'Do not inject this on every request.' })
  assert.equal(result.trimmed, false)
  assert.deepEqual(result.history, history)
  assert.equal(result.history, history)
})

test('context economy: messages focus proactively clips old chatter, preserving the new request', () => {
  const history: Msg[] = [
    { role: 'user', content: [{ type: 'text', text: 'old '.repeat(1000) }] },
    { role: 'assistant', content: [{ type: 'text', text: 'old response '.repeat(1000) }] },
    { role: 'user', content: [{ type: 'text', text: REQUEST }] }
  ]
  const run = (focus: ContextEconomyConfig['focus']) => {
    const config: ContextEconomyConfig = { enabled: true, level: 'low', focus }
    return budgetHistory({ history, system: economySystem(prompt, config), tools: economyToolSpecs(config), config, contextWindow: 200000, maxOutputTokens: 32000 })
  }
  assert.equal(run('standard').trimmed, false)
  const result = run('messages')
  assert.ok(result.trimmed)
  assert.ok(allText(result.history).length < allText(history).length)
  assert.ok(allText(result.history).includes(REQUEST))
})

test('context economy: tools and system priorities reduce their respective payloads', () => {
  const standard: ContextEconomyConfig = { enabled: true, level: 'low', focus: 'standard' }
  assert.ok(economySystem(prompt, { ...standard, focus: 'system' }).length < economySystem(prompt, standard).length)
  const run = (focus: ContextEconomyConfig['focus']) => {
    const config = { ...standard, focus }
    return budgetHistory({ history: fixture(), system: economySystem(prompt, config), tools: economyToolSpecs(config), config, contextWindow: 200000, maxOutputTokens: 32000 })
  }
  const toolChars = (history: Msg[]) => history.flatMap((m) => m.content).reduce((n, b) => n + (b.type === 'text' && b.text.startsWith('[Tool result') ? b.text.length : 0), 0)
  assert.ok(toolChars(run('tools').history) < toolChars(run('standard').history))
})

test('context economy: extreme bounds a huge Unicode request and completed argument payload', () => {
  const config: ContextEconomyConfig = { enabled: true, level: 'extreme', focus: 'standard' }
  const history: Msg[] = [
    { role: 'user', content: [{ type: 'text', text: '[FROM THE USER] 修复错误 Пожалуйста сохрани всё важное. '.repeat(1000) }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'large', name: 'crew_tool', input: { name: 'write_file', input: { path: 'large.txt', content: '内容'.repeat(50000) } } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'large', content: 'Создано 内容'.repeat(10000) }] }
  ]
  const result = budgetHistory({ history, system: economySystem(prompt, config), tools: economyToolSpecs(config), config, contextWindow: 200000, maxOutputTokens: 32000 })
  assert.ok(result.inputTokens + result.maxTokens <= 1000)
  assertToolPairs(result.history)
  assert.ok(allText(result.history).includes('FROM THE USER'))
})

test('context economy: current parallel receipts are removed together if metadata alone overflows', () => {
  const config: ContextEconomyConfig = { enabled: true, level: 'extreme', focus: 'standard' }
  const uses: Extract<Block, { type: 'tool_use' }>[] = Array.from({ length: 50 }, (_, i) => ({ type: 'tool_use', id: `parallel-${i}`, name: 'crew_tool', input: { name: 'team_status', input: {} } }))
  const history: Msg[] = [
    { role: 'user', content: [{ type: 'text', text: REQUEST }] },
    { role: 'assistant', content: uses },
    { role: 'user', content: uses.map((b) => ({ type: 'tool_result', tool_use_id: b.id, content: 'Done.' })) }
  ]
  const result = budgetHistory({ history, system: economySystem(prompt, config), tools: economyToolSpecs(config), config, contextWindow: 200000, maxOutputTokens: 32000 })
  assert.ok(result.inputTokens + result.maxTokens <= 1000)
  assertToolPairs(result.history)
  assert.ok(allText(result.history).includes(REQUEST))
  assert.match(allText(result.history), /completed|Completed|do not rerun/)
})

test('context economy: new epochs keep completed outcomes without unsigned Claude tool rounds', () => {
  const source: Msg[] = [
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'private' }, { type: 'tool_use', id: 'w1', name: 'crew_tool', input: { name: 'write_file', input: { path: 'done.ts', content: 'export const done = true' } } }], anthropicRaw: [{ type: 'thinking', thinking: 'private', signature: 'old-prefix' }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'Created done.ts successfully.' }] }
  ]
  const result = rebuildEconomyEpoch(source)
  assert.match(allText(result), /Completed write_file/)
  assert.match(allText(result), /Created done.ts successfully/)
  assert.match(allText(result), /do not rerun/)
  assert.ok(result.every((m) => !m.anthropicRaw && !m.openaiItems && m.content.every((b) => b.type === 'text')))
})

test('context economy: extreme fixed prompt is bounded with unusually long project metadata', () => {
  const config: ContextEconomyConfig = { enabled: true, level: 'extreme', focus: 'standard' }
  const long = 'Название'.repeat(1000)
  const context = { ...prompt, self: { ...member, handle: long }, userName: long, projectName: long, workspace: long, team: Array.from({ length: 100 }, () => ({ ...member, name: long, handle: long })) }
  const result = budgetHistory({ history: [{ role: 'user', content: [{ type: 'text', text: REQUEST }] }], system: economySystem(context, config), tools: economyToolSpecs(config), config, contextWindow: 100000, maxOutputTokens: 4000 })
  assert.ok(result.inputTokens + result.maxTokens <= 1000)
})

test('context economy: provider replay estimation does not charge UI copies of signed thinking twice', () => {
  const config: ContextEconomyConfig = { enabled: true, level: 'low', focus: 'standard' }
  const system = economySystem(prompt, config)
  const tools = economyToolSpecs(config)
  const history: Msg[] = [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'signed'.repeat(6000) }, { type: 'text', text: 'Done.' }], anthropicRaw: [{ type: 'thinking', thinking: 'signed'.repeat(6000), signature: 'valid' }, { type: 'text', text: 'Done.' }] }]
  const result = budgetHistory({ history, system, tools, config, provider: 'anthropic', contextWindow: 200000, maxOutputTokens: 4000 })
  assert.equal(result.trimmed, false)
  assert.equal(result.inputTokens, estimateEconomyTokens(JSON.stringify({ system, tools })) + 32 + estimateEconomyTokens(JSON.stringify(toAnthropicMessages(history))))
})
