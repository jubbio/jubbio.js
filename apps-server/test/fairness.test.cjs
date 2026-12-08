const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { WebSocket } = require('ws')
const { createAppServer } = require('../src/index.cjs')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return
    await wait(10)
  }
  assert.ok(check(), 'condition not met in time')
}

// Tickets look like `user:room`; rooms look like `guild/name` and may be finished.
function fixture(options = {}, finished = new Set()) {
  const released = []
  const platform = {
    introspect: async (ticket) => {
      const [userId, roomId] = ticket.split(':')
      return {
        purpose: 'room', roomId, applicationId: '1', version: '1.0.0', userId, role: 'player',
        exp: Math.floor(Date.now() / 1000) + 60,
      }
    },
    lease: async () => ({ holder: 'h', fence: 1, expiresAt: new Date(Date.now() + 15000).toISOString() }),
    room: async (id) => ({
      id, application_id: '1', application_version: '1.0.0', created_by: '1', revision: 0,
      guild_id: id.split('/')[0], participants: [],
      state: { runtime: { initialized: true }, public: { status: finished.has(id) ? 'finished' : 'playing' } },
    }),
    release: async (id) => { released.push(id) },
    commit: async () => ({ version: 1 }),
  }
  const runtime = createAppServer({
    platform,
    definition: {
      initialize: () => ({ public: {} }),
      reduce: (state) => state,
      project: (state) => ({ publicState: state.public, privateState: null }),
    },
    ...options,
  })
  const server = http.createServer()
  runtime.attach(server)
  const sockets = []
  const ready = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const open = async (headers) => {
    await ready
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/rooms`, { headers })
    ws.log = []
    ws.on('message', (bytes) => ws.log.push(JSON.parse(bytes)))
    ws.on('error', () => {})
    sockets.push(ws)
    const outcome = await new Promise((resolve) => {
      ws.once('open', () => resolve('open'))
      ws.once('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode) })
      ws.once('error', () => resolve('error'))
    })
    ws.outcome = outcome
    return ws
  }
  const join = (ws, ticket) => ws.send(JSON.stringify({ v: 1, type: 'join', ticket }))
  const stop = async () => {
    for (const ws of sockets) ws.terminate()
    await runtime.close()
    await new Promise((resolve) => server.close(resolve))
  }
  return { runtime, open, join, stop, released }
}
const codes = (ws) => ws.log.filter((m) => m.type === 'error').map((m) => m.code)

test('unauthenticated sockets are capped per client IP and released on close', async () => {
  const t = fixture({ maxUnauthenticatedPerIp: 2, maxConnectionsPerIp: 10, trustProxy: false })
  try {
    const a = await t.open(), b = await t.open(), c = await t.open()
    assert.equal(a.outcome, 'open')
    assert.equal(b.outcome, 'open')
    assert.equal(c.outcome, 429)
    t.join(a, 'u1:g/r1')
    await until(() => a.log.some((m) => m.type === 'snapshot'))
    assert.equal((await t.open()).outcome, 'open')
    b.terminate()
    await wait(100)
    assert.equal((await t.open()).outcome, 'open')
  } finally { await t.stop() }
})

test('total sockets per client IP are capped', async () => {
  const t = fixture({ maxConnectionsPerIp: 2, maxUnauthenticatedPerIp: 10, trustProxy: false })
  try {
    assert.equal((await t.open()).outcome, 'open')
    assert.equal((await t.open()).outcome, 'open')
    assert.equal((await t.open()).outcome, 429)
  } finally { await t.stop() }
})

test('unjoined sockets are closed after joinTimeoutMs', async () => {
  const t = fixture({ joinTimeoutMs: 100 })
  try {
    const ws = await t.open()
    const code = await new Promise((resolve) => ws.once('close', resolve))
    assert.equal(code, 4003)
  } finally { await t.stop() }
})

test('X-Forwarded-For is honoured only from a trusted peer', async () => {
  const trusted = fixture({ maxUnauthenticatedPerIp: 1 })
  try {
    assert.equal((await trusted.open({ 'x-forwarded-for': '203.0.113.1' })).outcome, 'open')
    assert.equal((await trusted.open({ 'x-forwarded-for': '203.0.113.2' })).outcome, 'open')
    assert.equal((await trusted.open({ 'x-forwarded-for': '203.0.113.1' })).outcome, 429)
    // A spoofed left-most entry cannot hide behind the proxy-appended right-most one.
    assert.equal((await trusted.open({ 'x-forwarded-for': '198.51.100.9, 203.0.113.3' })).outcome, 'open')
    assert.equal((await trusted.open({ 'x-forwarded-for': '198.51.100.10, 203.0.113.3' })).outcome, 429)
  } finally { await trusted.stop() }
  const untrusted = fixture({ maxUnauthenticatedPerIp: 1, trustProxy: false })
  try {
    assert.equal((await untrusted.open({ 'x-forwarded-for': '203.0.113.1' })).outcome, 'open')
    assert.equal((await untrusted.open({ 'x-forwarded-for': '203.0.113.2' })).outcome, 429)
  } finally { await untrusted.stop() }
  const listed = fixture({ maxUnauthenticatedPerIp: 1, trustProxy: ['10.0.0.0/8'] })
  try {
    // The peer is 127.0.0.1, which is not in the explicit list, so the header is ignored.
    assert.equal((await listed.open({ 'x-forwarded-for': '203.0.113.1' })).outcome, 'open')
    assert.equal((await listed.open({ 'x-forwarded-for': '203.0.113.2' })).outcome, 429)
  } finally { await listed.stop() }
})

test('a trusted proxy without X-Forwarded-For disables per-IP caps; untrusted peers stay capped', async () => {
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  const proxied = fixture({ maxUnauthenticatedPerIp: 1, maxConnectionsPerIp: 1 })
  try {
    for (let i = 0; i < 4; i++) assert.equal((await proxied.open()).outcome, 'open')
    assert.equal(warnings.length <= 1, true)
  } finally { console.warn = warn; await proxied.stop() }
  const direct = fixture({ maxUnauthenticatedPerIp: 1, trustProxy: false })
  try {
    assert.equal((await direct.open()).outcome, 'open')
    assert.equal((await direct.open()).outcome, 429)
  } finally { await direct.stop() }
})

test('repeated joins do not keep a finished room loaded', async () => {
  const t = fixture({ finishedRoomTtlMs: 300, maxUnauthenticatedPerIp: 50, maxConnectionsPerIp: 50 }, new Set(['g/done']))
  try {
    const a = await t.open()
    const closed = new Promise((resolve) => a.once('close', resolve))
    t.join(a, 'u1:g/done')
    await until(() => a.log.some((m) => m.type === 'snapshot'))
    const started = Date.now()
    while (Date.now() - started < 200) {
      const v = await t.open()
      t.join(v, `u${Math.random()}:g/done`)
      await wait(40)
      v.terminate()
    }
    await closed
    assert.equal(t.runtime.roomCount, 0)
    assert.ok(Date.now() - started < 1500)
  } finally { await t.stop() }
})

test('a user is limited in concurrent sockets and distinct live rooms', async () => {
  const t = fixture({ maxSocketsPerUser: 2, maxRoomsPerUser: 1, maxUnauthenticatedPerIp: 50, maxConnectionsPerIp: 50 })
  try {
    const a = await t.open(), b = await t.open(), c = await t.open(), d = await t.open()
    t.join(a, 'u1:g/r1')
    await until(() => a.log.some((m) => m.type === 'snapshot'))
    t.join(b, 'u1:g/r2')
    await until(() => codes(b).includes('RATE_LIMITED'))
    t.join(c, 'u1:g/r1')
    await until(() => c.log.some((m) => m.type === 'snapshot'))
    t.join(d, 'u1:g/r1')
    await until(() => codes(d).includes('RATE_LIMITED'))
    assert.equal(t.runtime.roomCount, 1)
    const e = await t.open()
    t.join(e, 'u2:g/r2')
    await until(() => e.log.some((m) => m.type === 'snapshot'))
    c.terminate()
    await wait(100)
    const f = await t.open()
    t.join(f, 'u1:g/r1')
    await until(() => f.log.some((m) => m.type === 'snapshot'))
  } finally { await t.stop() }
})

test('a guild cannot hold more than maxRoomsPerGuild loaded rooms and refused loads release their lease', async () => {
  const t = fixture({ maxRoomsPerGuild: 1, maxUnauthenticatedPerIp: 50, maxConnectionsPerIp: 50 })
  try {
    const a = await t.open(), b = await t.open(), c = await t.open()
    t.join(a, 'u1:g1/r1')
    await until(() => a.log.some((m) => m.type === 'snapshot'))
    t.join(b, 'u2:g1/r2')
    await until(() => codes(b).includes('RATE_LIMITED'))
    assert.deepEqual(t.released, ['g1/r2'])
    assert.equal(t.runtime.roomCount, 1)
    t.join(c, 'u3:g2/r3')
    await until(() => c.log.some((m) => m.type === 'snapshot'))
    assert.equal(t.runtime.roomCount, 2)
  } finally { await t.stop() }
})

test('finished rooms are evicted after the ttl even with connected sockets', async () => {
  const t = fixture({ finishedRoomTtlMs: 150 }, new Set(['g/done']))
  try {
    const ws = await t.open()
    const closed = new Promise((resolve) => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })))
    t.join(ws, 'u1:g/done')
    await until(() => ws.log.some((m) => m.type === 'snapshot'))
    assert.equal(t.runtime.roomCount, 1)
    const result = await closed
    assert.deepEqual(result, { code: 1000, reason: 'Room finished' })
    // The terminal ROOM_EXPIRED error keeps the SDK transport from reconnecting.
    assert.ok(ws.log.some((m) => m.type === 'error' && m.code === 'ROOM_EXPIRED' && !m.requestId))
    assert.equal(t.runtime.roomCount, 0)
    assert.deepEqual(t.released, ['g/done'])
  } finally { await t.stop() }
})
