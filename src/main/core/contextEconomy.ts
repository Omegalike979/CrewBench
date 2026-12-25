import type { ContextEconomyConfig, ProviderKind } from '@shared/types'
import { contextEconomyLimit } from '@shared/contextEconomy'
import { toolSpecs } from '../tools'
import type { Block, Msg, ToolSpec } from '../providers/types'
import type { PromptInput } from './prompt'
import { toAnthropicMessages } from '../providers/anthropic'
import { toOpenAIMessages } from '../providers/openai'
import { toResponsesInput } from '../providers/openaiResponses'

/** Offline estimate, deliberately more cautious than the normal character / 3.5 estimate. */
export function estimateEconomyTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3)
}

function severity(config: ContextEconomyConfig): number {
  return ['low', 'medium', 'moderate', 'high', 'very-high', 'extreme'].indexOf(config.level)
}

function signature(tool: ToolSpec, includeOptional: boolean): string {
  const properties = (tool.schema.properties ?? {}) as Record<string, unknown>
  const required = new Set((tool.schema.required ?? []) as string[])
  const args = Object.keys(properties).filter((key) => includeOptional || required.has(key))
  return `${tool.name}(${args.map((key) => key + (required.has(key) ? '' : '?')).join(',')})`
}

export function economyToolSpecs(_config: ContextEconomyConfig): ToolSpec[] {
  return [{
    name: 'crew_tool',
    description: 'Run a catalog operation. input is its argument object.',
    schema: {
      type: 'object',
      properties: { name: { type: 'string' }, input: { type: 'object' } },
      required: ['name', 'input']
    }
  }]
}

/** A fixed prompt for the current economy settings; its content never expands with history. */
export function economySystem(p: PromptInput, config: ContextEconomyConfig): string {
  const level = severity(config)
  const terse = level >= 3 || config.focus === 'system'
  const extreme = level === 5
  const meta = (text: string, limit = 96): string => text.replace(/[\r\n]/g, ' ').slice(0, limit)
  const catalog = toolSpecs().map((tool) => signature(tool, !extreme && config.focus !== 'tools')).join(';')
  const shell = p.shellName === 'powershell' ? 'PowerShell (use ;, no &&)' : p.shellName
  const essential = [
    `CrewBench agent @${meta(p.self.handle, 32)}. User instructions first; answer direct user messages in their chat and language. Plain text is private: use send_message; finish [idle] reason. No acknowledgement loops or rerunning completed actions.`,
    `Economy ON: ${contextEconomyLimit(config)} tokens; focus=${config.focus}. Be brief; read small ranges, grep first, avoid repeating output. Save decisions/tasks with memory_write; recall on demand. Old details are kept locally, not all replayed.`,
    `Shared workspace; read before edits; obey permissions/denials and resolve CONFLICT by rereading. Mode=${p.permission}. Shell=${shell}. Chats general, dm, groups; working gives notices; DND never mutes user/@mentions.`,
    `Call crew_tool({name,input}); argument names: ${catalog}.`
  ]
  if (extreme) return essential.join('\n')
  const context = terse
    ? `Project=${meta(p.projectName)}; team=${p.team.slice(0, 12).map((m) => '@' + meta(m.handle, 32)).join(',')}.`
    : `You are ${meta(p.self.name)}, working for ${meta(p.userName)} on ${meta(p.projectName)}. Workspace=${meta(p.workspace, 240)}; tools resolve relative paths there. Team: ${p.team.slice(0, 12).map((m) => `${meta(m.name, 32)} (@${meta(m.handle, 32)})`).join(', ')}. Choose roles and coordinate through chats.`
  essential.unshift(context)
  if (!terse) essential.push('Answer in the user\'s language. Current user requirements and unresolved work outrank chatter. memory_write(content) replaces private notes; memory_read(offset?,limit?) and memory_search(query,limit?) recall them. Use small limits, write only useful changes. read_file uses line offset/limit; run_command supports background/timeout_sec/cwd. update_todos entries use content and status (pending/in_progress/done). Do not repeat denied actions or already delivered messages. Tools perform work; an announcement does not.')
  else if (!extreme) essential.push('memory_write replaces notes; memory_read offset/limit are characters. Keep reads small. todos: content,status=pending/in_progress/done. Reply in the user\'s language.')
  return essential.join('\n')
}

export interface EconomyBudgetInput {
  history: Msg[]
  system: string
  tools: ToolSpec[]
  config: ContextEconomyConfig
  contextWindow: number
  maxOutputTokens: number
  memory?: string
  /** Explicit offline compaction also removes stale details below the hard ceiling. */
  force?: boolean
  provider?: ProviderKind
  openaiApi?: 'chat' | 'responses'
}

export interface EconomyBudgetResult {
  history: Msg[]
  inputTokens: number
  maxTokens: number
  trimmed: boolean
}

