// Seeds a demo data dir for UI screenshots: node scripts/seed-demo.mjs <dataDir> <workspaceDir>
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const out = join('out', 'tests', 'seed-demo.cjs')
await build({
  entryPoints: ['tests/seed-demo.ts'],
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
