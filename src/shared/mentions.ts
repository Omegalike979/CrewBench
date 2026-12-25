/** Handle used for @mentions: the display name without whitespace, e.g. "Opus 5.5" -> "Opus5.5". */
export function makeHandle(name: string): string {
  const h = name.replace(/\s+/g, '').replace(/[^\p{L}\p{N}._-]/gu, '')
  return h || 'model'
}

export interface MentionTarget {
  id: string
  handle: string
}

const MENTION_RE = /(^|[^\p{L}\p{N}_])@([\p{L}\p{N}._-]+)/gu

/**
 * Finds @mentions in a text. Trailing punctuation is tolerated ("@Opus5.5," or "@Opus5.5.")
 * because handles may legitimately contain dots.
 */
export function findMentions(text: string, targets: MentionTarget[]): string[] {
  const byHandle = new Map(targets.map((t) => [t.handle.toLowerCase(), t.id]))
  const found = new Set<string>()
  for (const m of text.matchAll(MENTION_RE)) {
    let token = m[2].toLowerCase()
    while (token.length > 0) {
      const id = byHandle.get(token)
      if (id) {
        found.add(id)
        break
      }
      if (!/[._-]$/.test(token)) break
      token = token.slice(0, -1)
    }
  }
  return [...found]
}

/** Splits a text into plain and mention segments for rendering. */
export function splitMentions(
  text: string,
  targets: MentionTarget[]
): Array<{ text: string; mention?: string }> {
  const byHandle = new Map(targets.map((t) => [t.handle.toLowerCase(), t.id]))
  const out: Array<{ text: string; mention?: string }> = []
  let last = 0
  for (const m of text.matchAll(MENTION_RE)) {
    const start = (m.index ?? 0) + m[1].length
    let token = m[2]
    let id: string | undefined
    while (token.length > 0) {
      id = byHandle.get(token.toLowerCase())
      if (id || !/[._-]$/.test(token)) break
      token = token.slice(0, -1)
    }
    if (!id) continue
    if (start > last) out.push({ text: text.slice(last, start) })
    out.push({ text: '@' + token, mention: id })
    last = start + 1 + token.length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

export function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'chat'
}
