import { promises as fs, existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import fg from 'fast-glob'
import ignore, { type Ignore } from 'ignore'
import { createTwoFilesPatch } from 'diff'
import { hashContent } from '../core/files'
import { writeVerdict } from '../core/permissions'
import { bool, num, str, ToolInputError, type Permission, type ToolContext, type ToolDef, type ToolOutcome } from './types'

export const IGNORED_DIRS = ['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '__pycache__', '.venv', 'venv', 'target', '.idea', '.vs', '.cache', 'coverage']
const FG_IGNORE = IGNORED_DIRS.map((d) => `**/${d}/**`)

export function resolvePath(workspace: string, p: string): string {
  let cleaned = p.trim().replace(/^["']|["']$/g, '')
  if (!cleaned) throw new ToolInputError('Empty path')
  // Git Bash style "/c/Users/..." (what run_command's shell prints) means "C:\Users\..." on Windows.
  if (process.platform === 'win32' && /^\/[a-zA-Z](\/|$)/.test(cleaned)) cleaned = `${cleaned[1].toUpperCase()}:\\${cleaned.slice(3)}`
  return normalize(isAbsolute(cleaned) ? cleaned : resolve(workspace, cleaned))
}

export function isInside(workspace: string, abs: string): boolean {
  const rel = relative(workspace, abs)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function displayPath(workspace: string, abs: string): string {
  return isInside(workspace, abs) ? relative(workspace, abs).split(sep).join('/') || '.' : abs
}

function loadGitignore(workspace: string): Ignore {
  const ig = ignore()
  try {
    const gi = join(workspace, '.gitignore')
    if (existsSync(gi)) ig.add(readFileSync(gi, 'utf8'))
  } catch {
    // unreadable .gitignore - ignore
  }
  return ig
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

function writePermission(ctx: ToolContext, abs: string, verb: string): Permission {
  const ws = ctx.project.workspace
  const inside = isInside(ws, abs)
  const scope = inside ? 'write:workspace' : `write:${dirname(abs).toLowerCase()}`
  const v = writeVerdict(ctx.agent.permission, inside, (s) => ctx.agent.isSessionAllowed(s), scope)
  if (v.kind === 'allow') return v
  return { kind: 'ask', title: `${verb} ${displayPath(ws, abs)}`, detail: v.reason, scope }
}

/** Reading outside the project folder (e.g. ~/.ssh) needs the user's OK unless the model has full access. */
function readPermission(ctx: ToolContext, abs: string): Permission {
  const ws = ctx.project.workspace
  if (isInside(ws, abs) || ctx.agent.permission === 'full') return { kind: 'allow' }
  if (isReadAllowedForSession(ctx, abs)) return { kind: 'allow' }
  return { kind: 'ask', title: `Read outside the project: ${abs}`, detail: 'reading outside the workspace', scope: `read:${abs.toLowerCase()}` }
}

/** "Allow for the session" on a path also covers everything below it. */
function isReadAllowedForSession(ctx: ToolContext, abs: string): boolean {
  let dir = abs.toLowerCase()
  for (let i = 0; i < 30; i++) {
    if (ctx.agent.isSessionAllowed(`read:${dir}`)) return true
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  return false
}

/** Shared staleness/conflict gate for write_file and edit_file. */
function conflictGate(ctx: ToolContext, abs: string, current: Buffer | null): ToolOutcome | null {
  const { project, agent } = ctx
  const check = project.tracker.checkBeforeWrite(agent.id, abs, current ? hashContent(current) : null)
  if (check.ok) return null
  const rel = displayPath(project.workspace, abs)
  if (check.reason === 'not_read') {
    return { content: `You must read ${rel} with read_file before modifying it (it already exists).`, isError: true }
  }
  if (check.otherAgent) {
    project.reportConflict(agent.id, check.otherAgent, rel, 'stale')
    const other = project.memberName(check.otherAgent)
    return {
      content:
        `CONFLICT: ${rel} was modified by ${other} (@${project.memberHandle(check.otherAgent)}) after you last read it. ` +
        `Your change was NOT applied. Both of you have been notified. Re-read the file, then decide together how to proceed.`,
      isError: true
    }
  }
  return { content: `${rel} changed on disk since you last read it (by the user or a command). Re-read it before editing.`, isError: true }
}

async function afterWrite(ctx: ToolContext, abs: string, content: Buffer | string): Promise<string> {
  const { project, agent } = ctx
  const res = project.tracker.recordWrite(agent.id, abs, hashContent(content))
  project.filesChanged()
  if (res.overlapWith) {
    const rel = displayPath(project.workspace, abs)
    project.reportConflict(agent.id, res.overlapWith, rel, 'overlap')
    const mins = Math.max(1, Math.round((Date.now() - (res.overlapTs ?? Date.now())) / 60000))
    return `\nHeads-up: ${project.memberName(res.overlapWith)} (@${project.memberHandle(res.overlapWith)}) also edited this file ${mins} min ago. Both of you were notified - coordinate if you are working on the same part.`
  }
  return ''
}

function makeDiff(rel: string, before: string, after: string): string {
  const patch = createTwoFilesPatch(rel, rel, before, after, '', '', { context: 3 })
  return patch.length > 60_000 ? patch.slice(0, 60_000) + '\n… (diff truncated)' : patch
}

export const readFileTool: ToolDef = {
  name: 'read_file',
  description:
    'Read a text file from the project. Returns numbered lines. Use offset/limit for large files. ' +
    'You must read a file before editing or overwriting it.',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path relative to the workspace root (or absolute).' },
      offset: { type: 'integer', description: '1-based line number to start from. Default 1.' },
      limit: { type: 'integer', description: 'Max number of lines to return. Default 2000.' }
    },
    required: ['path']
  },
  title: (i, ctx) => `Read ${displayPath(ctx.project.workspace, resolvePath(ctx.project.workspace, String(i.path ?? '')))}`,
  permission: (i, ctx) => readPermission(ctx, resolvePath(ctx.project.workspace, str(i, 'path'))),
  async run(input, ctx) {
    const abs = resolvePath(ctx.project.workspace, str(input, 'path'))
    const rel = displayPath(ctx.project.workspace, abs)
    let stat
    try {
      stat = await fs.stat(abs)
    } catch {
      return { content: `File not found: ${rel}`, isError: true }
    }
    if (stat.isDirectory()) return { content: `${rel} is a directory - use list_dir.`, isError: true }
    if (stat.size > 20 * 1024 * 1024) return { content: `${rel} is too large (${stat.size} bytes). Use grep to find what you need.`, isError: true }
    const buf = await fs.readFile(abs)
    ctx.project.tracker.recordRead(ctx.agent.id, abs, hashContent(buf))
    if (isBinary(buf)) return { content: `${rel} is a binary file (${buf.length} bytes).` }
    const lines = buf.toString('utf8').split(/\r?\n/)
    if (lines.length === 1 && lines[0] === '') return { content: `${rel} is empty.` }
    const offset = Math.max(1, Math.floor(num(input, 'offset', 1)))
    const limit = Math.max(1, Math.floor(num(input, 'limit', 2000)))
    if (offset > lines.length) return { content: `${rel} has only ${lines.length} lines - offset ${offset} is past the end.`, isError: true }
    const slice = lines.slice(offset - 1, offset - 1 + limit)
    const width = String(offset + slice.length).length
    const body = slice
      .map((l, i) => `${String(offset + i).padStart(width, ' ')}\t${l.length > 2000 ? l.slice(0, 2000) + ' …(line truncated)' : l}`)
      .join('\n')
    const rest = lines.length - (offset - 1 + slice.length)
    return { content: body + (rest > 0 ? `\n… ${rest} more lines (use offset=${offset + slice.length})` : '') }
  }
}

export const writeFileTool: ToolDef = {
  name: 'write_file',
  description:
    'Create a new file or completely overwrite an existing one (read it first). Parent directories are created. ' +
    'Prefer edit_file for changes to existing files.',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path relative to the workspace root (or absolute).' },
      content: { type: 'string', description: 'Full file content.' }
    },
    required: ['path', 'content']
  },
  title: (i, ctx) => `Write ${displayPath(ctx.project.workspace, resolvePath(ctx.project.workspace, String(i.path ?? '')))}`,
  permission: (i, ctx) => writePermission(ctx, resolvePath(ctx.project.workspace, str(i, 'path')), 'Write'),
  async run(input, ctx) {
    const abs = resolvePath(ctx.project.workspace, str(input, 'path'))
    const content = str(input, 'content', false)
    const rel = displayPath(ctx.project.workspace, abs)
    const current = existsSync(abs) ? await fs.readFile(abs) : null
    const gate = conflictGate(ctx, abs, current)
    if (gate) return gate
    await fs.mkdir(dirname(abs), { recursive: true })
    await fs.writeFile(abs, content, 'utf8')
    const note = await afterWrite(ctx, abs, content)
    const lines = content.split('\n').length
    const before = current && !isBinary(current) ? current.toString('utf8') : ''
    return {
      content: `${current ? 'Overwrote' : 'Created'} ${rel} (${lines} lines).${note}`,
      diff: makeDiff(rel, before, content)
    }
  }
}

export const editFileTool: ToolDef = {
  name: 'edit_file',
  description:
    'Replace an exact string in a file. old_string must match the file exactly (including indentation) and be unique ' +
    'unless replace_all is true. Read the file first.',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string', description: 'Exact text to replace.' },
      new_string: { type: 'string', description: 'Replacement text.' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence. Default false.' }
    },
    required: ['path', 'old_string', 'new_string']
  },
  title: (i, ctx) => `Edit ${displayPath(ctx.project.workspace, resolvePath(ctx.project.workspace, String(i.path ?? '')))}`,
  permission: (i, ctx) => writePermission(ctx, resolvePath(ctx.project.workspace, str(i, 'path')), 'Edit'),
  async run(input, ctx) {
    const abs = resolvePath(ctx.project.workspace, str(input, 'path'))
    const rel = displayPath(ctx.project.workspace, abs)
    let oldStr = str(input, 'old_string', false)
    let newStr = str(input, 'new_string', false)
    const all = bool(input, 'replace_all')
    if (!existsSync(abs)) return { content: `File not found: ${rel}. Use write_file to create it.`, isError: true }
    const current = await fs.readFile(abs)
    const gate = conflictGate(ctx, abs, current)
    if (gate) return gate
    const text = current.toString('utf8')
    if (oldStr === '') return { content: 'old_string is empty. Use write_file to create or overwrite a file.', isError: true }
    if (oldStr === newStr) return { content: 'old_string and new_string are identical - nothing to change.', isError: true }
    // Tolerate LF-vs-CRLF differences between the model's text and the file, and keep the file's line endings.
    if (text.includes('\r\n')) {
      if (!oldStr.includes('\r\n')) oldStr = oldStr.replace(/\n/g, '\r\n')
      newStr = newStr.replace(/\r?\n/g, '\r\n')
    }
    const count = text.split(oldStr).length - 1
    if (count === 0) {
      return {
        content: `old_string not found in ${rel}. Check whitespace/indentation, or re-read the file - it may have changed.`,
        isError: true
      }
    }
    if (count > 1 && !all) {
      return { content: `old_string occurs ${count} times in ${rel}. Add surrounding context to make it unique, or set replace_all.`, isError: true }
    }
    const idx = text.indexOf(oldStr)
    const updated = all ? text.split(oldStr).join(newStr) : text.slice(0, idx) + newStr + text.slice(idx + oldStr.length)
    await fs.writeFile(abs, updated, 'utf8')
    const note = await afterWrite(ctx, abs, updated)
    // A small numbered snippet around the first change helps the model stay oriented.
    const startLine = text.slice(0, idx).split('\n').length
    const snippetLines = updated.split(/\r?\n/)
    const from = Math.max(1, startLine - 3)
    const to = Math.min(snippetLines.length, startLine + newStr.split('\n').length + 2)
    const snippet = snippetLines
      .slice(from - 1, to)
      .map((l, i) => `${from + i}\t${l}`)
      .join('\n')
    return {
      content: `Edited ${rel} (${all ? count : 1} replacement${(all ? count : 1) > 1 ? 's' : ''}).${note}\n${snippet}`,
      diff: makeDiff(rel, text, updated)
    }
  }
}

export const listDirTool: ToolDef = {
  name: 'list_dir',
  description: 'List a directory as a tree (dependency/build folders and .gitignore entries are skipped).',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Directory, default is the workspace root.' },
      depth: { type: 'integer', description: 'Depth, 1-5. Default 2.' }
    }
  },
  title: (i) => `List ${String(i.path || '.')}`,
  permission: (i, ctx) => readPermission(ctx, resolvePath(ctx.project.workspace, str(i, 'path', false) || '.')),
  async run(input, ctx) {
    const ws = ctx.project.workspace
    const abs = resolvePath(ws, str(input, 'path', false) || '.')
    const depth = Math.min(5, Math.max(1, Math.floor(num(input, 'depth', 2))))
    const ig = loadGitignore(ws)
    const lines: string[] = []
    let count = 0
    const LIMIT = 400
    const walk = async (dir: string, level: number, prefix: string): Promise<void> => {
      if (count >= LIMIT) return
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      for (const e of entries) {
        if (count >= LIMIT) {
          lines.push(`${prefix}… (listing truncated)`)
          return
        }
        const full = join(dir, e.name)
        const relToWs = relative(ws, full).split(sep).join('/')
        if (e.isDirectory() && IGNORED_DIRS.includes(e.name)) {
          lines.push(`${prefix}${e.name}/ (skipped)`)
          continue
        }
        if (isInside(ws, full) && relToWs && ig.ignores(e.isDirectory() ? relToWs + '/' : relToWs)) continue
        count++
        lines.push(`${prefix}${e.name}${e.isDirectory() ? '/' : ''}`)
        if (e.isDirectory() && level < depth) await walk(full, level + 1, prefix + '  ')
      }
    }
    try {
      if (!(await fs.stat(abs)).isDirectory()) return { content: `${displayPath(ws, abs)} is not a directory.`, isError: true }
    } catch {
      return { content: `Directory not found: ${displayPath(ws, abs)}`, isError: true }
    }
    await walk(abs, 1, '')
    return { content: `${displayPath(ws, abs)}/\n${lines.map((l) => '  ' + l).join('\n') || '  (empty)'}` }
  }
}

