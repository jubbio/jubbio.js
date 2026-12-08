import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import http from 'node:http'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { createLocalRunner } from '../../apps-cli/src/runner.mjs'
const require = createRequire(new URL('../../../auth-service/package.json', import.meta.url))
const knex = require('knex'),
  gui = require('./src/db/migrations/20261008010000_gui_application_versions'),
  platformMigration = require('./src/db/migrations/20261008020000_app_platform_state'),
  notificationMigration = require('./src/db/migrations/20261008030000_app_notifications')
const storageMigration = require('./src/db/migrations/20261008040000_app_storage_quota')
const { createPlatformRepository } = require('./src/app-platform/repository'),
  { createGrantIssuer } = require('./src/app-platform/grants'),
  { createPlatformService } = require('./src/app-platform/platform-service'),
  { createPlatformHTTP } = require('./src/app-platform/http-server'),
  {
    createNotificationRepository,
    createNotificationWorker,
  } = require('./src/app-platform/notifications')
const serverRequire = createRequire(new URL('../../apps-server/package.json', import.meta.url)),
  { PlatformClient, createAppServer } = serverRequire('./src/index.cjs')
const kind = process.argv[2] || 'todo',
  directory = path.resolve('dist', kind),
  manifest = JSON.parse(await fs.readFile(path.join(directory, 'app.manifest.json'), 'utf8'))
const version = process.env.APP_TEST_VERSION || '1.0.0'
if (!['1.0.0', '1.0.1', '1.0.2', '1.0.3'].includes(version)) throw new Error('Unknown test version')
manifest.version = version
if (!['todo', 'alarm', 'chess', 'okey', 'okey101', 'cooperative'].includes(kind))
  throw new Error('Unknown fixture')
if (manifest.backend.mode === 'external') {
  manifest.backend.endpoint = 'ws://127.0.0.1:5091/rooms'
  manifest.networkOrigins = ['ws://127.0.0.1:5091']
}
const url = new URL(process.env.APP_TEST_DATABASE_URL || '')
if (url.hostname !== '127.0.0.1' || url.pathname !== '/app_test')
  throw new Error('Only isolated app_test is permitted')
const schema = `smoke_${crypto.randomBytes(8).toString('hex')}`,
  admin = knex({ client: 'pg', connection: url.toString() })
await admin.raw('CREATE SCHEMA ??', [schema])
const db = knex({
  client: 'pg',
  connection: url.toString(),
  searchPath: [schema],
  pool: { min: 0, max: 10 },
})
await db.schema.createTable('applications', (t) => {
  t.bigInteger('id').primary()
  t.bigInteger('owner_id')
  t.boolean('is_active').defaultTo(true)
  t.boolean('is_public').defaultTo(true)
  t.timestamp('deleted_at')
})
await gui.up(db)
await platformMigration.up(db)
await require('./src/db/migrations/20261030010000_app_room_join_activity').up(db)
await notificationMigration.up(db)
await storageMigration.up(db)
await db('applications').insert({ id: '101', owner_id: '4', gui_enabled: true })
await db('application_gui_versions').insert({
  application_id: '101',
  version,
  manifest: JSON.stringify(manifest),
  manifest_hash: '0'.repeat(64),
  bundle_hash: '0'.repeat(64),
  status: 'published',
  created_by: '4',
})
const repo = createPlatformRepository(db),
  installed = await repo.install({
    id: crypto.randomUUID(),
    guild_id: '2',
    application_id: '101',
    version,
    capabilities: manifest.capabilities,
    network_origins: manifest.networkOrigins,
    installed_by: '4',
  })
