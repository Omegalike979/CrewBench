import { num, str, type ToolDef } from './types'

/** These operations only touch this member's fixed CrewBench memory files, never workspace files. */
export const memoryTools: ToolDef[] = [
  {
    name: 'memory_write',
    description: 'Replace your private CrewBench memory notes with durable facts, user requirements and decisions. Stored outside the project, scoped to you and this project. Up to 100000 characters; no model request.',
    schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
    title: () => 'Save private project memory',
    permission: () => ({ kind: 'allow' }),
    async run(input, ctx) {
      ctx.agent.memory.write(str(input, 'content'))
      return { content: 'Memory notes saved. They replaced your previous notes; do not repeatedly save unchanged facts.' }
    }
  },
  {
    name: 'memory_read',
    description: 'Read your notes and latest saved pre-trim conversation. offset and limit are characters; default limit 6000, maximum 20000. Request only the small part you need.',
    schema: { type: 'object', properties: { offset: { type: 'integer' }, limit: { type: 'integer' } } },
    title: () => 'Read private project memory',
    permission: () => ({ kind: 'allow' }),
    async run(input, ctx) {
      return { content: ctx.agent.memory.read(num(input, 'offset', 0), num(input, 'limit', 6000)) }
    }
  },
  {
    name: 'memory_search',
    description: 'Find a literal phrase in your private notes, latest saved context and archived contexts. limit caps returned characters (default 6000, maximum 20000). Prefer this to reading all memory.',
    schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] },
    title: (input) => `Search memory: ${String(input.query ?? '').slice(0, 60)}`,
    permission: () => ({ kind: 'allow' }),
    async run(input, ctx) {
      return { content: ctx.agent.memory.search(str(input, 'query'), num(input, 'limit', 6000)) }
    }
  }
]
