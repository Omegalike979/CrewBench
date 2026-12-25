import { createHash, randomUUID } from 'node:crypto'

// What a Claude Code request looks like on the wire. Relays that only accept "known" coding-agent
// clients (AgentRouter and similar) check these. Headers from the profile's extraHeaders still win,
// so a newer version string can be set there without a code change.

export const CLAUDE_CODE_VERSION = '2.1.0'

/** Claude Code always sends this as the first system block; relays often validate it. */
export const CLAUDE_CODE_SYSTEM = "You are Claude Code, Anthropic's official CLI for Claude."

export const CLAUDE_CODE_BETAS = ['claude-code-20250219', 'interleaved-thinking-2025-05-14']

export function claudeCodeHeaders(): Record<string, string> {
  return {
    'User-Agent': `claude-cli/${CLAUDE_CODE_VERSION} (external, cli)`,
    'x-app': 'cli',
    'anthropic-dangerous-direct-browser-access': 'true'
  }
}

/** `metadata.user_id` in Claude Code's format: stable per profile, new session per client. */
export function claudeCodeUserId(profileId: string): string {
  const user = createHash('sha256').update(`crewbench:${profileId}`).digest('hex')
  return `user_${user}_account__session_${randomUUID()}`
}
