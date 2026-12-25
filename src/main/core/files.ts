import { createHash } from 'node:crypto'

export function hashContent(data: string | Buffer): string {
  return createHash('sha1').update(data).digest('hex')
}

export type WriteCheck =
  | { ok: true }
  | { ok: false; reason: 'not_read' }
  | { ok: false; reason: 'stale'; otherAgent?: string; otherTs?: number }

/** How long two edits of the same file by different agents count as "working on the same file". */
const OVERLAP_WINDOW_MS = 15 * 60 * 1000

/**
 * Tracks which version of each file every agent has seen and who wrote what last.
 * This is what turns silent overwrites into explicit conflicts both sides are told about.
 */
export class FileTracker {
  private seen = new Map<string, Map<string, string>>()
  private lastWrite = new Map<string, { agentId: string; ts: number; hash: string }>()

  private key(absPath: string): string {
    return process.platform === 'win32' ? absPath.toLowerCase() : absPath
  }

  recordRead(agentId: string, absPath: string, hash: string): void {
    let m = this.seen.get(agentId)
    if (!m) {
      m = new Map()
      this.seen.set(agentId, m)
    }
    m.set(this.key(absPath), hash)
  }

  /** @param currentHash hash of the file on disk right now, or null if it does not exist. */
  checkBeforeWrite(agentId: string, absPath: string, currentHash: string | null): WriteCheck {
    if (currentHash === null) return { ok: true }
    const k = this.key(absPath)
    const seenHash = this.seen.get(agentId)?.get(k)
    if (seenHash === currentHash) return { ok: true }
    const lw = this.lastWrite.get(k)
    if (!seenHash) {
      // Never read by this agent. If another agent wrote it, it's a stale-view conflict too.
      if (lw && lw.agentId !== agentId && lw.hash === currentHash) return { ok: false, reason: 'stale', otherAgent: lw.agentId, otherTs: lw.ts }
      return { ok: false, reason: 'not_read' }
    }
    if (lw && lw.agentId !== agentId && lw.hash === currentHash) return { ok: false, reason: 'stale', otherAgent: lw.agentId, otherTs: lw.ts }
    return { ok: false, reason: 'stale' }
  }

  /** Records a successful write. Returns the other agent (if any) who edited this file recently. */
  recordWrite(agentId: string, absPath: string, newHash: string): { overlapWith?: string; overlapTs?: number } {
    const k = this.key(absPath)
    const prev = this.lastWrite.get(k)
    this.lastWrite.set(k, { agentId, ts: Date.now(), hash: newHash })
    this.recordRead(agentId, absPath, newHash)
    if (prev && prev.agentId !== agentId && Date.now() - prev.ts < OVERLAP_WINDOW_MS) return { overlapWith: prev.agentId, overlapTs: prev.ts }
    return {}
  }

  /** Called after compaction/clear: the agent no longer "remembers" file contents. */
  forget(agentId: string): void {
    this.seen.delete(agentId)
  }
}
