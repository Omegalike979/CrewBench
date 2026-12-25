// Bundles the TypeScript tests with esbuild (resolving the @shared alias) and runs them with node:test.
// Usage: npm test [-- <file name part>...], e.g. npm test -- core
import { build } from 'esbuild'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const only = process.argv.slice(2)
const tests = readdirSync('tests').filter((f) => f.endsWith('.test.ts') && (only.length === 0 || only.some((o) => f.startsWith(o))))
const outdir = join('out', 'tests')
await build({
  entryPoints: tests.map((f) => join('tests', f)),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outdir,
  outExtension: { '.js': '.cjs' },
  packages: 'external',
  tsconfig: 'tsconfig.node.json',
  logLevel: 'warning'
})
const files = tests.map((f) => join(outdir, f.replace(/\.ts$/, '.cjs')))
const res = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], { stdio: 'inherit' })
process.exit(res.status ?? 1)
