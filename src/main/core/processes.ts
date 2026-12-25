import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { randomUUID } from 'node:crypto'
import type { AppSettings, CommandRun } from '@shared/types'
import type { ShellName } from './permissions'

export interface ShellInfo {
  name: ShellName
  exe: string
  args(command: string): string[]
  verbatim?: boolean
}

const GIT_BASH_CANDIDATES = [
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  `${process.env.LOCALAPPDATA ?? ''}\\Programs\\Git\\bin\\bash.exe`
]

function powershell(): ShellInfo {
  return {
    name: 'powershell',
    exe: 'powershell.exe',
    // UTF-8 output, otherwise non-ASCII text arrives in the OEM code page and is garbled.
    args: (c) => [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${c}`
    ]
  }
}

export function detectShell(pref: AppSettings['shell']): ShellInfo {
  if (process.platform !== 'win32') {
    const bash = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'
    return { name: bash.endsWith('bash') ? 'bash' : 'sh', exe: bash, args: (c) => ['-c', c] }
  }
  const gitBash = GIT_BASH_CANDIDATES.find((p) => p && existsSync(p))
  if (pref === 'bash' || (pref === 'auto' && gitBash)) {
    if (gitBash) return { name: 'bash', exe: gitBash, args: (c) => ['-c', c] }
  }
  if (pref === 'cmd') return { name: 'cmd', exe: 'cmd.exe', args: (c) => ['/d', '/s', '/c', `"chcp 65001>nul & ${c}"`], verbatim: true }
  return powershell()
}

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g
const UI_BUFFER_LIMIT = 400_000

export interface RunResult {
  run: CommandRun
  /** Output formatted for the model (head+tail truncated). */
  text: string
}

interface Live {
  run: CommandRun
  child: ChildProcess
  full: string
  timer?: NodeJS.Timeout
  done: Promise<void>
  finished: boolean
  killReason?: 'killed' | 'timeout'
  finish(status: CommandRun['status'], code: number | null): void
}

/** Runs shell commands for agents; keeps output for the UI terminal panel and the model. */
export class ProcessManager {
  private live = new Map<string, Live>()
  private runs: CommandRun[] = []

  constructor(
    private readonly getShell: () => ShellInfo,
    private readonly onUpdate: (run: CommandRun) => void
  ) {}

  list(): CommandRun[] {
    return this.runs.slice(-100)
  }

  restore(runs: CommandRun[]): void {
    this.runs = runs.map((r) => (r.status === 'running' ? { ...r, status: 'killed' as const } : r)).slice(-100)
  }

  get(id: string): CommandRun | undefined {
    return this.runs.find((r) => r.id === id)
  }

  /** Starts a command. Foreground: resolves when it exits or times out. Background: resolves immediately. */
  async start(opts: {
    agentId: string
    command: string
    cwd: string
    timeoutMs: number
    background: boolean
    signal?: AbortSignal
  }): Promise<RunResult> {
    const shell = this.getShell()
    const run: CommandRun = {
      id: randomUUID().slice(0, 8),
      agentId: opts.agentId,
      command: opts.command,
      cwd: opts.cwd,
      startedAt: Date.now(),
      status: 'running',
      background: opts.background,
      output: ''
    }
    this.runs.push(run)
    if (this.runs.length > 200) this.runs.splice(0, this.runs.length - 200)

    const child = spawn(shell.exe, shell.args(opts.command), {
      cwd: opts.cwd,
      env: {
        ...process.env,
        PAGER: 'cat',
        GIT_PAGER: 'cat',
        GIT_TERMINAL_PROMPT: '0',
        FORCE_COLOR: '0',
        NO_COLOR: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: shell.verbatim,
      detached: process.platform !== 'win32'
    })

    let resolveDone!: () => void
    const live: Live = {
      run,
      child,
      full: '',
      done: new Promise((r) => (resolveDone = r)),
      finished: false,
      finish: () => undefined
    }
    this.live.set(run.id, live)

    let pending = false
    const flushUi = (): void => {
      pending = false
      run.output = live.full.length > UI_BUFFER_LIMIT ? live.full.slice(-UI_BUFFER_LIMIT) : live.full
      this.onUpdate({ ...run })
    }
    // One decoder per stream: a multi-byte character split between two chunks must not turn into "�".
    const onData = (decoder: StringDecoder) => (buf: Buffer): void => {
      live.full += decoder.write(buf).replace(ANSI_RE, '')
      if (live.full.length > UI_BUFFER_LIMIT * 2) live.full = live.full.slice(-UI_BUFFER_LIMIT)
      if (!pending) {
        pending = true
        setTimeout(flushUi, 150)
      }
    }
    child.stdout?.on('data', onData(new StringDecoder('utf8')))
    child.stderr?.on('data', onData(new StringDecoder('utf8')))

    const finish = (status: CommandRun['status'], code: number | null): void => {
      if (live.finished) return
      live.finished = true
      run.status = status
      run.exitCode = code
      run.endedAt = Date.now()
      if (live.timer) clearTimeout(live.timer)
      flushUi()
      this.live.delete(run.id)
      resolveDone()
    }
    child.on('error', (err) => {
      live.full += `\n[failed to start: ${err.message}]`
      finish('error', null)
    })
    child.on('close', (code) => finish(live.killReason ?? 'done', code))
    live.finish = finish

    if (!opts.background) {
      live.timer = setTimeout(() => {
        this.kill(run.id, 'timeout')
      }, opts.timeoutMs)
      const onAbort = (): void => {
        this.kill(run.id, 'killed')
      }
      opts.signal?.addEventListener('abort', onAbort, { once: true })
      await live.done
      opts.signal?.removeEventListener('abort', onAbort)
      return { run: { ...run }, text: formatForModel(live.full, run) }
    }

    // Background: give it a moment to fail fast (e.g. a typo), then return.
    await Promise.race([live.done, new Promise((r) => setTimeout(r, 1500))])
    return {
      run: { ...run },
      text:
        run.status === 'running'
          ? `Started in background with id "${run.id}". Use command_output to check its output, kill_command to stop it.\n` +
            (live.full ? `Initial output:\n${truncate(live.full, 4000)}` : '')
          : formatForModel(live.full, run)
    }
  }

  output(id: string, tailChars = 8000): string | null {
    const live = this.live.get(id)
    const run = this.get(id)
    if (!run) return null
    const text = live ? live.full : run.output
    const status = run.status === 'running' ? 'still running' : `${run.status}, exit code ${run.exitCode ?? 'n/a'}`
    return `[${status}]\n${text.length > tailChars ? '…(earlier output truncated)…\n' + text.slice(-tailChars) : text || '(no output yet)'}`
  }

  kill(id: string, status: 'killed' | 'timeout' = 'killed'): boolean {
    const live = this.live.get(id)
    if (!live) return false
    live.killReason = status
    const pid = live.child.pid
    try {
      // Async: killing a process tree can take a while and must not freeze the main process.
      if (pid && process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => live.child.kill('SIGKILL'))
      else if (pid) process.kill(-pid, 'SIGKILL')
    } catch {
      live.child.kill('SIGKILL')
    }
    // If 'close' never arrives (orphaned pipes held by grandchildren), finish anyway.
    setTimeout(() => live.finish(status, null), 3000)
    return true
  }

  killAll(): void {
    for (const id of [...this.live.keys()]) this.kill(id)
  }

  /** foregroundOnly: interrupt the agent's current step but leave its dev servers and watchers running. */
  killByAgent(agentId: string, foregroundOnly = false): void {
    for (const [id, l] of this.live) if (l.run.agentId === agentId && !(foregroundOnly && l.run.background)) this.kill(id)
  }
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  const head = Math.floor(max * 0.3)
  return s.slice(0, head) + `\n…(${s.length - max} chars truncated)…\n` + s.slice(-(max - head))
}

function formatForModel(full: string, run: CommandRun): string {
  const out = truncate(full.trimEnd(), 30_000)
  const tail =
    run.status === 'timeout'
      ? '\n[timed out and killed - use background:true for long-running processes]'
      : run.status === 'killed'
        ? '\n[killed]'
        : `\n[exit code ${run.exitCode ?? 'n/a'}]`
  return (out || '(no output)') + tail
}
