import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Block, Msg } from '../providers/types'
import { readJsonSync, writeJsonSync } from '../store/persist'

export const MEMORY_NOTE_LIMIT = 100_000
export const MEMORY_READ_LIMIT = 20_000
export const MEMORY_ARCHIVE_BYTES = 5 * 1024 * 1024
export const MEMORY_ARCHIVE_ENTRIES = 100

interface Snapshot {
  version: 1
  ts: number
  hash: string
  history: Msg[]
  truncated?: boolean
}

function bounded(value: number | undefined, fallback: number, max: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(max, Math.floor(value!))) : fallback
}

function textFile(path: string): string {
  if (!existsSync(path)) return ''
  return readFileSync(path, 'utf8')
}

function blockText(block: Block): string {
  if (block.type === 'text') return block.text
  if (block.type === 'thinking') return ''
  if (block.type === 'tool_use') return `[tool ${block.name} ${block.id}] ${JSON.stringify(block.input)}`
  return `[${block.is_error ? 'tool error' : 'tool result'} ${block.tool_use_id}] ${block.content}`
}

function transcript(snapshot: Snapshot): string {
  return snapshot.history.map((msg) => `[${msg.role}]\n${msg.content.map(blockText).filter(Boolean).join('\n')}`).join('\n\n')
}

/**
 * Local recovery memory scoped to one project and member. Paths are fixed; tool arguments never
 * select a file or a directory. Keeping a snapshot is a disk operation, never a model request.
 */
export class AgentMemory {
  private readonly notesPath: string
  private readonly snapshotPath: string
  private readonly archivePath: string
  private rememberedHash: string | undefined

  constructor(readonly root: string) {
    this.notesPath = join(root, 'notes.md')
    this.snapshotPath = join(root, 'snapshot.json')
    this.archivePath = join(root, 'archive.jsonl')
  }

  write(content: string): void {
    if (content.length > MEMORY_NOTE_LIMIT) throw new RangeError(`Memory notes exceed ${MEMORY_NOTE_LIMIT} characters. Keep only durable facts and decisions.`)
    mkdirSync(this.root, { recursive: true })
    const tmp = `${this.notesPath}.${process.pid}.tmp`
    writeFileSync(tmp, content, 'utf8')
    renameSync(tmp, this.notesPath)
  }

  /** Replace the current snapshot and retain bounded older snapshots for explicit recovery. */
  remember(history: Msg[]): void {
    const serialized = JSON.stringify(history)
    const hash = createHash('sha256').update(serialized).digest('hex')
    if (this.rememberedHash === hash) return
    const previous = this.latest()
    if (previous?.hash === hash) {
      this.rememberedHash = hash
      return
    }
    if (previous?.history.length) this.archive(previous)
    writeJsonSync(this.snapshotPath, { version: 1, ts: Date.now(), hash, history } satisfies Snapshot)
    this.rememberedHash = hash
  }

  /** Read notes and the latest full snapshot. Offset and limit are characters, not tokens. */
  read(offset = 0, limit = 6000): string {
    const start = bounded(offset, 0, Number.MAX_SAFE_INTEGER)
    const size = bounded(limit, 6000, MEMORY_READ_LIMIT)
    const text = this.currentText()
    if (!text) return 'No saved memory yet. Use memory_write to keep durable facts.'
    if (start >= text.length) return `End of memory (${text.length} characters).`
    const end = Math.min(text.length, start + size)
    return `Memory characters ${start}–${end} of ${text.length}:\n${text.slice(start, end)}${end < text.length ? `\n[More: memory_read offset=${end}; memory_search can find older archived details.]` : ''}`
  }

