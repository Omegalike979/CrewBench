import type { Todo } from '@shared/types'
import { bool, num, str, strList, type ToolDef } from './types'

export const sendMessageTool: ToolDef = {
  name: 'send_message',
  description:
    'Post a message to a chat. This is the ONLY way teammates and the user see what you say - your plain text output is private. ' +
    'Use @Handle to ping someone specific. chat: "general", "dm" (your private chat with the user), or a group chat name.',
  schema: {
    type: 'object',
    properties: {
      chat: { type: 'string', description: 'Chat name or id: "general", "dm", or a group chat.' },
      text: { type: 'string', description: 'Message text (Markdown supported).' }
    },
    required: ['chat', 'text']
  },
  title: (i) => `Message → #${String(i.chat ?? '').replace(/^#/, '')}`,
  async run(input, ctx) {
    const { project, agent } = ctx
    const chat = project.resolveChat(str(input, 'chat'), agent.id)
    if (!chat) return { content: `Unknown chat "${str(input, 'chat')}". Use list_chats to see your chats.`, isError: true }
    if (!project.canPost(chat, agent.id)) return { content: `You are not a member of #${chat.name}. Ask a member to invite you.`, isError: true }
    const text = str(input, 'text').trim()
    if (!text) return { content: 'Empty message.', isError: true }
    project.postMessage(chat.id, agent.id, text)
    agent.markReplied(chat.id)
    // Said right where the model decides what to do next: weaker models otherwise re-send the same message.
    return {
      content: `Sent to #${chat.name} - delivered, no need to send it again. Continue your work, or if there is nothing left to do right now, end your turn with "[idle] <reason>".`
    }
  }
}

export const readChatTool: ToolDef = {
  name: 'read_chat',
  description: 'Read messages from a chat. By default returns unread messages (or the latest ones if nothing is unread).',
  schema: {
    type: 'object',
    properties: {
      chat: { type: 'string' },
      limit: { type: 'integer', description: 'Max messages, default 30.' },
      history: { type: 'boolean', description: 'Ignore read position and return the latest `limit` messages.' }
    },
    required: ['chat']
  },
  title: (i) => `Read #${String(i.chat ?? '').replace(/^#/, '')}`,
  async run(input, ctx) {
    const { project, agent } = ctx
    const chat = project.resolveChat(str(input, 'chat'), agent.id)
    if (!chat) return { content: `Unknown chat "${str(input, 'chat')}".`, isError: true }
    if (!project.canRead(chat, agent.id)) return { content: `You are not a member of #${chat.name}.`, isError: true }
    const limit = Math.min(200, Math.max(1, num(input, 'limit', 30)))
    const all = project.messagesOf(chat.id)
    const lastSeen = agent.readSeq(chat.id)
    const unread = all.filter((m) => m.seq > lastSeen && m.author !== agent.id)
    const list = !bool(input, 'history') && unread.length > 0 ? all.filter((m) => m.seq > lastSeen).slice(-limit) : all.slice(-limit)
    if (all.length) agent.setReadSeq(chat.id, all[all.length - 1].seq)
    if (list.length === 0) return { content: `#${chat.name} has no messages yet.` }
    const header = unread.length > 0 && !bool(input, 'history') ? `${unread.length} unread in #${chat.name}:` : `Latest in #${chat.name}:`
    return { content: `${header}\n${list.map((m) => project.formatMessage(m, agent.id)).join('\n')}` }
  }
}

export const listChatsTool: ToolDef = {
  name: 'list_chats',
  description: 'List the chats you can see, with members and unread counts.',
  schema: { type: 'object', properties: {} },
  title: () => 'List chats',
  async run(_input, ctx) {
    const { project, agent } = ctx
    const lines = project.chatsVisibleTo(agent.id).map((c) => {
      const all = project.messagesOf(c.id)
      const unread = all.filter((m) => m.seq > agent.readSeq(c.id) && m.author !== agent.id).length
      const who =
        c.kind === 'general' ? 'everyone' : c.kind === 'dm' ? 'you + the user' : c.members.map((id) => '@' + project.memberHandle(id)).join(', ') + ' (+ the user can read)'
      const ref = c.kind === 'dm' ? 'dm' : c.id
      return `- #${c.name} [chat: "${ref}"] — ${who}${unread ? ` — ${unread} unread` : ''}${c.topic ? ` — topic: ${c.topic}` : ''}`
    })
    return { content: lines.join('\n') }
  }
}

export const createChatTool: ToolDef = {
  name: 'create_chat',
  description:
    'Create a separate chat with some teammates (for a sub-team, a focused discussion, pair work). ' +
    'You are added automatically. The user can always read every chat.',
  schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Short name, e.g. "security".' },
      members: { type: 'array', items: { type: 'string' }, description: 'Teammate handles, e.g. ["Kimi K3"] or ["@KimiK3"].' },
      topic: { type: 'string', description: 'Optional: what this chat is for.' }
    },
    required: ['name', 'members']
  },
  title: (i) => `Create chat #${String(i.name ?? '')}`,
  async run(input, ctx) {
    const { project, agent } = ctx
    const { ids, unknown } = project.resolveMembers(strList(input, 'members'))
    if (unknown.length) return { content: `Unknown teammate(s): ${unknown.join(', ')}. Handles: ${project.handleList()}`, isError: true }
    const chat = project.createChat(str(input, 'name'), [agent.id, ...ids], agent.id, str(input, 'topic', false) || undefined)
    return { content: `Created #${chat.name} (chat: "${chat.id}") with ${chat.members.map((id) => '@' + project.memberHandle(id)).join(', ')}. Members were notified.` }
  }
}