async function findFiles(ws: string, base: string, pattern: string): Promise<string[]> {
  const files = await fg(pattern, { cwd: base, ignore: FG_IGNORE, dot: true, onlyFiles: true, suppressErrors: true, followSymbolicLinks: false })
  const ig = loadGitignore(ws)
  return files.filter((f) => {
    const abs = join(base, f)
    if (!isInside(ws, abs)) return true
    const rel = relative(ws, abs).split(sep).join('/')
    return !ig.ignores(rel)
  })
}

export const globTool: ToolDef = {
  name: 'glob',
  description: 'Find files by glob pattern (e.g. "src/**/*.ts"). Results are sorted by modification time, newest first.',
  schema: {
    type: 'object',
    properties: {
      pattern: { type: 'string' },
      path: { type: 'string', description: 'Base directory, default workspace root.' }
    },
    required: ['pattern']
  },
  title: (i) => `Glob ${String(i.pattern ?? '')}`,
  permission: (i, ctx) => readPermission(ctx, resolvePath(ctx.project.workspace, str(i, 'path', false) || '.')),
  async run(input, ctx) {
    const ws = ctx.project.workspace
    const base = resolvePath(ws, str(input, 'path', false) || '.')
    // fast-glob wants forward slashes; models on Windows often write backslashes.
    const files = await findFiles(ws, base, str(input, 'pattern').replace(/\\/g, '/'))
    const withTime = await Promise.all(
      files.slice(0, 5000).map(async (f) => {
        try {
          return { f, t: (await fs.stat(join(base, f))).mtimeMs }
        } catch {
          return { f, t: 0 }
        }
      })
    )
    withTime.sort((a, b) => b.t - a.t)
    const shown = withTime.slice(0, 200).map((x) => displayPath(ws, join(base, x.f)))
    if (shown.length === 0) return { content: 'No files matched.' }
    return { content: shown.join('\n') + (files.length > 200 ? `\n… ${files.length - 200} more` : '') }
  }
}

