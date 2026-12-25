import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell, nativeTheme, type MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'
import { IPC_EVENT, IPC_INVOKE } from '@shared/ipc'
import type { CrewEvent } from '@shared/types'
import { tr } from '@shared/i18n'
import { CrewApp } from './app'
import type { Cipher } from './store/library'

let win: BrowserWindow | null = null
let crew: CrewApp | null = null

const cipher: Cipher = {
  available: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => (safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(plain).toString('base64') : 'raw:' + Buffer.from(plain).toString('base64')),
  decrypt: (data) => {
    if (data.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(data.slice(4), 'base64'))
    if (data.startsWith('raw:')) return Buffer.from(data.slice(4), 'base64').toString('utf8')
    return data
  }
}

function send(ev: CrewEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send(IPC_EVENT, ev)
}

/**
 * Replaces Electron's default menu: its Ctrl+W closes the whole window and Ctrl+R reloads the UI,
 * which loses the open project. Zoom, full screen and (on macOS) the standard editing keys stay.
 */
function setMenu(): void {
  const view: MenuItemConstructorOptions[] = [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }]
  if (!app.isPackaged) view.push({ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' })
  const template: MenuItemConstructorOptions[] = [{ label: 'View', submenu: view }]
  if (process.platform === 'darwin') template.unshift({ role: 'appMenu' }, { role: 'editMenu' })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow(): void {
  nativeTheme.themeSource = 'dark'
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 980,
    minHeight: 600,
    show: false,
    backgroundColor: '#111214',
    autoHideMenuBar: true,
    title: 'CrewBench',
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#111214', symbolColor: '#b4b7be', height: 39 },
    icon: join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // A covered window stops painting, and the screenshot hook would save a stale frame.
      backgroundThrottling: !process.env.CREWBENCH_SCREENSHOT
    }
  })
  win.once('ready-to-show', () => win?.show())
  // Dev/test hooks: auto-open a project and/or save a screenshot of the window, then quit.
  win.webContents.once('did-finish-load', () => {
    const openId = process.env.CREWBENCH_OPEN_PROJECT
    if (openId) setTimeout(() => void crew?.handlers().openProject(openId), 800)
    const shot = process.env.CREWBENCH_SCREENSHOT
    if (shot) {
      setTimeout(async () => {
        try {
          const img = await win!.webContents.capturePage()
          writeFileSync(shot, img.toPNG())
        } catch (err) {
          console.error('[screenshot] failed', err)
        }
        app.quit()
      }, Number(process.env.CREWBENCH_SCREENSHOT_DELAY ?? 3500))
    }
  })
  // Links in chat messages open in the system browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Nor does anything else replace the UI, e.g. a file dropped onto the window.
  const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  const page = join(__dirname, '../renderer/index.html')
  const home = new URL(devUrl ?? pathToFileURL(page).href)
  win.webContents.on('will-navigate', (e, url) => {
    const to = new URL(url)
    if (to.origin === home.origin && to.pathname === home.pathname) return
    e.preventDefault()
    if (/^https?:$/.test(to.protocol)) void shell.openExternal(url)
  })
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(page)
}

if (process.env.CREWBENCH_SCREENSHOT) app.disableHardwareAcceleration()

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.whenReady().then(() => {
  if (!gotLock) return
  setMenu()
  app.setAppUserModelId('dev.crewbench.app')
  crew = new CrewApp(
    process.env.CREWBENCH_DATA_DIR || join(app.getPath('userData'), 'data'),
    cipher,
    send,
    async () => {
      const res = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], title: tr('Project folder', 'Рабочая папка проекта') })
      return res.canceled ? null : res.filePaths[0] ?? null
    },
    async (p) => {
      await shell.openPath(p)
    }
  )
  const handlers = crew.handlers() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  ipcMain.handle(IPC_INVOKE, async (_e, method: string, args: unknown[]) => {
    const fn = handlers[method]
    if (!fn) throw new Error(`Unknown method ${method}`)
    return fn(...args)
  })
  createWindow()
})

app.on('before-quit', () => {
  crew?.shutdown()
})

app.on('window-all-closed', () => {
  app.quit()
})
