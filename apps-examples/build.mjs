import { build } from 'esbuild'
import fs from 'node:fs/promises'
import path from 'node:path'
const kinds = ['todo', 'alarm', 'chess', 'okey', 'okey101', 'cooperative']
const endpoint = process.env.APP_EXAMPLE_BACKEND_URL || 'wss://games.example.com/rooms'
for (const kind of kinds) {
  const directory = path.resolve('dist', kind)
  if (!directory.startsWith(path.resolve('dist') + path.sep))
    throw new Error('Invalid generated bundle path')
  await fs.rm(directory, { recursive: true, force: true })
  await fs.mkdir(directory, { recursive: true })
  await build({
    entryPoints: ['src/main.js'],
    bundle: true,
    format: 'esm',
    minify: true,
    splitting: true,
    outdir: directory,
    entryNames: 'main',
    chunkNames: 'chunks/[name]-[hash]',
  })
  await fs.copyFile('src/style.css', path.join(directory, 'style.css'))
  await fs.copyFile('src/okey.css', path.join(directory, 'okey.css'))
  await fs.copyFile('src/lobby.css', path.join(directory, 'lobby.css'))
  await fs.copyFile('src/theme.css', path.join(directory, 'theme.css'))
  if (['chess', 'okey', 'okey101', 'cooperative'].includes(kind)) await fs.cp('src/fonts', path.join(directory, 'fonts'), { recursive: true })
  const html = (await fs.readFile('src/index.html', 'utf8'))
    .replace('APP_KIND', kind)
    .replace('    <link rel="stylesheet" href="./okey.css" />', ['okey', 'okey101'].includes(kind) ? '    <link rel="stylesheet" href="./okey.css" />' : '')
    .replace('    <link rel="stylesheet" href="./lobby.css" />', ['chess', 'okey', 'okey101', 'cooperative'].includes(kind) ? '    <link rel="stylesheet" href="./lobby.css" />' : '')
  await fs.writeFile(path.join(directory, 'index.html'), html)
  const managed = ['todo', 'alarm'].includes(kind)
  const manifest = {
    schemaVersion: 1,
    name: `Jubbio ${kind}`,
    version: '1.0.0',
    entryPoint: 'index.html',
    capabilities:
      kind === 'todo' ? ['documents'] : kind === 'alarm' ? ['jobs', 'notifications'] : ['rooms'],
    room: {
      kind: managed ? 'workspace' : kind === 'cooperative' ? 'realtime' : 'turn_based',
      maxParticipants: kind === 'chess' ? 2 : kind === 'cooperative' ? 8 : 4,
      spectators: true,
    },
    backend: managed ? { mode: 'managed' } : { mode: 'external', endpoint },
    networkOrigins: managed ? [] : [new URL(endpoint).origin],
  }
  await fs.writeFile(path.join(directory, 'app.manifest.json'), JSON.stringify(manifest, null, 2))
}
