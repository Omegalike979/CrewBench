import { promises as fs, existsSync, mkdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CrewApi } from '@shared/ipc'
import type { CrewEvent, FileEntry, MemberConfig, ProjectMeta } from '@shared/types'
import { setLanguage, tr } from '@shared/i18n'
import { ProjectRuntime } from './core/project'
import { createClient, ProviderError } from './providers'
import type { Cipher } from './store/library'
import { Library } from './store/library'
import { readJsonSync, removeDir, writeJsonSync } from './store/persist'
import { IGNORED_DIRS, isInside, resolvePath } from './tools/fs'

type Handlers = Omit<CrewApi, 'onEvent'>

/** App-level state: the model library, the project list and the currently open project. */
export class CrewApp {
  readonly library: Library
  private project: ProjectRuntime | null = null
  private projects: ProjectMeta[]

  constructor(
    private readonly root: string,
    private readonly cipher: Cipher,
    private readonly sink: (ev: CrewEvent) => void,
    private readonly pickFolderImpl: () => Promise<string | null>,
    private readonly openExternalImpl: (path: string) => Promise<void>
  ) {
    mkdirSync(root, { recursive: true })
    this.library = new Library(root, cipher)
    setLanguage(this.library.getSettings().language)
    this.projects = readJsonSync<ProjectMeta[]>(this.indexPath(), [])
  }

  private indexPath(): string {
    return join(this.root, 'projects', 'index.json')
  }

  private projectDir(id: string): string {
    return join(this.root, 'projects', id)
  }

  private saveIndex(): void {
    writeJsonSync(this.indexPath(), this.projects)
  }

  private requireProject(): ProjectRuntime {
    if (!this.project) throw new Error(tr('No project is open', 'Проект не открыт'))
    return this.project
  }

  shutdown(): void {
    this.project?.dispose()
    this.project = null
  }

  handlers(): Handlers {
    return {
      listProfiles: async () => this.library.list(),
      saveProfile: async (input, apiKey) => {
        const p = this.library.save(input, apiKey)
        if (apiKey?.trim() && !this.cipher.available())
          this.sink({ type: 'toast', level: 'warn', text: tr('System encryption is not available: the key was saved to disk unencrypted.', 'Системное шифрование недоступно: ключ сохранён на диске без шифрования.') })
        this.sink({ type: 'library', profiles: this.library.list() })
        return p
      },
      deleteProfile: async (id) => {
        this.library.delete(id)
        this.sink({ type: 'library', profiles: this.library.list() })
      },
      testProfile: async (id) => {
        const profile = this.library.get(id)
        if (!profile) return { ok: false, text: tr('Connection not found', 'Подключение не найдено') }
        const client = createClient(profile, this.library.apiKey(id))
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 60_000)
        const started = Date.now()
        try {
          const res = await client.complete({
            system: 'You are a connectivity check.',
            messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with exactly: OK' }] }],
            tools: [],
            maxTokens: 2048,
            signal: ctrl.signal
          })
          const text = res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('').trim()
          return { ok: true, text: tr(`Works (${Date.now() - started} ms): “${text.slice(0, 80) || '(empty reply)'}”`, `Работает (${Date.now() - started} мс): «${text.slice(0, 80) || '(пустой ответ)'}»`) }
        } catch (e) {
          const msg = e instanceof ProviderError ? e.message : (e as Error).message
          return { ok: false, text: msg }
        } finally {
          clearTimeout(timer)
        }
      },

      getSettings: async () => this.library.getSettings(),
      saveSettings: async (patch) => {
        const s = this.library.saveSettings(patch)
        setLanguage(s.language)
        this.project?.refreshShell()
        return s
      },

      listProjects: async () => [...this.projects].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt),
      createProject: async (name, workspace) => {
        if (!existsSync(workspace)) throw new Error(tr('Folder not found', 'Папка не найдена'))
        const meta: ProjectMeta = { id: randomUUID(), name: name.trim() || 'Project', workspace, createdAt: Date.now(), lastOpenedAt: Date.now() }
        this.projects.push(meta)
        this.saveIndex()
        writeJsonSync(join(this.projectDir(meta.id), 'project.json'), { meta, members: [], chats: [], userReadSeq: {} })
        return meta
      },
      openProject: async (id) => {
        const meta = this.projects.find((p) => p.id === id)
        if (!meta) throw new Error(tr('Project not found', 'Проект не найден'))
        this.project?.dispose()
        const runtime = new ProjectRuntime({ ...meta }, this.projectDir(id), this.library, (ev) => this.sink(ev))
        runtime.load()
        this.project = runtime
        meta.lastOpenedAt = Date.now()
        this.saveIndex()
        this.sink({ type: 'project:opened', snapshot: runtime.snapshot() })
        runtime.start()
      },
      closeProject: async () => {
        this.project?.dispose()
        this.project = null
        this.sink({ type: 'project:closed' })
      },
      deleteProject: async (id) => {
        if (this.project?.meta.id === id) {
          this.project.dispose()
          this.project = null
          this.sink({ type: 'project:closed' })
        }
        this.projects = this.projects.filter((p) => p.id !== id)
        this.saveIndex()
        await removeDir(this.projectDir(id))
      },
      pickFolder: () => this.pickFolderImpl(),

