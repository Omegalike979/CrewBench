// Runs electron-vite with a clean environment. Some hosts (VS Code extensions, CI) export
// ELECTRON_RUN_AS_NODE=1, which makes Electron start as plain Node and crash on `app` being undefined.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
// Electron no longer downloads its binary on "npm install" but on first use, which electron-vite
// doesn't trigger: on a fresh clone it stops with "Electron uninstall". Asking for the path does.
if (process.argv[2] !== 'build') env.ELECTRON_EXEC_PATH ??= createRequire(import.meta.url)('electron')
const cli = fileURLToPath(new URL('../node_modules/electron-vite/bin/electron-vite.js', import.meta.url))
const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], { stdio: 'inherit', env })
child.on('exit', (code) => process.exit(code ?? 0))