const authority = {
  profile: async () => ({ id: '4', displayName: 'Fixture' }),
  scope: async (userId, guildId, channelId) => ({
    userId,
    guildId,
    channelId,
    installationId: installed.id,
    version,
    canUse: true,
    canManage: true,
    canManageGuild: true,
  }),
}
const { privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const grants = createGrantIssuer({ privateKey, issuer: 'http://127.0.0.1:5090' }),
  notifications = createNotificationRepository(db)
const assets = {
  socketURL: 'ws://127.0.0.1:5090/rooms',
  entryURL: () => 'http://127.0.0.1:5090/index.html',
}
const service = createPlatformService({
  repository: repo,
  authority,
  grants,
  assets,
  notifications,
})
const transport = createPlatformHTTP({
  service,
  repo,
  authority,
  grants,
  assets,
  database: db,
  internalToken: 'x'.repeat(32),
  origins: ['http://127.0.0.1:5030', 'http://127.0.0.1:5031'],
})
const server = http.createServer(transport.app)
transport.attach(server)
await new Promise((resolve) => server.listen(5090, '127.0.0.1', resolve))
const deliveredNotifications = []
const notificationWorker = createNotificationWorker({
  repository: notifications,
  authorize: (row) => service.notificationAllowed(row),
  publish: async (notification) => {
    deliveredNotifications.push(notification)
  },
})
transport.app.get('/test/notifications', (req, res) => {
  if (req.get('X-Test-Key') !== 'local-fixture-only') return res.sendStatus(403)
  res.json(deliveredNotifications)
})
let runtime = null,
  gameServer = null
const workerMode = process.argv.includes('--worker')
let worker = null,
  startWorker = null
if (manifest.backend.mode === 'external') {
  const key = await repo.createBackendKey('101'),
    definitions = {
      chess: serverRequire('./examples/chess.cjs'),
      okey: serverRequire('./examples/okey.cjs').createOkey('okey'),
      okey101: serverRequire('./examples/okey.cjs').createOkey('101'),
      cooperative: serverRequire('./examples/cooperative.cjs'),
    }
  if (workerMode) {
    startWorker = async () => {
      worker = spawn(process.execPath, ['examples/serve.cjs'], {
        cwd: path.resolve('../apps-server'),
        windowsHide: true,
        env: {
          ...process.env,
          APP_KIND: kind,
          APP_COMPATIBLE_VERSIONS: '1.0.0,1.0.1,1.0.2,1.0.3',
          APP_DEVELOPMENT: 'true',
          NODE_ENV: 'test',
          PORT: '5091',
          JUBBIO_PLATFORM_URL: 'http://127.0.0.1:5090',
          JUBBIO_BACKEND_KEY: key.token,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      let failure = ''
      worker.stderr.on('data', (chunk) => {
        failure += chunk.toString()
      })
      for (let index = 0; index < 40; index++) {
        try {
          if (
            (await fetch('http://127.0.0.1:5091/health', { signal: AbortSignal.timeout(300) })).ok
          )
            return
        } catch {}
        if (worker.exitCode !== null) throw new Error('Worker failed to start')
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw new Error('Worker health timeout')
    }
    await startWorker()
    transport.app.post('/test/restart-worker', async (req, res) => {
      if (req.get('X-Test-Key') !== 'local-fixture-only') {
        res.sendStatus(403)
        return
      }
      const previous = worker
      const exited = new Promise((resolve) => previous.once('exit', resolve))
      previous.kill('SIGKILL')
      await exited
      await startWorker()
      res.json({ restarted: true })
    })
  } else {
    runtime = createAppServer({
      platform: new PlatformClient({
        url: 'http://127.0.0.1:5090',
        key: key.token,
        development: true,
      }),
      definitions: {
        '1.0.0': definitions[kind],
        '1.0.1': definitions[kind],
        '1.0.2': definitions[kind],
        '1.0.3': definitions[kind],
      },
    })
    gameServer = http.createServer()
    runtime.attach(gameServer)
    await new Promise((resolve) => gameServer.listen(5091, '127.0.0.1', resolve))
  }
}
const scoped = async (endpoint, ticket, input, method = 'POST') => {
  const response = await fetch(`http://127.0.0.1:5090/api/v1/apps/${endpoint}`, {
    method,
    headers: { Authorization: `Bearer ${ticket}`, 'Content-Type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(input) }),
  })
  const body = await response.json()
  if (!response.ok) throw Object.assign(new Error(body.code), { code: body.code })
  return body.data
}
const benchmarkMode = process.argv.includes('--benchmark')
const runners = []
for (
  let index = 0;
  index < (benchmarkMode ? 0 : manifest.backend.mode === 'external' ? 4 : 1);
  index++
)
  runners.push(
    await createLocalRunner({
      directory,
      manifest,
      guildId: '2',
      channelId: '301',
      port: 5030 + index,
      control: async () =>
        service.launch({ id: String(4 + index), displayName: `Player ${index + 1}` }, '2', '301'),
      scoped,
    })
  )
console.log(`FIXTURE_READY ${kind} ${runners.map((runner) => runner.url).join(' ')}`)
let stopping = false
const stop = async () => {
  if (stopping) return
  stopping = true
  await notificationWorker.close()
  for (const runner of runners) await runner.close()
  if (worker && worker.exitCode === null) {
    const exited = new Promise((resolve) => worker.once('exit', resolve))
    worker.kill('SIGTERM')
    await exited
  }
  await runtime?.close()
  if (gameServer) await new Promise((resolve) => gameServer.close(resolve))
  await transport.close()
  await new Promise((resolve) => server.close(resolve))
  await db.destroy()
  await admin.raw('DROP SCHEMA ?? CASCADE', [schema])
  await admin.destroy()
}
process.on('SIGINT', () => stop().then(() => process.exit(0)))
process.on('SIGTERM', () => stop().then(() => process.exit(0)))
transport.app.post('/test/stop', (req, res) => {
  if (req.get('X-Test-Key') !== 'local-fixture-only') return res.sendStatus(403)
  res.json({ stopping: true })
  void stop().then(() => process.exit(0))
})

if (benchmarkMode) {
  try {
    const { benchmark } = await import('./benchmark.mjs')
    const result = await benchmark({ service, repo })
    await fs.mkdir(path.resolve('benchmark-results'), { recursive: true })
    await fs.writeFile(
      path.resolve('benchmark-results/cooperative.json'),
      JSON.stringify(result, null, 2)
    )
    console.log(JSON.stringify(result))
  } finally {
    await stop()
  }
}