  /** Literal, case-insensitive search through notes, the latest snapshot and bounded archives. */
  search(query: string, limit = 6000): string {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle) return 'Provide a non-empty query.'
    const size = bounded(limit, 6000, MEMORY_READ_LIMIT)
    const sources: Array<{ label: string; text: string }> = []
    const notes = textFile(this.notesPath)
    if (notes) sources.push({ label: 'notes.md', text: notes })
    const latest = this.latest()
    if (latest) sources.push({ label: 'latest snapshot', text: transcript(latest) })
    const archive = this.archives()
    for (let i = archive.length - 1; i >= 0; i--) {
      const snapshot = archive[i]
      sources.push({ label: `archive ${new Date(snapshot.ts).toISOString()}${snapshot.truncated ? ' (partial)' : ''}`, text: transcript(snapshot) })
    }
    const hits: string[] = []
    const seen = new Set<string>()
    let used = 0
    let found = false
    for (const source of sources) {
      const lower = source.text.toLocaleLowerCase()
      let at = lower.indexOf(needle)
      while (at >= 0) {
        found = true
        const begin = Math.max(0, at - 180)
        const end = Math.min(source.text.length, at + needle.length + 350)
        const excerpt = source.text.slice(begin, end)
        if (!seen.has(excerpt)) {
          seen.add(excerpt)
          const hit = `[${source.label}]\n${begin ? '…' : ''}${excerpt}${end < source.text.length ? '…' : ''}`
          const remaining = size - used
          if (remaining <= 0) return hits.join('\n\n')
          hits.push(hit.slice(0, remaining))
          used += Math.min(hit.length, remaining) + 2
          if (used >= size) return hits.join('\n\n')
        }
        at = lower.indexOf(needle, end)
      }
    }
    return found ? hits.join('\n\n') : `No saved memory matches ${JSON.stringify(query)}.`
  }

  /** A cheap bounded hint, with user instructions and recent errors ahead of routine output. */
  synopsis(maxChars: number): string {
    const size = bounded(maxChars, 0, MEMORY_READ_LIMIT)
    if (!size) return ''
    const notes = textFile(this.notesPath)
    const latest = this.latest()
    if (!notes && !latest?.history.length) return ''
    const lines: Array<{ text: string; rank: number; order: number }> = []
    let order = 0
    if (notes.trim()) lines.push({ text: `Saved notes: ${notes.trim()}`, rank: 0, order: order++ })
    const recent = latest?.history.slice(-24) ?? []
    for (let i = recent.length - 1; i >= 0; i--) {
      const msg = recent[i]
      for (const block of msg.content) {
        if (block.type === 'tool_result' && block.is_error) {
          lines.push({ text: `Recent tool error: ${block.content}`, rank: 1, order: order++ })
        } else if (block.type === 'text' && msg.role === 'user') {
          // Event wrappers are transport markup; their contents remain quoted conversation data.
          const text = block.text.replace(/<\/?crewbench-events[^>]*>/g, '').trim()
          if (text) lines.push({ text: `Earlier user/event: ${text}`, rank: /FROM THE USER|reply required/i.test(text) ? 1 : 3, order: order++ })
        } else if (block.type === 'tool_use') {
          const wrapped = block.name === 'crew_tool'
          const name = wrapped && typeof block.input.name === 'string' ? block.input.name : block.name
          const rawInput = wrapped ? block.input.input : block.input
          const input = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput) ? rawInput as Record<string, unknown> : {}
          if (/^(write_file|edit_file|run_command)$/.test(name)) {
            const path = input.path ?? input.command
            if (typeof path === 'string') lines.push({ text: `Recent action: ${name} ${path}`, rank: 2, order: order++ })
          }
        }
      }
    }
    lines.sort((a, b) => a.rank - b.rank || a.order - b.order)
    const marker = '\n[Saved history; recover details with memory_read or memory_search.]'
    const bodyBudget = Math.max(0, size - marker.length)
    const seen = new Set<string>()
    const body: string[] = []
    let used = 0
    for (const line of lines) {
      const excerpt = line.text.slice(0, Math.max(180, Math.floor(bodyBudget * 0.45)))
      if (seen.has(excerpt)) continue
      seen.add(excerpt)
      const remaining = bodyBudget - used
      if (remaining <= 0) break
      body.push(excerpt.slice(0, remaining))
      used += Math.min(excerpt.length, remaining) + 1
    }
    return (body.join('\n') + marker).slice(0, size)
  }

  private latest(): Snapshot | undefined {
    const value = readJsonSync<Snapshot | undefined>(this.snapshotPath, undefined)
    return value?.version === 1 && Array.isArray(value.history) ? value : undefined
  }

  private currentText(): string {
    const parts: string[] = []
    const notes = textFile(this.notesPath)
    if (notes) parts.push(`[notes.md]\n${notes}`)
    const snapshot = this.latest()
    if (snapshot?.history.length) parts.push(`[latest snapshot]\n${transcript(snapshot)}`)
    return parts.join('\n\n')
  }

  private archives(): Snapshot[] {
    const text = textFile(this.archivePath)
    const snapshots: Snapshot[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const value = JSON.parse(line) as Snapshot
        if (value.version === 1 && Array.isArray(value.history)) snapshots.push(value)
      } catch {
        // Ignore a torn line; notes and the current atomic snapshot are still available.
      }
    }
    return snapshots
  }

  private archive(snapshot: Snapshot): void {
    const entries = this.archives().filter((entry) => entry.hash !== snapshot.hash)
    let candidate = snapshot
    let line = JSON.stringify(candidate)
    // A single huge snapshot stays full as latest while it is current; an archived copy is bounded.
    if (Buffer.byteLength(line + '\n', 'utf8') > MEMORY_ARCHIVE_BYTES) {
      const history = [...snapshot.history]
      while (history.length && Buffer.byteLength(line + '\n', 'utf8') > MEMORY_ARCHIVE_BYTES) {
        history.shift()
        candidate = { ...snapshot, history: [...history], truncated: true }
        line = JSON.stringify(candidate)
      }
    }
    entries.push(candidate)
    const lines = entries.slice(-MEMORY_ARCHIVE_ENTRIES).map((entry) => JSON.stringify(entry))
    let bytes = lines.reduce((sum, item) => sum + Buffer.byteLength(item + '\n', 'utf8'), 0)
    while (lines.length > 1 && bytes > MEMORY_ARCHIVE_BYTES) bytes -= Buffer.byteLength(lines.shift()! + '\n', 'utf8')
    mkdirSync(this.root, { recursive: true })
    const tmp = `${this.archivePath}.${process.pid}.tmp`
    writeFileSync(tmp, lines.join('\n') + '\n', 'utf8')
    renameSync(tmp, this.archivePath)
  }
}
