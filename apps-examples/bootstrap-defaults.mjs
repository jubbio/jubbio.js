import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { validateManifest } from '@jubbio/apps/protocol'
import { inspectBundle } from '../apps-cli/src/bundle.mjs'
import { readAPIResponse } from './api-response.mjs'

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src')
const games = [
  { slug: 'chess', name: 'Satranç', capacity: 2, env: 'CHESS' },
  { slug: 'okey', name: 'Okey', capacity: 4, env: 'OKEY' },
  { slug: 'okey101', name: '101 Okey', capacity: 4, env: 'OKEY101' },
]
export async function bootstrapDefaults({
  request,
  endpoints,
  output,
  development = false,
  version = '1.0.0',
  onProgress = () => {},
}) {
  // Validate every endpoint before creating any application or writing credentials.
  const manifests = games.map((game) =>
    validateManifest(
      {
        schemaVersion: 1,
        name: game.name,
        version,
        entryPoint: 'index.html',
        capabilities: ['rooms'],
        room: { kind: 'turn_based', maxParticipants: game.capacity, spectators: true },
        backend: { mode: 'external', endpoint: endpoints[game.slug] },
        networkOrigins: [new URL(endpoints[game.slug]).origin],
      },
      development
    )
  )
  const statePath = `${output}.state.json`
  await fs.mkdir(path.dirname(output), { recursive: true })
  const lock = await fs.open(`${output}.lock`, 'wx', 0o600)
  try {
    let state = {}
    try {
      state = JSON.parse(await fs.readFile(statePath, 'utf8'))
    } catch (error) {
      if (error instanceof SyntaxError) throw Error('Oyun yayınlama ilerleme dosyası geçerli JSON değil. Dosya korundu; yedeğini kontrol edin, mevcut uygulama kimliklerini kaybetmemek için dosyayı silmeyin.')
      if (error.code !== 'ENOENT') throw error
    }
    const save = async () => {
      await fs.writeFile(`${statePath}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 })
      await fs.rename(`${statePath}.tmp`, statePath)
    }
    for (const [index, game] of games.entries()) {
      onProgress({ slug: game.slug, stage: 'build' })
      const manifest = manifests[index]
      const directory = path.join(path.dirname(output), '.builtin-app-bundles', game.slug)
      const bundleRoot = path.resolve(path.dirname(output), '.builtin-app-bundles')
      if (!path.resolve(directory).startsWith(bundleRoot + path.sep))
        throw new Error('Invalid generated bundle path')
      await fs.rm(directory, { recursive: true, force: true })
      await fs.mkdir(directory, { recursive: true })
      await build({
        entryPoints: [path.join(source, 'main.js')],
        bundle: true,
        format: 'esm',
        minify: true,
        splitting: true,
        outdir: directory,
        entryNames: 'main',
        chunkNames: 'chunks/[name]-[hash]',
      })
      for (const asset of ['style.css', 'okey.css', 'lobby.css', 'theme.css'])
        await fs.copyFile(path.join(source, asset), path.join(directory, asset))
      await fs.cp(path.join(source, 'fonts'), path.join(directory, 'fonts'), { recursive: true })
      await fs.writeFile(
        path.join(directory, 'index.html'),
        (await fs.readFile(path.join(source, 'index.html'), 'utf8')).replace('APP_KIND', game.slug)
      )
      await fs.writeFile(
        path.join(directory, 'app.manifest.json'),
        JSON.stringify(manifest, null, 2)
      )
      const bundle = await inspectBundle(directory, manifest.entryPoint)
      if (!state[game.slug]) {
        onProgress({ slug: game.slug, stage: 'create' })
        const app = await request('/api/v1/applications', {
          name: game.name,
          description: 'Jubbio hazır masa oyunu',
          is_public: true,
          gui_only: true,
        })
        if (!/^[1-9]\d{0,19}$/.test(String(app.id)))
          throw new Error('Application creation returned no ID')
        state[game.slug] = { applicationId: String(app.id) }
        await save()
      }
      const current = state[game.slug],
        base = `/api/v1/applications/${current.applicationId}/gui`
      const existing = (await request(`${base}/versions`, null, 'GET')).find(
        (row) => row.version === version
      )
      if (
        existing &&
        (existing.bundle_hash !== bundle.bundleHash ||
          !['draft', 'published'].includes(existing.status))
      )
        throw new Error(
          `${game.name}: existing version differs or is revoked; choose a new APP_BUILTIN_VERSION and retain old game workers`
        )
      if (existing?.status !== 'published') {
        onProgress({ slug: game.slug, stage: 'upload' })
        if (!existing)
          await request(`${base}/versions`, { manifest, bundleHash: bundle.bundleHash })
        if (!existing?.bundle_files)
          for (const file of bundle.files)
            await request(
              `/api/v1/apps/assets/${current.applicationId}/${version}?path=${encodeURIComponent(file.path)}`,
              await fs.readFile(path.join(directory, file.path)),
              'PUT',
              true
            )
        const { receipt } = await request(
          `/api/v1/apps/assets/${current.applicationId}/${version}/receipt`,
          { files: bundle.files }
        )
        onProgress({ slug: game.slug, stage: 'publish' })
        await request(`${base}/versions/${version}/publish`, { receipt })
      }
      // Backend keys expire after 30 days. Re-running near expiry produces a new
      // key without prematurely revoking the still-running previous worker.
      if (
        !current.backendKey ||
        !current.keyCreatedAt ||
        Date.now() - current.keyCreatedAt > 23 * 86400000
      ) {
        onProgress({ slug: game.slug, stage: 'backend-key' })
        const key = await request(
          `/api/v1/apps/applications/${current.applicationId}/backend-keys`,
          {}
        )
        if (!/^japp_[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(key.token))
          throw new Error('Invalid backend key response')
        current.backendKey = key.token
        current.keyCreatedAt = Date.now()
        await save()
      }
      onProgress({ slug: game.slug, stage: 'done' })
    }
    const catalog = games.map((game) => ({
      slug: game.slug,
      applicationId: state[game.slug].applicationId,
      version,
    }))
    const env = [
      `APP_BUILTIN_APPLICATIONS='${JSON.stringify(catalog)}'`,
      `APP_BUILTIN_VERSION=${version}`,
      ...games.map((game) => `JUBBIO_${game.env}_BACKEND_KEY=${state[game.slug].backendKey}`),
    ]
    await fs.writeFile(output, `${env.join('\n')}\n`, { mode: 0o600 })
    return catalog
  } finally {
    await lock.close()
    await fs.unlink(`${output}.lock`)
  }
}

async function main() {
  const development =
    process.env.APP_DEVELOPMENT === 'true' && process.env.NODE_ENV !== 'production'
  const base = new URL(process.env.JUBBIO_GATEWAY_URL || 'https://gateway.jubbio.com')
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (base.protocol !== 'https:' &&
      !(
        development &&
        base.protocol === 'http:' &&
        ['localhost', '127.0.0.1'].includes(base.hostname)
      ))
  )
    throw new Error('Set a trusted JUBBIO_GATEWAY_URL')
  if (!process.env.JUBBIO_ACCESS_TOKEN)
    throw new Error('Set JUBBIO_ACCESS_TOKEN locally from the operator developer session')
  const endpoints = Object.fromEntries(
    games.map((game, index) => [
      game.slug,
      process.env[`JUBBIO_${game.env}_BACKEND_URL`] ||
        (development ? `ws://127.0.0.1:${5021 + index}/rooms` : undefined),
    ])
  )
  if (Object.values(endpoints).some((value) => !value))
    throw new Error(
      'Set JUBBIO_CHESS_BACKEND_URL, JUBBIO_OKEY_BACKEND_URL and JUBBIO_OKEY101_BACKEND_URL to their public WSS endpoints'
    )
  const request = async (endpoint, body, method = 'POST', binary = false) => {
    const response = await fetch(new URL(endpoint, base), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${process.env.JUBBIO_ACCESS_TOKEN}`,
        'X-Client-Type': 'desktop',
        'Content-Type': binary ? 'application/octet-stream' : 'application/json',
      },
      ...(method === 'GET' ? {} : { body: binary ? body : JSON.stringify(body) }),
    })
    return readAPIResponse(response, method, endpoint)
  }
  const output = path.resolve(process.argv[2] || '../.env.builtin-games')
  await bootstrapDefaults({
    request,
    endpoints,
    output,
    development,
    version: process.env.APP_BUILTIN_VERSION || '1.0.0',
  })
  console.log(
    `Satranç, Okey ve 101 Okey yayınlandı. Yapılandırma dosyası: ${output}. Anahtarlar konsola yazılmadı.`
  )
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