export const inviteTool: ToolDef = {
  name: 'invite_to_chat',
  description: 'Add teammates to a group chat you are in.',
  schema: {
    type: 'object',
    properties: { chat: { type: 'string' }, members: { type: 'array', items: { type: 'string' } } },
    required: ['chat', 'members']
  },
  title: (i) => `Invite to #${String(i.chat ?? '')}`,
  async run(input, ctx) {
    const { project, agent } = ctx
    const chat = project.resolveChat(str(input, 'chat'), agent.id)
    if (!chat || chat.kind !== 'group') return { content: 'Only group chats accept invitations.', isError: true }
    if (!chat.members.includes(agent.id)) return { content: `You are not a member of #${chat.name}.`, isError: true }
    const { ids, unknown } = project.resolveMembers(strList(input, 'members'))
    if (unknown.length) return { content: `Unknown teammate(s): ${unknown.join(', ')}.`, isError: true }
    const added = project.addToChat(chat.id, ids, agent.id)
    return { content: added.length ? `Added ${added.map((id) => '@' + project.memberHandle(id)).join(', ')}.` : 'Everyone is already a member.' }
  }
}

export const leaveChatTool: ToolDef = {
  name: 'leave_chat',
  description: 'Leave a group chat (you will stop receiving its messages).',
  schema: { type: 'object', properties: { chat: { type: 'string' } }, required: ['chat'] },
  title: (i) => `Leave #${String(i.chat ?? '')}`,
  async run(input, ctx) {
    const { project, agent } = ctx
    const chat = project.resolveChat(str(input, 'chat'), agent.id)
    if (!chat || chat.kind !== 'group') return { content: 'You can only leave group chats.', isError: true }
    project.leaveChat(chat.id, agent.id)
    return { content: `Left #${chat.name}.` }
  }
}

export const setStatusTool: ToolDef = {
  name: 'set_status',
  description:
    'Set where you are. "working" = heads-down on a task: chat activity reaches you only as short notices you may ignore. ' +
    'A chat name = you are in that conversation and receive its messages in full. Optionally add a short note about what you are doing.',
  schema: {
    type: 'object',
    properties: {
      status: { type: 'string', description: '"working" or a chat name (e.g. "general").' },
      note: { type: 'string', description: 'Optional, e.g. "building the DB schema".' }
    },
    required: ['status']
  },
  title: (i) => `Status → ${String(i.status ?? '')}`,
  async run(input, ctx) {
    const { project, agent } = ctx
    const status = str(input, 'status').trim().replace(/^#/, '')
    const note = str(input, 'note', false).trim() || undefined
    if (status.toLowerCase() === 'working') {
      agent.setLocation('working', note)
      return { content: 'Status: Working. Chat messages will arrive as brief notices; the user and direct @mentions still come through in full.' }
    }
    const chat = project.resolveChat(status, agent.id)
    if (!chat || !project.canRead(chat, agent.id)) return { content: `Unknown chat "${status}". Use "working" or one of your chats.`, isError: true }
    agent.setLocation(chat.id, note)
    return { content: `You are now in #${chat.name}.` }
  }
}

export const setDndTool: ToolDef = {
  name: 'set_dnd',
  description:
    'Do Not Disturb. When on, you stop getting notifications about chat messages - except messages from the user and direct @mentions of you.',
  schema: { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] },
  title: (i) => `Do Not Disturb ${bool(i, 'enabled') ? 'on' : 'off'}`,
  async run(input, ctx) {
    const on = bool(input, 'enabled')
    ctx.project.setDnd(ctx.agent.id, on, 'self')
    return { content: on ? 'Do Not Disturb is on.' : 'Do Not Disturb is off.' }
  }
}

export const teamStatusTool: ToolDef = {
  name: 'team_status',
  description: 'See every teammate: where they are, what they are doing, their current todo, and whether they are on Do Not Disturb.',
  schema: { type: 'object', properties: {} },
  title: () => 'Team status',
  async run(_input, ctx) {
    return { content: ctx.project.teamStatusText(ctx.agent.id) }
  }
}

export const updateTodosTool: ToolDef = {
  name: 'update_todos',
  description: 'Replace your personal todo list (visible to the user and to teammates via team_status). Keep at most one item in_progress.',
  schema: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done'] }
          },
          required: ['content', 'status']
        }
      }
    },
    required: ['todos']
  },
  title: () => 'Update todos',
  async run(input, ctx) {
    const raw = input.todos
    if (!Array.isArray(raw)) return { content: 'todos must be an array.', isError: true }
    const todos: Todo[] = raw.slice(0, 50).map((t) => {
      const o = (t ?? {}) as Record<string, unknown>
      const status = o.status === 'in_progress' || o.status === 'done' ? o.status : 'pending'
      return { content: String(o.content ?? '').slice(0, 300), status }
    })
    ctx.agent.setTodos(todos)
    const left = todos.filter((t) => t.status !== 'done').length
    return { content: `Todo list updated (${left} open).` }
  }
}

export const chatTools = [
  sendMessageTool,
  readChatTool,
  listChatsTool,
  createChatTool,
  inviteTool,
  leaveChatTool,
  setStatusTool,
  setDndTool,
  teamStatusTool,
  updateTodosTool
]
