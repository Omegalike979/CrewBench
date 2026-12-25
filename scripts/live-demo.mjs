// Live UI demo with a scripted mock LLM: node scripts/live-demo.mjs <scratchDir> [screenshot.png]
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const out = join('out', 'tests', 'live-demo.cjs')
await build({
  entryPoints: ['tests/live-demo.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: out,
  packages: 'external',
  tsconfig: 'tsconfig.node.json',
  logLevel: 'warning'
})
const res = spawnSync(process.execPath, [out, ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(res.status ?? 1)
