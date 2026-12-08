import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const workspace = path.dirname(here)

test('packed GUI supports browser entries, Node server and CLI scaffolding', async () => {
  const fixture = await fs.mkdtemp(path.join(workspace, 'apps-server/.gui-package-test-'))
  try {
    const npmCli = process.env.npm_execpath
    assert.ok(npmCli, 'Run via npm test --workspace @jubbio/gui')
    const result = JSON.parse(execFileSync(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--json', '--pack-destination', fixture], { cwd: here, encoding: 'utf8' }))[0]
    assert.ok(result.files.some(file => file.path === 'dist/server/src/index.d.cts'))
    assert.ok(result.files.some(file => file.path === 'dist/cli/runner-client.js'))
    assert.ok(!result.files.some(file => /node_modules|\.test\.|build\.mjs/.test(file.path)))
    const installed = path.join(fixture, 'node_modules/@jubbio/gui')
    await fs.mkdir(installed, { recursive: true })
    execFileSync('tar', ['-xf', path.join(fixture, result.filename), '-C', installed, '--strip-components=1'])
    const source = path.join(fixture, 'browser.js')
    await fs.writeFile(source, `export * from '@jubbio/gui'; export * from '@jubbio/gui/react'; export * from '@jubbio/gui/host';`)
    const bundled = await build({ entryPoints: [source], bundle: true, platform: 'browser', format: 'esm', write: false, metafile: true })
    assert.ok(!Object.keys(bundled.metafile.inputs).some(file => /dist\/(server|cli)\//.test(file)))
    const server = execFileSync(process.execPath, ['-e', "const {createAppServer,PlatformClient}=require('@jubbio/gui/server'); if(typeof createAppServer!=='function'||typeof PlatformClient!=='function')process.exit(1)"], { cwd: fixture })
    assert.ok(server)
    execFileSync(process.execPath, ['--input-type=module', '-e', "import {createAppServer} from '@jubbio/gui/server'; if(typeof createAppServer!=='function')process.exit(1)"], { cwd: fixture })
    const types = path.join(fixture, 'consumer.mts')
    await fs.writeFile(types, `import {createJubbioApp} from '@jubbio/gui';
      import {JubbioAppProvider} from '@jubbio/gui/react';
      import {AppBridgeHost} from '@jubbio/gui/host';
      import server = require('@jubbio/gui/server');
      void [createJubbioApp, JubbioAppProvider, AppBridgeHost, server.createAppServer];`)
    execFileSync(process.execPath, [createRequire(import.meta.url).resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--target', 'ES2022', types], { cwd: fixture, stdio: 'pipe' })
    const cli = path.join(installed, 'cli.mjs')
    const app = path.join(fixture, 'my-app')
    execFileSync(process.execPath, [cli, 'init', app], { cwd: fixture })
    const manifest = JSON.parse(await fs.readFile(path.join(app, 'package.json'), 'utf8'))
    assert.deepEqual(manifest.dependencies, { '@jubbio/gui': '^0.1.0' })
    assert.equal(manifest.devDependencies, undefined)
    execFileSync(process.execPath, [cli, 'build', app], { cwd: fixture })
    execFileSync(process.execPath, [cli, 'validate', path.join(app, 'dist')], { cwd: fixture })
  } finally {
    await fs.rm(fixture, { recursive: true, force: true })
  }
})