const OMITTED = '\n[Trimmed locally; recall memory or reread source.]'

/** Preserve both ends: requirements often start a block, while the latest status is at its end. */
function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= OMITTED.length) return '[trimmed]'.slice(0, Math.max(0, maxChars))
  const available = maxChars - OMITTED.length
  const head = Math.ceil(available * 0.7)
  return text.slice(0, head) + OMITTED + text.slice(-(available - head) || text.length)
}

function callText(block: Extract<Block, { type: 'tool_use' }>, maxChars: number): string {
  const name = block.name === 'crew_tool' ? String(block.input.name ?? block.name) : block.name
  const args = block.name === 'crew_tool' ? block.input.input : block.input
  return `[Completed ${name}] ${clip(JSON.stringify(args ?? {}), maxChars)}`
}

/**
 * A new prompt prefix cannot replay signed thinking from the old one. All completed tool rounds
 * become receipts, including the latest: adaptive Claude then has no unsigned pending round.
 * This is called only at request boundaries, after tools have finished, never to execute calls.
 */
export function rebuildEconomyEpoch(history: Msg[], resultChars = Number.MAX_SAFE_INTEGER, argsChars = Number.MAX_SAFE_INTEGER): Msg[] {
  const names = new Map<string, string>()
  for (const msg of history) for (const b of msg.content) if (b.type === 'tool_use')
    names.set(b.id, b.name === 'crew_tool' ? String(b.input.name ?? b.name) : b.name)
  const out: Msg[] = []
  for (let i = 0; i < history.length; i++) {
    const original = history[i]
    const content: Block[] = []
    for (const block of original.content) {
      if (block.type === 'thinking') continue
      if (block.type === 'tool_use') {
        content.push({ type: 'text', text: callText(block, argsChars) })
      } else if (block.type === 'tool_result') {
        content.push({ type: 'text', text: `[${block.is_error ? 'Tool error' : 'Tool result'}: ${names.get(block.tool_use_id) ?? block.tool_use_id}; completed round, do not rerun]\n${clip(block.content, resultChars)}` })
      } else content.push({ ...block })
    }
    if (content.length) out.push({ role: original.role, content })
  }
  return out
}

function pinnedIndex(history: Msg[]): number {
  // A current explicit user request is kept even when the most recent message is a tool result.
  for (let i = history.length - 1; i >= 0; i--)
    if (history[i].role === 'user' && history[i].content.some((b) => b.type === 'text' && /FROM THE USER/.test(b.text))) return i
  for (let i = history.length - 1; i >= 0; i--)
    if (history[i].role === 'user' && history[i].content.some((b) => b.type === 'text')) return i
  return Math.max(0, history.length - 1)
}

function groupStart(history: Msg[]): number {
  const last = history.length - 1
  if (last > 0 && history[last].content.some((b) => b.type === 'tool_result')) return last - 1
  return last
}

/**
 * Offline eviction. No summary request, token-count endpoint, or other paid model call is made.
 * The caller archives the source history before committing this bounded working history.
 */
