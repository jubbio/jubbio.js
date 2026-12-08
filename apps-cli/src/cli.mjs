#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import { build } from 'esbuild'
import { validateManifest } from '@jubbio/apps/protocol'
import { inspectBundle } from './bundle.mjs'
import { createLocalRunner } from './runner.mjs'
const [command, ...args] = process.argv.slice(2)
const development = process.env.APP_DEVELOPMENT === 'true'
const readManifest = async (directory) =>
  validateManifest(
    JSON.parse(await fs.readFile(path.join(directory, 'app.manifest.json'), 'utf8')),
    development
  )
async function api(endpoint, body, method = 'POST', binary = false) {
  const base = new URL(process.env.JUBBIO_GATEWAY_URL || 'https://gateway.jubbio.com')
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (base.protocol !== 'https:' &&
      !(
        development &&
        ['localhost', '127.0.0.1'].includes(base.hostname) &&
        base.protocol === 'http:'
      ))
  )
    throw new Error('Use a trusted HTTPS gateway URL')
  const token = process.env.JUBBIO_ACCESS_TOKEN
  if (!token)
    throw new Error(
      'Set JUBBIO_ACCESS_TOKEN from your developer session; tokens are never put in command arguments or bundle files'
    )
  const response = await fetch(new URL(endpoint, base), {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Client-Type': 'desktop',
      'Content-Type': binary ? 'application/octet-stream' : 'application/json',
    },
    ...(method === 'GET' ? {} : { body: binary ? body : JSON.stringify(body) }),
  })
  const result = await response.json()
  if (!response.ok || result.success === false)
    throw new Error(result.code || `Request failed (${response.status})`)
  return result.data
}
async function main() {
  if (command === 'init') {
    const directory = path.resolve(args[0] || 'my-jubbio-app')
    await fs.mkdir(directory, { recursive: true })
    const files = {
      'package.json': JSON.stringify(
        {
          name: 'my-jubbio-app',
          private: true,
          type: 'module',
          scripts: { build: 'jubbio-app build' },
          dependencies: { '@jubbio/apps': '^0.1.0' },
          devDependencies: { '@jubbio/apps-cli': '^0.1.0' },
        },
        null,
        2
      ),
      'app.manifest.json': JSON.stringify(
        {
          schemaVersion: 1,
          name: 'My app',
          version: '1.0.0',
          entryPoint: 'index.html',
          capabilities: ['documents'],
          room: { kind: 'workspace', maxParticipants: 8, spectators: true },
          backend: { mode: 'managed' },
          networkOrigins: [],
        },
        null,
        2
      ),
      'index.html':
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><p id="status">Connecting…</p><script type="module" src="./main.js"></script></body></html>',
      'src/main.js':
        "import {createJubbioApp} from '@jubbio/apps';\nconst app=createJubbioApp();\nawait app.connect();\ndocument.querySelector('#status').textContent=`Hello ${app.context.user.displayName}`;\nwindow.addEventListener('pagehide',()=>app.dispose(),{once:true});\n",
    }
    for (const [file, text] of Object.entries(files)) {
      const filename = path.join(directory, file)
      await fs.mkdir(path.dirname(filename), { recursive: true })
      await fs.writeFile(filename, text, { flag: 'wx' })
    }
    console.log(`Created ${directory}`)
    return
  }
  if (command === 'build') {
    const directory = path.resolve(args[0] || '.'),
      manifest = await readManifest(directory),
      out = path.join(directory, 'dist')
    await fs.mkdir(out, { recursive: true })
    await build({
      entryPoints: [path.join(directory, 'src/main.js')],
      bundle: true,
      format: 'esm',
      minify: true,
      outfile: path.join(out, 'main.js'),
    })
    await fs.copyFile(path.join(directory, 'index.html'), path.join(out, 'index.html'))
    for (const file of ['style.css'])
      try {
        await fs.copyFile(path.join(directory, file), path.join(out, file))
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    await fs.writeFile(path.join(out, 'app.manifest.json'), JSON.stringify(manifest, null, 2))
    const bundle = await inspectBundle(out, manifest.entryPoint)
    console.log(`Built ${bundle.files.length} files (${bundle.bytes} bytes)`)
    return
  }
  if (command === 'validate') {
    const directory = path.resolve(args[0] || 'dist'),
      manifest = await readManifest(directory),
      bundle = await inspectBundle(directory, manifest.entryPoint)
    console.log(JSON.stringify({ manifest, bundle }, null, 2))
    return
  }
  if (command === 'publish') {
    const [id, directoryArg = 'dist'] = args
    if (!/^[1-9]\d{0,19}$/.test(id || '')) throw new Error('publish requires an application ID')
    const directory = path.resolve(directoryArg),
      manifest = await readManifest(directory),
      bundle = await inspectBundle(directory, manifest.entryPoint),
      base = `/api/v1/applications/${id}/gui`
    const versions = await api(`${base}/versions`, null, 'GET'),
      existing = versions.find((row) => row.version === manifest.version)
    if (existing && (existing.status !== 'draft' || existing.bundle_hash !== bundle.bundleHash))
      throw new Error('Version is immutable; increment the manifest version')
    if (!existing) await api(`${base}/versions`, { manifest, bundleHash: bundle.bundleHash })
    if (!existing?.bundle_files)
      for (const file of bundle.files) {
        const content = await fs.readFile(path.join(directory, file.path))
        if (content.length !== file.bytes) throw new Error('Bundle changed during publish')
        await api(
          `/api/v1/apps/assets/${id}/${manifest.version}?path=${encodeURIComponent(file.path)}`,
          content,
          'PUT',
          true
        )
      }
    const { receipt } = await api(`/api/v1/apps/assets/${id}/${manifest.version}/receipt`, {
      files: bundle.files,
    })
    await api(`${base}/versions/${manifest.version}/publish`, { receipt })
    console.log(`Published ${id} ${manifest.version}`)
    return
  }
  if (command === 'install') {
    const [id, version, guildId] = args
    if (!/^[1-9]\d{0,19}$/.test(id || '') || !/^[1-9]\d{0,19}$/.test(guildId || ''))
      throw new Error('install requires application ID, version and guild ID')
    const versions = await api(`/api/v1/applications/${id}/gui/versions`, null, 'GET'),
      release = versions.find((row) => row.version === version && row.status === 'published')
    if (!release) throw new Error('Published version is required')
    const installed = await api(`/api/v1/apps/guilds/${guildId}/installations`, {
      applicationId: id,
      version,
      approvedCapabilities: release.manifest.capabilities,
    })
    console.log(`Installed ${installed.id}; choose it when creating an app channel`)
    return
  }
  if (command === 'bind') {
    const [guildId, channelId, installationId, version] = args
    if (
      !/^[1-9]\d{0,19}$/.test(guildId || '') ||
      !/^[1-9]\d{0,19}$/.test(channelId || '') ||
      !/^[a-f0-9-]{36}$/.test(installationId || '') ||
      !version
    )
      throw new Error('bind requires guild ID, channel ID, installation ID and version')
    await api(
      `/api/v1/guilds/${guildId}/channels/${channelId}`,
      { app_installation_id: installationId, app_version: version },
      'PUT'
    )
    console.log('Channel version changed; active rooms retain their pinned version')
    return
  }
  if (command === 'backend-key') {
    const [id] = args
    if (!/^[1-9]\d{0,19}$/.test(id || '')) throw new Error('backend-key requires an application ID')
    const key = await api(`/api/v1/apps/applications/${id}/backend-keys`, {})
    console.log(JSON.stringify(key))
    return
  }
  if (command === 'dev') {
    const [directoryArg = 'dist', guildId, channelId] = args,
      directory = path.resolve(directoryArg),
      manifest = await readManifest(directory)
    const base = new URL(
      process.env.JUBBIO_APP_SERVICE_URL ||
        process.env.JUBBIO_GATEWAY_URL ||
        'https://gateway.jubbio.com'
    )
    if (
      base.username ||
      base.password ||
      (base.protocol !== 'https:' &&
        !(
          development &&
          ['localhost', '127.0.0.1'].includes(base.hostname) &&
          base.protocol === 'http:'
        ))
    )
      throw new Error('Use a trusted app service URL')
    const scoped = async (endpoint, ticket, body, method = 'POST') => {
      const response = await fetch(new URL(`/api/v1/apps/${endpoint}`, base), {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${ticket}`, 'Content-Type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
      })
      const result = await response.json()
      if (!response.ok || result.success === false)
        throw Object.assign(new Error(result.code || 'SERVICE_UNAVAILABLE'), {
          code: result.code || 'SERVICE_UNAVAILABLE',
        })
      return result.data
    }
    const runner = await createLocalRunner({
      directory,
      manifest,
      guildId,
      channelId,
      control: api,
      scoped,
    })
    console.log(`Authenticated local runner: ${runner.url}`)
    process.on('SIGINT', () => runner.close())
    process.on('SIGTERM', () => runner.close())
    return
  }
  console.log(
    'jubbio-app init [directory] | build [directory] | validate [dist] | publish <appId> [dist] | install <appId> <version> <guildId> | dev <dist> <guildId> <channelId>'
  )
}
main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