export const grepTool: ToolDef = {
  name: 'grep',
  description: 'Search file contents with a regular expression (JavaScript syntax). Returns "path:line: text" matches.',
  schema: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regular expression.' },
      path: { type: 'string', description: 'Directory or file to search, default workspace root.' },
      glob: { type: 'string', description: 'Only search files matching this glob, e.g. "**/*.ts".' },
      ignore_case: { type: 'boolean' },
      files_only: { type: 'boolean', description: 'Return only the list of matching files.' }
    },
    required: ['pattern']
  },
  title: (i) => `Grep "${String(i.pattern ?? '')}"`,
  permission: (i, ctx) => readPermission(ctx, resolvePath(ctx.project.workspace, str(i, 'path', false) || '.')),
  async run(input, ctx) {
    const ws = ctx.project.workspace
    let re: RegExp
    try {
      re = new RegExp(str(input, 'pattern'), bool(input, 'ignore_case') ? 'i' : '')
    } catch (e) {
      return { content: `Invalid regex: ${(e as Error).message}`, isError: true }
    }
    const target = resolvePath(ws, str(input, 'path', false) || '.')
    let files: string[]
    let base = target
    try {
      const st = await fs.stat(target)
      if (st.isFile()) {
        base = dirname(target)
        files = [relative(base, target)]
      } else files = await findFiles(ws, target, (str(input, 'glob', false) || '**/*').replace(/\\/g, '/'))
    } catch {
      return { content: `Path not found: ${displayPath(ws, target)}`, isError: true }
    }
    const filesOnly = bool(input, 'files_only')
    const out: string[] = []
    const matchedFiles: string[] = []
    const LIMIT = 250
    for (const f of files) {
      if (ctx.signal.aborted || out.length >= LIMIT) break
      const abs = join(base, f)
      let buf: Buffer
      try {
        const st = await fs.stat(abs)
        if (st.size > 2 * 1024 * 1024) continue
        buf = await fs.readFile(abs)
      } catch {
        continue
      }
      if (isBinary(buf)) continue
      const lines = buf.toString('utf8').split(/\r?\n/)
      let hit = false
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue
        hit = true
        if (filesOnly) break
        const l = lines[i].length > 300 ? lines[i].slice(0, 300) + '…' : lines[i]
        out.push(`${displayPath(ws, abs)}:${i + 1}: ${l}`)
        if (out.length >= LIMIT) break
      }
      if (hit) matchedFiles.push(displayPath(ws, abs))
    }
    if (filesOnly) return { content: matchedFiles.length ? matchedFiles.join('\n') : 'No matches.' }
    if (out.length === 0) return { content: 'No matches.' }
    return { content: out.join('\n') + (out.length >= LIMIT ? '\n… (results truncated, narrow the search)' : '') }
  }
}

export const fsTools = [readFileTool, writeFileTool, editFileTool, listDirTool, globTool, grepTool]