export function budgetHistory(input: EconomyBudgetInput): EconomyBudgetResult {
  const { config, system, tools } = input
  const level = severity(config)
  const limit = Math.max(1, Math.min(contextEconomyLimit(config), input.contextWindow))
  const fixedTokens = estimateEconomyTokens(JSON.stringify({ system, tools })) + 32
  // Leaving headroom also limits a model's verbose reasoning/output at the stricter levels.
  const desiredOutput = Math.min(input.maxOutputTokens, Math.max(64, Math.floor(limit * (level >= 4 ? 0.12 : 0.2))))
  const maxTokens = Math.max(1, Math.min(desiredOutput, limit - fixedTokens - Math.min(80, Math.floor(limit * 0.08))))
  const inputLimit = limit - maxTokens
  const count = (history: Msg[]): number => {
    // Count what is replayed, rather than duplicating UI thinking/content and signed raw blocks.
    const replay = input.provider === 'anthropic' ? toAnthropicMessages(history)
      : input.provider === 'openai' ? input.openaiApi === 'responses' ? toResponsesInput(history) : toOpenAIMessages('', history)
        : history
    return fixedTokens + estimateEconomyTokens(JSON.stringify(replay))
  }
  const scale = config.focus === 'tools' ? 0.45 : 1
  const resultChars = Math.max(70, Math.floor((level === 5 ? 180 : limit * 0.12) * scale))
  const argsChars = Math.max(60, Math.floor((level === 5 ? 140 : limit * 0.09) * scale))
  const currentPin = pinnedIndex(input.history)
  const lastRound = groupStart(input.history)
  const messageChars = Math.max(80, Math.floor(limit * (config.focus === 'messages' ? 0.035 : 0.16)))
  const shortenMessages = config.focus === 'messages' && input.history.some((m, i) => i !== currentPin && i < lastRound && m.content.some((b) => b.type === 'text' && b.text.length > messageChars))
  // Prompt/schema/output reduction is already active. A fitting prefix is left byte-for-byte
  // intact, including signatures and encrypted reasoning, so savings do not destroy cache hits.
  const originalTokens = count(input.history)
  if (originalTokens <= inputLimit && !shortenMessages && !input.force)
    return { history: input.history, inputTokens: originalTokens, maxTokens, trimmed: false }

  const withoutMemory = input.history.filter((m) => !(m.content.length === 1 && m.content[0].type === 'text' && m.content[0].text.startsWith('[Private memory]\n')))
  let history = rebuildEconomyEpoch(withoutMemory, resultChars, argsChars)
  const pinBeforeClip = pinnedIndex(history)
  const roundBeforeClip = groupStart(history)
  for (let i = 0; i < history.length; i++) {
    if (i === pinBeforeClip || i >= roundBeforeClip) continue
    for (const b of history[i].content) if (b.type === 'text') b.text = clip(b.text, messageChars)
  }

  if (input.memory) {
    const memoryScale = config.focus === 'memory' ? 0.3 : 1
    const memoryChars = Math.max(0, Math.floor(Math.min(1200, limit * (level === 5 ? 0.02 : 0.05)) * memoryScale))
    if (memoryChars >= 40) history.unshift({ role: 'user', content: [{ type: 'text', text: '[Private memory]\n' + clip(input.memory, memoryChars) }] })
  }

  // Remove old messages; only the pinned request and newest complete tool round are protected.
  while (history.length > 1 && count(history) > inputLimit) {
    const pin = pinnedIndex(history)
    const keepFrom = Math.max(0, groupStart(history))
    const remove = history.findIndex((m, i) => i !== pin && i < keepFrom && !(m.content.length === 1 && m.content[0].type === 'text' && m.content[0].text.startsWith('[Private memory]\n')))
    if (remove < 0) break
    history.splice(remove, 1)
  }

  // The request can itself be larger than the limit. Keep its ends and reduce completed receipts.
  let pass = 0
  while (count(history) > inputLimit && pass++ < 30) {
    const pin = pinnedIndex(history)
    let largest: { index: number; block: number; chars: number; pinned: boolean } | undefined
    for (let i = 0; i < history.length; i++) {
      for (let j = 0; j < history[i].content.length; j++) {
        const b = history[i].content[j]
        const chars = b.type === 'text' ? b.text.length : b.type === 'tool_result' ? b.content.length : b.type === 'tool_use' ? JSON.stringify(b.input).length : 0
        const pinned = i === pin && b.type === 'text'
        // Small user requests must not be sacrificed to metadata from dozens of completed calls.
        const weighted = chars * (pinned ? 0.45 : 1)
        if (chars > (pinned ? 128 : 16) && (!largest || weighted > largest.chars * (largest.pinned ? 0.45 : 1))) largest = { index: i, block: j, chars, pinned }
      }
    }
    if (!largest) break
    const block = history[largest.index].content[largest.block]
    const chars = Math.max(8, Math.floor(largest.chars * 0.6))
    if (block.type === 'text') block.text = clip(block.text, chars)
    else if (block.type === 'tool_result') block.content = clip(block.content, chars)
    else if (block.type === 'tool_use') block.input = { _economy_receipt: clip(JSON.stringify(block.input), Math.max(0, chars - 30)) }
  }

  // Parallel-call metadata alone may exceed an extreme budget. Evict that entire completed round,
  // retaining one short receipt, rather than emit orphaned call ids or invalid partial tool JSON.
  if (count(history) > inputLimit) {
    const hadTools = input.history.some((m) => m.content.some((b) => b.type === 'tool_use'))
    const pin = pinnedIndex(history)
    history = [history[pin]]
    if (hadTools) history.push({ role: 'user', content: [{ type: 'text', text: 'Previous tool rounds completed; do not rerun. Results/errors archived; memory_search to check.' }] })
  }

  if (!history.length) history = [{ role: 'user', content: [{ type: 'text', text: 'Continue current work or [idle].' }] }]
  // Final bound for extremely long Unicode messages, whose bytes/token estimate exceeds chars.
  while (count(history) > inputLimit) {
    const texts = history.flatMap((m) => m.content.filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text'))
    const longest = texts.sort((a, b) => b.text.length - a.text.length)[0]
    if (!longest || longest.text.length < 2) break
    longest.text = clip(longest.text, Math.floor(longest.text.length / 2))
  }
  const inputTokens = count(history)
  if (inputTokens + maxTokens > limit)
    throw new Error(`Context economy budget is too small for the fixed prompt/tools (${inputTokens + maxTokens} > ${limit}).`)
  return { history, inputTokens, maxTokens, trimmed: JSON.stringify(history) !== JSON.stringify(input.history) }
}