      addMember: async (profileId, overrides) => {
        const profile = this.library.get(profileId)
        if (!profile) throw new Error(tr('Connection not found', 'Подключение не найдено'))
        return this.requireProject().addMember(profile, overrides) as MemberConfig
      },
      removeMember: async (agentId) => this.requireProject().removeMember(agentId),
      setPermission: async (agentId, mode) => this.requireProject().setPermission(agentId, mode),
      setContextEconomy: async (agentId, config) => this.requireProject().setContextEconomy(agentId, config),
      setDnd: async (agentId, on) => this.requireProject().setDnd(agentId, on, 'user'),
      setPaused: async (agentId, paused) => this.requireProject().setPaused(agentId, paused),
      stopAgent: async (agentId) => this.requireProject().agent(agentId)?.stop(),
      wakeAgent: async (agentId) => this.requireProject().agent(agentId)?.scheduleWake(0),
      compactAgent: async (agentId, instructions) => this.requireProject().agent(agentId)?.requestCompact(instructions),
      clearAgent: async (agentId) => this.requireProject().clearAgent(agentId),

      sendMessage: async (chatId, text) => this.requireProject().sendUserMessage(chatId, text),
      createChat: async (name, members) => this.requireProject().userCreateChat(name, members),
      loadOlderMessages: async (chatId, beforeSeq) => this.requireProject().loadOlder(chatId, beforeSeq),
      markRead: async (chatId) => this.requireProject().markRead(chatId),

      resolveApproval: async (id, decision, reason) => this.requireProject().resolveApproval(id, decision, reason),
      killCommand: async (id) => {
        this.requireProject().processes.kill(id)
      },

      listFiles: async (dir) => {
        const p = this.requireProject()
        const abs = resolvePath(p.workspace, dir || '.')
        if (!isInside(p.workspace, abs)) return []
        const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => [])
        return entries
          .filter((e) => !(e.isDirectory() && (e.name === '.git' || e.name === 'node_modules')))
          .map<FileEntry>((e) => ({
            name: e.name,
            path: relative(p.workspace, join(abs, e.name)).split(sep).join('/'),
            dir: e.isDirectory()
          }))
          .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      },
      readFile: async (path) => {
        const p = this.requireProject()
        const abs = resolvePath(p.workspace, path)
        if (!isInside(p.workspace, abs)) throw new Error(tr('The file is outside the project folder', 'Файл вне рабочей папки'))
        const buf = await fs.readFile(abs)
        const binary = buf.subarray(0, 8000).includes(0)
        const limit = 1_000_000
        return { text: binary ? '' : buf.subarray(0, limit).toString('utf8'), truncated: buf.length > limit, binary }
      },
      openExternal: async (path) => {
        const p = this.requireProject()
        const abs = resolvePath(p.workspace, path || '.')
        if (!isInside(p.workspace, abs)) throw new Error(tr('The file is outside the project folder', 'Файл вне рабочей папки'))
        await this.openExternalImpl(abs)
      }
    }
  }
}

export { IGNORED_DIRS }
