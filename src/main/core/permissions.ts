import type { PermissionMode } from '@shared/types'

/**
 * Permission model (per model, set by the user):
 *  - read-only: reading, searching and chatting are free; edits and non-trivial commands need approval.
 *  - auto:      edits inside the workspace are free; commands run freely when they look read-only or
 *               like a routine build/test step; everything else asks.
 *  - full:      nothing asks.
 *
 * This decides when to ask, it is not a sandbox: "npm test" runs whatever the project's scripts say.
 */

export type ShellName = 'powershell' | 'bash' | 'cmd' | 'sh'

const READ_ONLY_COMMANDS = [
  /^(ls|dir|pwd|cd|echo|cat|type|head|tail|wc|which|where|whoami|printenv|stat|du|df)(\s|$)/i,
  /^tree(?!.*\s-o)(\s|$)/i,
  /^file(?!.*\s(-\w*C|--compile))(\s|$)/,
  // With arguments these run a program ("env rm x") or change the clock.
  /^env\s*$/i,
  /^date(\s+["']?\+.*)?$/i,
  /^(get-childitem|gci|get-content|gc|get-location|get-item|get-command|select-string|test-path|resolve-path|measure-object|write-output|write-host)(\s|$)/i,
  /^rg(?!.*\s--(pre|hostname-bin)\b)(\s|$)/i,
  /^(grep|egrep|fgrep|ag|findstr)(\s|$)/i,
  /^find\s(?!.*\s-(exec|execdir|delete|ok|okdir|fprint|fprint0|fprintf|fls)\b)/i,
  /^git\s+(status|diff|log|show|rev-parse|ls-files|blame|describe|stash\s+list|config\s+--get)(?!.*\s--(output|ext-diff)\b)(\s|$)/i,
  /^git\s+branch(\s+(-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--verbose))*\s*$/i,
  /^git\s+remote(\s+(-v|show\s+[\w./-]+|get-url\s+[\w./-]+))?\s*$/i,
  /^git\s+tag\s*$/i,
  /^(node|npm|npx|pnpm|yarn|bun|deno|python|python3|py|pip|pip3|cargo|rustc|go|java|javac|dotnet|gcc|clang|tsc)\s+(-v|--version|-V|version)\s*$/i,
  /^npm\s+(ls|list|view|outdated|config\s+get)(\s|$)/i,
  /^pip3?\s+(list|show|freeze)(\s|$)/i
]

const ROUTINE_DEV_COMMANDS = [
  /^(npm|pnpm|yarn|bun)\s+(test|run\s+[\w:.-]+|t|lint|typecheck|build)(\s|$)/i,
  /^npx\s+(tsc|eslint|prettier\s+--check|vitest\s+run|jest|mocha|playwright\s+test)(\s|$)/i,
  /^(tsc|eslint|vitest\s+run|jest|pytest|mypy|ruff\s+check|flake8|black\s+--check)(\s|$)/i,
  /^(python|python3|py)\s+-m\s+(pytest|mypy|unittest|py_compile|compileall)(\s|$)/i,
  /^cargo\s+(check|build|test|clippy|fmt\s+--check|run)(\s|$)/i,
  /^go\s+(build|test|vet|run|fmt)(\s|$)/i,
  /^dotnet\s+(build|test|run)(\s|$)/i,
  /^(node|deno\s+run|bun\s+run|python|python3|py)\s+[\w./\\-]+\.(js|mjs|cjs|ts|py)(\s|$)/i,
  /^git\s+(add|commit|checkout\s+-b|switch\s+-c|stash(\s+push)?|restore\s+--staged)(\s|$)/i,
  /^(mkdir|md|touch|new-item\s+-itemtype\s+directory)(\s|$)/i
]

const DANGEROUS = [
  /\brm\b[^\n;|&]*\s(-[a-z]*r|--recursive\b)/i,
  /\bremove-item\b.*-recurse/i,
  /\b(rmdir|rd)\s+\/s\b/i,
  /\bdel\s+\/[sq]/i,
  /\bformat(-volume)?\s+[a-z]:/i,
  /\bgit\s+(push|reset\s+--hard|clean\s+-\w*f|checkout\s+--\s|rebase|filter-branch|branch\s+(.*\s)?(-D|--delete))/i,
  /\b(shutdown|restart-computer|stop-computer|reboot|mkfs|diskpart|reg\s+(add|delete)|set-executionpolicy)\b/i,
  /\b(curl|wget|invoke-webrequest|iwr|irm)\b.*\|\s*(sh|bash|iex|invoke-expression|powershell)/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i
]

interface ParsedLine {
  parts: string[]
  /** The same parts with quoted text replaced by a placeholder - what the shell sees as syntax. */
  bare: string[]
  /**
   * The line uses syntax this parser doesn't follow and that can hide another command:
   * substitutions, subexpressions, heredocs, comments, multi-line strings, unbalanced quotes.
   */
  opaque: boolean
}

/** Splits a shell line into simple commands on ; && || | & and newlines, respecting quotes. */
function parseLine(line: string, shell: ShellName): ParsedLine {
  const posix = shell === 'bash' || shell === 'sh'
  const parts: string[] = []
  const bare: string[] = []
  let cur = ''
  let curBare = ''
  let quote: string | null = null
  // PowerShell also accepts typographic quotes as string delimiters.
  let opaque = shell === 'powershell' && /[\u2018-\u201e]/.test(line)
  const push = (): void => {
    if (cur.trim()) {
      parts.push(cur.trim())
      bare.push(curBare.trim())
    }
    cur = ''
    curBare = ''
  }

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    const next = line[i + 1]
    if (quote) {
      cur += ch
      if (ch === quote) {
        quote = null
        continue
      }
      if (ch === '\n') opaque = true
      if (quote === '"') {
        if (ch === '`' || (ch === '$' && next === '(')) opaque = true
        if (posix && ch === '\\' && next !== undefined) cur += line[++i]
      }
      continue
    }
    if (posix && ch === '\\' && next !== undefined) {
      cur += ch + next
      curBare += '_'
      i++
      continue
    }
    if (ch === '"' || (ch === "'" && shell !== 'cmd')) {
      // $'…' and $"…" have their own escaping rules in bash.
      if (posix && line[i - 1] === '$') opaque = true
      quote = ch
      cur += ch
      curBare += '"'
      continue
    }
    if (ch === '`' || ch === '(' || ch === ')' || (ch === '<' && next === '<')) opaque = true
    if ((ch === '{' || ch === '}') && shell === 'powershell') opaque = true
    if (ch === '^' && shell === 'cmd') opaque = true
    if (ch === '#' && shell !== 'cmd' && (i === 0 || /[\s;|&]/.test(line[i - 1]))) opaque = true
    // "2>&1" / "&>" are redirections, not command separators
    if (ch === '&' && (line[i - 1] === '>' || next === '>')) {
      cur += ch
      curBare += ch
      continue
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n' || ch === '\r') {
      push()
      continue
    }
    cur += ch
    curBare += ch
  }
  push()
  return { parts, bare, opaque: opaque || quote !== null }
}

export function splitCommands(line: string, shell: ShellName = 'bash'): string[] {
  return parseLine(line, shell).parts
}

function hasRedirect(bare: string): boolean {
  // Output redirection writes files; "2>&1" and "> /dev/null"-style sinks are harmless.
  return bare
    .replace(/\d?>&\d(?![\w./\\-])/g, '')
    .replace(/[\d&]?>\s*(\/dev\/null|nul|\$null)(?![\w./\\-])/gi, '')
    .includes('>')
}

export type CommandClass = 'read' | 'routine' | 'other' | 'dangerous'

function classifyPart(part: string, bare: string): 'read' | 'routine' | 'other' {
  if (hasRedirect(bare)) return 'other'
  if (READ_ONLY_COMMANDS.some((re) => re.test(part))) return 'read'
  if (ROUTINE_DEV_COMMANDS.some((re) => re.test(part))) return 'routine'
  return 'other'
}

export function classifyCommand(command: string, shell: ShellName = 'bash'): CommandClass {
  if (DANGEROUS.some((re) => re.test(command))) return 'dangerous'
  const { parts, bare, opaque } = parseLine(command, shell)
  if (parts.length === 0 || opaque) return 'other'
  const classes = parts.map((p, i) => classifyPart(p, bare[i]))
  if (classes.includes('other')) return 'other'
  return classes.includes('routine') ? 'routine' : 'read'
}

function partScope(part: string): string {
  return part.split(/\s+/).slice(0, 2).join(' ').toLowerCase()
}

/**
 * What "allow for this session" remembers, e.g. "npm install" - for a compound command, every part
 * that needed approval ("cd app && npm install" -> "npm install"). Undefined when a prefix would not
 * describe what runs: destructive commands and lines with substitutions are asked about every time.
 */
export function commandScope(command: string, shell: ShellName = 'bash'): string | undefined {
  if (classifyCommand(command, shell) === 'dangerous') return undefined
  const { parts, bare, opaque } = parseLine(command, shell)
  if (opaque || parts.length === 0 || bare.some(hasRedirect)) return undefined
  const asking = parts.filter((p, i) => classifyPart(p, bare[i]) !== 'read')
  return [...new Set((asking.length ? asking : parts).map(partScope))].join(' && ')
}

export type Verdict = { kind: 'allow' } | { kind: 'ask'; reason: string }

export function commandVerdict(mode: PermissionMode, command: string, sessionAllowed: (scope: string) => boolean, shell: ShellName = 'bash'): Verdict {
  if (mode === 'full') return { kind: 'allow' }
  const cls = classifyCommand(command, shell)
  if (cls === 'read') return { kind: 'allow' }
  if (cls === 'dangerous') return { kind: 'ask', reason: 'potentially destructive command' }
  if (mode === 'auto' && cls === 'routine') return { kind: 'allow' }
  const scope = commandScope(command, shell)
  if (scope && (sessionAllowed(scope) || scope.split(' && ').every(sessionAllowed))) return { kind: 'allow' }
  return { kind: 'ask', reason: 'command needs approval' }
}

export function writeVerdict(mode: PermissionMode, insideWorkspace: boolean, sessionAllowed: (scope: string) => boolean, scope: string): Verdict {
  if (mode === 'full') return { kind: 'allow' }
  if (sessionAllowed(scope)) return { kind: 'allow' }
  if (mode === 'auto' && insideWorkspace) return { kind: 'allow' }
  return { kind: 'ask', reason: insideWorkspace ? 'read-only mode' : 'writing outside the workspace' }
}
