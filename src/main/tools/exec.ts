import { existsSync, statSync } from 'node:fs'
import { commandScope, commandVerdict } from '../core/permissions'
import { displayPath, resolvePath } from './fs'
import { bool, num, str, type ToolDef } from './types'

export const runCommandTool: ToolDef = {
  name: 'run_command',
  description:
    'Run a shell command in the workspace (see the system prompt for which shell). Non-interactive: stdin is closed. ' +
    'Default timeout 120s (max 600s). For dev servers, watchers and other long-running processes use background:true, ' +
    'then check them with command_output and stop them with kill_command.',
  schema: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      cwd: { type: 'string', description: 'Working directory, default workspace root.' },
      timeout_sec: { type: 'integer', description: 'Foreground timeout in seconds (default 120, max 600).' },
      background: { type: 'boolean', description: 'Start and return immediately with a process id.' }
    },
    required: ['command']
  },
  title: (i) => `$ ${String(i.command ?? '').slice(0, 120)}`,
  permission(input, ctx) {
    const command = str(input, 'command')
    const v = commandVerdict(ctx.agent.permission, command, (s) => ctx.agent.isSessionAllowed(s), ctx.project.shellName())
    if (v.kind === 'allow') return v
    return { kind: 'ask', title: command, detail: v.reason, scope: commandScope(command, ctx.project.shellName()) }
  },
  async run(input, ctx) {
    const ws = ctx.project.workspace
    const cwd = resolvePath(ws, str(input, 'cwd', false) || '.')
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return { content: `cwd not found: ${displayPath(ws, cwd)}`, isError: true }
    const timeout = Math.min(600, Math.max(1, num(input, 'timeout_sec', 120))) * 1000
    const res = await ctx.project.processes.start({
      agentId: ctx.agent.id,
      command: str(input, 'command'),
      cwd,
      timeoutMs: timeout,
      background: bool(input, 'background'),
      signal: ctx.signal
    })
    ctx.project.filesChanged()
    const failed = res.run.status !== 'running' && res.run.status !== 'done'
    return { content: res.text, isError: failed || (res.run.status === 'done' && res.run.exitCode !== 0) }
  }
}

export const commandOutputTool: ToolDef = {
  name: 'command_output',
  description: 'Get the latest output and status of a background command started with run_command.',
  schema: {
    type: 'object',
    properties: { id: { type: 'string' }, tail_chars: { type: 'integer', description: 'Default 8000.' } },
    required: ['id']
  },
  title: (i) => `Output of ${String(i.id ?? '')}`,
  async run(input, ctx) {
    const out = ctx.project.processes.output(str(input, 'id'), num(input, 'tail_chars', 8000))
    return out === null ? { content: 'Unknown command id.', isError: true } : { content: out }
  }
}

export const killCommandTool: ToolDef = {
  name: 'kill_command',
  description: 'Stop a background command (and its child processes).',
  schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  title: (i) => `Kill ${String(i.id ?? '')}`,
  async run(input, ctx) {
    const ok = ctx.project.processes.kill(str(input, 'id'))
    return ok ? { content: 'Killed.' } : { content: 'No running command with that id.', isError: true }
  }
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|pre|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
}

export const webFetchTool: ToolDef = {
  name: 'web_fetch',
  description: 'Fetch a URL (docs, APIs, package pages) and return its text content.',
  schema: {
    type: 'object',
    properties: { url: { type: 'string' }, max_chars: { type: 'integer', description: 'Default 20000.' } },
    required: ['url']
  },
  title: (i) => `Fetch ${String(i.url ?? '')}`,
  async run(input, ctx) {
    const url = str(input, 'url')
    if (!/^https?:\/\//i.test(url)) return { content: 'Only http(s) URLs are supported.', isError: true }
    const max = Math.min(100_000, Math.max(500, num(input, 'max_chars', 20_000)))
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 30_000)
    const onAbort = (): void => ctrl.abort()
    ctx.signal.addEventListener('abort', onAbort, { once: true })
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'CrewBench/0.1 (+coding agent)' } })
      const type = res.headers.get('content-type') ?? ''
      let body = await res.text()
      if (/html/i.test(type)) body = htmlToText(body)
      const text = body.length > max ? body.slice(0, max) + `\n… (${body.length - max} more chars)` : body
      return { content: `HTTP ${res.status} ${type}\n\n${text}`, isError: !res.ok }
    } catch (e) {
      return { content: `Fetch failed: ${(e as Error).message}`, isError: true }
    } finally {
      clearTimeout(timer)
      ctx.signal.removeEventListener('abort', onAbort)
    }
  }
}

export const execTools = [runCommandTool, commandOutputTool, killCommandTool, webFetchTool]
