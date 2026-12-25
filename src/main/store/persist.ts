import { promises as fs, mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, appendFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function readJsonSync<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

/** Atomic write: temp file + rename, so a crash never leaves a half-written file. */
export function writeJsonSync(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data), 'utf8')
  renameSync(tmp, path)
}

export function appendLineSync(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, JSON.stringify(data) + '\n', 'utf8')
}

export function readJsonLinesSync<T>(path: string): T[] {
  if (!existsSync(path)) return []
  const out: T[] = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line) as T)
    } catch {
      // a torn last line after a crash - skip it
    }
  }
  return out
}

let tmpSeq = 0

/**
 * Debounced JSON writer: call `schedule()` as often as you like, the value is written at most
 * once per `delayMs`. Background writes are async so a large file (an agent's history) never
 * blocks the main process - and with it every event going to the UI. `flush()` writes
 * synchronously (used on shutdown).
 */
export class DebouncedJson<T> {
  private timer: NodeJS.Timeout | null = null
  private dirty = false
  private writing: Promise<void> | null = null
  /** Bumped by every write; a background write that lost the race to a newer one skips its rename. */
  private gen = 0

  constructor(
    private readonly path: string,
    private readonly getValue: () => T,
    private readonly delayMs = 800
  ) {}

  schedule(): void {
    this.dirty = true
    if (this.timer || this.writing) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flushAsync()
    }, this.delayMs)
  }

  private async flushAsync(): Promise<void> {
    if (!this.dirty) return
    this.dirty = false
    const tmp = `${this.path}.${process.pid}.${++tmpSeq}.tmp`
    const gen = ++this.gen
    const write = (async () => {
      try {
        const data = JSON.stringify(this.getValue())
        await fs.mkdir(dirname(this.path), { recursive: true })
        await fs.writeFile(tmp, data, 'utf8')
        if (gen === this.gen) await fs.rename(tmp, this.path)
        else await fs.rm(tmp, { force: true })
      } catch (err) {
        console.error('[persist] failed to write', this.path, err)
        await fs.rm(tmp, { force: true }).catch(() => undefined)
      }
    })()
    this.writing = write
    await write
    this.writing = null
    // Changes made while writing get their own (debounced) write.
    if (this.dirty) this.schedule()
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.dirty && !this.writing) return
    this.dirty = false
    this.gen++
    try {
      writeJsonSync(this.path, this.getValue())
    } catch (err) {
      console.error('[persist] failed to write', this.path, err)
    }
  }
}

export async function removeDir(path: string): Promise<void> {
  await fs.rm(path, { recursive: true, force: true })
}
