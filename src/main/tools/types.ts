import type { Agent } from '../core/agent'
import type { ProjectRuntime } from '../core/project'

export interface ToolContext {
  project: ProjectRuntime
  agent: Agent
  signal: AbortSignal
}

export interface ToolOutcome {
  content: string
  isError?: boolean
  /** Unified diff shown in the UI activity feed (not sent to the model). */
  diff?: string
}

export type Permission =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; title: string; detail: string; scope?: string }

export interface ToolDef {
  name: string
  description: string
  schema: Record<string, unknown>
  /** Short human title for the activity feed, e.g. "Edit src/app.ts". */
  title(input: Record<string, unknown>, ctx: ToolContext): string
  permission?(input: Record<string, unknown>, ctx: ToolContext): Permission | Promise<Permission>
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome>
}

export class ToolInputError extends Error {}

export function str(input: Record<string, unknown>, key: string, required = true): string {
  const v = input[key]
  if (v === undefined || v === null) {
    if (required) throw new ToolInputError(`Missing required parameter "${key}"`)
    return ''
  }
  if (typeof v !== 'string') {
    if (typeof v === 'number' || typeof v === 'boolean') return String(v)
    throw new ToolInputError(`Parameter "${key}" must be a string`)
  }
  return v
}

export function num(input: Record<string, unknown>, key: string, fallback: number): number {
  const v = input[key]
  if (v === undefined || v === null || v === '') return fallback
  const n = Number(v)
  if (!Number.isFinite(n)) throw new ToolInputError(`Parameter "${key}" must be a number`)
  return n
}

export function bool(input: Record<string, unknown>, key: string): boolean {
  const v = input[key]
  return v === true || v === 'true'
}

export function strList(input: Record<string, unknown>, key: string): string[] {
  const v = input[key]
  if (v === undefined || v === null) return []
  if (typeof v === 'string') return v.split(/[,\s]+/).filter(Boolean)
  if (!Array.isArray(v)) throw new ToolInputError(`Parameter "${key}" must be an array of strings`)
  return v.map(String)
}
