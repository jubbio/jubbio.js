const http = require('node:http')
const path = require('node:path')
const { captureRelease } = require('../src/builtin-releases.cjs')
const { createBuiltinLoader } = require('../src/builtin-runtime-loader.cjs')
const { PlatformClient, createAppServer } = require('../src/index.cjs')
const { createOkey } = require('./okey.cjs')
const kind = process.env.APP_KIND || 'chess'
const definitions = {
  chess: require('./chess.cjs'),
  okey: createOkey('okey'),
  okey101: createOkey('101'),
  cooperative: require('./cooperative.cjs'),
}
if (!definitions[kind]) throw new Error('Unknown APP_KIND')
const platform = new PlatformClient({
  url: process.env.JUBBIO_PLATFORM_URL,
  key: process.env.JUBBIO_BACKEND_KEY,
  development: process.env.APP_DEVELOPMENT === 'true' && process.env.NODE_ENV !== 'production',
})
const versionDefinitions = Object.fromEntries(
    (process.env.APP_COMPATIBLE_VERSIONS || process.env.APP_VERSION || '1.0.0')
      .split(',')
      .map((version) => {
        if (!/^\d+\.\d+\.\d+$/.test(version))
          throw new Error('Invalid compatible application version')
        return [version, definitions[kind]]
      })
  )
const builtinMode = process.env.APP_BUILTIN_LIVE_UPDATES === 'true' && ['chess', 'okey', 'okey101'].includes(kind)
const workspace = path.resolve(__dirname, '../..')
const releaseRoot = process.env.APP_BUILTIN_RELEASE_ROOT || path.join(workspace, '.builtin-publishing/runtime-releases')
const loader = builtinMode ? createBuiltinLoader({
  root: releaseRoot,
  credentialsFile: process.env.APP_BUILTIN_CREDENTIALS_FILE || path.join(workspace, '.builtin-publishing/.env.builtin-games'),
  kind, platform, definitions: versionDefinitions,
}) : null
const limits = {}
for (const [name, option] of [
  ['APP_MAX_ROOMS', 'maxRooms'],
  ['APP_MAX_ROOMS_PER_GUILD', 'maxRoomsPerGuild'],
  ['APP_MAX_CONNECTIONS_PER_IP', 'maxConnectionsPerIp'],
  ['APP_MAX_UNAUTHENTICATED_PER_IP', 'maxUnauthenticatedPerIp'],
  ['APP_MAX_SOCKETS_PER_USER', 'maxSocketsPerUser'],
  ['APP_MAX_ROOMS_PER_USER', 'maxRoomsPerUser'],
])
  if (process.env[name]) limits[option] = Number(process.env[name])
if (process.env.APP_TRUST_PROXY) {
  const value = process.env.APP_TRUST_PROXY
  limits.trustProxy = value === 'true' ? true : value === 'false' ? false : value.split(',').map((entry) => entry.trim())
}
const runtime = createAppServer({
  platform,
  definitions: versionDefinitions,
  tickRate: 20,
  ...limits,
})
const server = http.createServer((request, response) => {
  if (request.url !== '/health') {
    response.writeHead(404).end()
    return
  }
  response.setHeader('Content-Type', 'application/json')
  response.end(JSON.stringify({ status: 'ready', rooms: runtime.roomCount, ...(loader?.health() || {}) }))
})
runtime.attach(server)
let refreshing = false
let refreshFailed = false
let refreshTimer
async function start() {
  if (loader) {
    // Seed the currently installed release once when upgrading an older deployment.
    const fs = require('node:fs/promises')
    for (const version of Object.keys(versionDefinitions)) {
      try { await fs.access(path.join(releaseRoot, version, 'release.json')) }
      catch (error) { if (error.code !== 'ENOENT') throw error; await captureRelease(workspace, releaseRoot, version) }
    }
    await loader.refresh()
    if (stopping) return
    refreshTimer = setInterval(async () => {
      if (refreshing || stopping) return
      refreshing = true
      try { await loader.refresh(); refreshFailed = false }
      catch {
        if (!refreshFailed) console.error('Builtin runtime release refresh failed; current rooms remain available')
        refreshFailed = true
      }
      finally { refreshing = false }
    }, 2000)
    refreshTimer.unref()
  }
  if (!stopping) server.listen(Number(process.env.PORT || 5020), process.env.APP_BIND_HOST || '127.0.0.1')
}
let stopping = false
const stop = async () => {
  if (stopping) return
  stopping = true
  clearInterval(refreshTimer)
  await runtime.close()
  await new Promise((resolve) => server.close(resolve))
}
process.on('SIGTERM', () => stop().catch(console.error))
process.on('SIGINT', () => stop().catch(console.error))
start().catch(async error => { console.error(error.message); await runtime.close(); process.exitCode = 1 })
