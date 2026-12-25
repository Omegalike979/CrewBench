import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMemory, MEMORY_ARCHIVE_BYTES, MEMORY_ARCHIVE_ENTRIES, MEMORY_NOTE_LIMIT, MEMORY_READ_LIMIT } from '../src/main/core/agentMemory'
import type { Msg } from '../src/main/providers/types'

function withMemory(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'crewbench-memory-'))
  try { fn(root) } finally { rmSync(root, { recursive: true, force: true }) }
}

const message = (text: string): Msg => ({ role: 'user', content: [{ type: 'text', text }] })

test('private memory survives restart, supports UTF-8 paging and is isolated by project/member', () => withMemory((root) => {
  const first = new AgentMemory(join(root, 'project-a', 'model-a'))
  const otherModel = new AgentMemory(join(root, 'project-a', 'model-b'))
  const otherProject = new AgentMemory(join(root, 'project-b', 'model-a'))
  first.write('Решение: хранить суммы в копейках.')
  first.remember([message('Обязательное требование: никакого floating point.')])
  const restarted = new AgentMemory(first.root)
  assert.match(restarted.read(), /копейках/)
  assert.match(restarted.read(), /floating point/)
  assert.match(restarted.read(15, 10), /characters 15–25/)
  assert.match(restarted.search('FLOATING POINT'), /floating point/)
  assert.match(otherModel.read(), /No saved memory/)
  assert.match(otherProject.read(), /No saved memory/)
  assert.equal(readFileSync(join(first.root, 'notes.md'), 'utf8'), 'Решение: хранить суммы в копейках.')
}))

test('changed snapshots archive old details, unchanged snapshots are not duplicated', () => withMemory((root) => {
  const memory = new AgentMemory(root)
  memory.remember([message('Historic decision cobalt-wallet')])
  memory.remember([message('New current task')])
  const once = readFileSync(join(root, 'archive.jsonl'), 'utf8')
  memory.remember([message('New current task')])
  assert.equal(readFileSync(join(root, 'archive.jsonl'), 'utf8'), once)
  new AgentMemory(root).remember([message('New current task')])
  assert.equal(readFileSync(join(root, 'archive.jsonl'), 'utf8'), once)
  assert.doesNotMatch(memory.read(), /cobalt-wallet/)
  assert.match(memory.search('cobalt-wallet'), /archive.*\n.*cobalt-wallet/s)
}))

test('notes, read/search results, archive count and archive bytes have bounded sizes', () => withMemory((root) => {
  const memory = new AgentMemory(root)
  assert.throws(() => memory.write('x'.repeat(MEMORY_NOTE_LIMIT + 1)), /exceed/)
  memory.write('x'.repeat(MEMORY_NOTE_LIMIT))
  assert.ok(memory.read(0, Number.MAX_SAFE_INTEGER).length < MEMORY_READ_LIMIT + 250)
  assert.ok(memory.search('x', Number.MAX_SAFE_INTEGER).length <= MEMORY_READ_LIMIT)
  for (let i = 0; i < MEMORY_ARCHIVE_ENTRIES + 10; i++) memory.remember([message(`Task ${i}`)])
  const entries = readFileSync(join(root, 'archive.jsonl'), 'utf8').trim().split('\n')
  assert.equal(entries.length, MEMORY_ARCHIVE_ENTRIES)
  memory.remember([message('large block ' + 'a'.repeat(MEMORY_ARCHIVE_BYTES + 100))])
  memory.remember([message('after the large snapshot')])
  assert.ok(statSync(join(root, 'archive.jsonl')).size <= MEMORY_ARCHIVE_BYTES)
  assert.match(memory.search('after the large snapshot'), /after the large snapshot/)
  assert.match(memory.read(MEMORY_NOTE_LIMIT, 500), /after the large snapshot/)
}))

test('local synopsis keeps durable notes and user requirements ahead of routine text', () => withMemory((root) => {
  const memory = new AgentMemory(root)
  assert.equal(memory.synopsis(200), '')
  memory.write('Never round money with floating point.')
  memory.remember([
    message('[FROM THE USER - reply required]: Use integer minor units.'),
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'Unnecessary reasoning'.repeat(500) }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Missing ledger table', is_error: true }] }
  ])
  const synopsis = memory.synopsis(500)
  assert.ok(synopsis.length <= 500)
  assert.match(synopsis, /integer minor units/)
  assert.match(synopsis, /Missing ledger table/)
  assert.match(synopsis, /memory_read or memory_search/)
  assert.doesNotMatch(synopsis, /Unnecessary reasoning/)
  assert.equal(memory.synopsis(0), '')
}))

test('local synopsis extracts actions from compact crew_tool calls and native tool calls', () => withMemory((root) => {
  const memory = new AgentMemory(root)
  memory.remember([
    { role: 'assistant', content: [
      { type: 'tool_use', id: 'wrapped', name: 'crew_tool', input: { name: 'write_file', input: { path: 'src/ledger.ts', content: 'large content is not part of the action hint' } } },
      { type: 'tool_use', id: 'native', name: 'run_command', input: { command: 'npm test' } },
      { type: 'tool_use', id: 'malformed', name: 'crew_tool', input: { name: 'edit_file', input: null } }
    ] }
  ])
  const synopsis = memory.synopsis(500)
  assert.match(synopsis, /Recent action: write_file src\/ledger\.ts/)
  assert.match(synopsis, /Recent action: run_command npm test/)
  assert.doesNotMatch(synopsis, /large content/)
}))
