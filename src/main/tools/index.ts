import type { ToolSpec } from '../providers/types'
import { chatTools } from './chat'
import { execTools } from './exec'
import { fsTools } from './fs'
import { memoryTools } from './memory'
import type { ToolDef } from './types'

/**
 * The tool list is fixed for the lifetime of a conversation (permissions are enforced at call time,
 * not by hiding tools) - changing `tools` mid-conversation would break prompt caching and
 * invalidate preserved thinking on newer Claude models.
 */
export const ALL_TOOLS: ToolDef[] = [...chatTools, ...fsTools, ...execTools, ...memoryTools]

const BY_NAME = new Map(ALL_TOOLS.map((t) => [t.name, t]))

export function getTool(name: string): ToolDef | undefined {
  return BY_NAME.get(name)
}

export function toolSpecs(): ToolSpec[] {
  return ALL_TOOLS.map((t) => ({ name: t.name, description: t.description, schema: t.schema }))
}

export * from './types'
