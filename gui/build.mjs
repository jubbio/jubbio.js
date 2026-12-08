import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))
const workspace = path.dirname(here)
const require = createRequire(import.meta.url)
const tsc = require.resolve('typescript/bin/tsc')
const out = path.join(here, 'dist')
await fs.rm(out, { recursive: true, force: true })
await fs.mkdir(out, { recursive: true })

// Publish each prerequisite before compiling code that imports its public entry.
for (const [source, target] of [['apps', 'apps'], ['apps-host', 'host'], ['apps-react', 'react']]) {
  execFileSync(process.execPath, [tsc, '-p', path.join(workspace, source, 'tsconfig.json')], {
    stdio: 'inherit',
  })
  await fs.cp(path.join(workspace, source, 'dist'), path.join(out, target), { recursive: true })
}
await fs.cp(path.join(workspace, 'apps-cli/src'), path.join(out, 'cli'), { recursive: true })
await fs.cp(path.join(workspace, 'apps-server/src'), path.join(out, 'server/src'), { recursive: true })
await fs.cp(path.join(workspace, 'apps-server/examples'), path.join(out, 'server/examples'), { recursive: true })
await fs.copyFile(path.join(out, 'server/src/index.d.ts'), path.join(out, 'server/src/index.d.cts'))
await fs.chmod(path.join(out, 'cli/cli.mjs'), 0o755)
