import type {
  AppSettings,
  ContextEconomyConfig,
  ApprovalDecision,
  CommandResult,
  CrewEvent,
  FileEntry,
  MemberConfig,
  ModelProfile,
  NewProfileInput,
  PermissionMode,
  ProjectMeta,
  ChatMessage
} from './types'

/** The API the preload script exposes to the renderer as `window.crew`. */
export interface CrewApi {
  // Library of model connections
  listProfiles(): Promise<ModelProfile[]>
  saveProfile(input: NewProfileInput, apiKey?: string): Promise<ModelProfile>
  deleteProfile(id: string): Promise<void>
  testProfile(id: string): Promise<CommandResult>

  // Settings
  getSettings(): Promise<AppSettings>
  saveSettings(patch: Partial<AppSettings>): Promise<AppSettings>

  // Projects
  listProjects(): Promise<ProjectMeta[]>
  createProject(name: string, workspace: string): Promise<ProjectMeta>
  openProject(id: string): Promise<void>
  closeProject(): Promise<void>
  deleteProject(id: string): Promise<void>
  pickFolder(): Promise<string | null>

  // Team
  addMember(profileId: string, overrides?: Partial<Pick<MemberConfig, 'name' | 'permission'>>): Promise<MemberConfig>
  removeMember(agentId: string): Promise<void>
  setPermission(agentId: string, mode: PermissionMode): Promise<void>
  setContextEconomy(agentId: string, config: ContextEconomyConfig): Promise<void>
  setDnd(agentId: string, on: boolean): Promise<void>
  setPaused(agentId: string, paused: boolean): Promise<void>
  stopAgent(agentId: string): Promise<void>
  wakeAgent(agentId: string): Promise<void>
  compactAgent(agentId: string, instructions?: string): Promise<void>
  clearAgent(agentId: string): Promise<void>

  // Chats
  sendMessage(chatId: string, text: string): Promise<CommandResult | null>
  createChat(name: string, members: string[]): Promise<string>
  loadOlderMessages(chatId: string, beforeSeq: number): Promise<{ messages: ChatMessage[]; hasMore: boolean }>
  markRead(chatId: string): Promise<void>

  // Approvals, processes
  resolveApproval(id: string, decision: ApprovalDecision, reason?: string): Promise<void>
  killCommand(id: string): Promise<void>

  // Workspace files
  listFiles(dir: string): Promise<FileEntry[]>
  readFile(path: string): Promise<{ text: string; truncated: boolean; binary: boolean }>
  openExternal(path: string): Promise<void>

  onEvent(listener: (event: CrewEvent) => void): () => void
}

export const IPC_EVENT = 'crew:event'
export const IPC_INVOKE = 'crew:invoke'
