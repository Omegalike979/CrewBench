import { contextBridge, ipcRenderer } from 'electron'
import { IPC_EVENT, IPC_INVOKE, type CrewApi } from '@shared/ipc'
import type { CrewEvent } from '@shared/types'

const methods = [
  'listProfiles',
  'saveProfile',
  'deleteProfile',
  'testProfile',
  'getSettings',
  'saveSettings',
  'listProjects',
  'createProject',
  'openProject',
  'closeProject',
  'deleteProject',
  'pickFolder',
  'addMember',
  'removeMember',
  'setPermission',
  'setContextEconomy',
  'setDnd',
  'setPaused',
  'stopAgent',
  'wakeAgent',
  'compactAgent',
  'clearAgent',
  'sendMessage',
  'createChat',
  'loadOlderMessages',
  'markRead',
  'resolveApproval',
  'killCommand',
  'listFiles',
  'readFile',
  'openExternal'
] as const

const api: Record<string, unknown> = {}
for (const m of methods)
  api[m] = async (...args: unknown[]) => {
    try {
      return await ipcRenderer.invoke(IPC_INVOKE, m, args)
    } catch (e) {
      // Electron wraps handler errors: "Error invoking remote method 'crew:invoke': Error: <the real text>".
      throw new Error((e as Error).message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''))
    }
  }
api.onEvent = (listener: (ev: CrewEvent) => void) => {
  const handler = (_: unknown, ev: CrewEvent): void => listener(ev)
  ipcRenderer.on(IPC_EVENT, handler)
  return () => ipcRenderer.removeListener(IPC_EVENT, handler)
}

contextBridge.exposeInMainWorld('crew', api as unknown as CrewApi)
