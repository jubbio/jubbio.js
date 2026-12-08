const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const crypto = require('node:crypto')
const { WebSocket } = require('ws')
const { createAppServer } = require('../src/index.cjs')
const { captureRelease, loadRelease } = require('../src/builtin-releases.cjs')
const { createBuiltinLoader, fingerprint } = require('../src/builtin-runtime-loader.cjs')
test('immutable releases hot-load new rules while a live old room keeps its original rules', async () => {
  const parent = path.resolve(os.tmpdir()), workspace = await fs.mkdtemp(path.join(parent, 'jubbio-release-test-'))
  const releases = path.join(workspace, 'releases'), credentialsFile = path.join(workspace, '.env.games')
  const examples = path.join(workspace, 'apps-server/examples')
  await fs.mkdir(examples, { recursive: true })
  const libraryDirectory = path.join(workspace, 'node_modules/chess.js')
  await fs.mkdir(libraryDirectory, { recursive: true })
  await fs.writeFile(path.join(libraryDirectory, 'index.js'), 'exports.Chess = class Chess {}')
  const source = step => `module.exports={initialize:()=>({public:{n:0,step:${step}}}),reduce:s=>{s.public.n+=${step};return s},project:s=>({publicState:s.public,privateState:null})}`
  await fs.writeFile(path.join(examples, 'chess.cjs'), source(1))
  await fs.writeFile(path.join(examples, 'okey.cjs'), 'exports.createOkey=()=>require("./chess.cjs")')
  const key = `japp_${crypto.randomUUID()}.${crypto.randomBytes(32).toString('base64url')}`
  await fs.writeFile(credentialsFile, `JUBBIO_CHESS_BACKEND_KEY=${key}\n`)
  const versions = {}, saved = new Map(), sockets = []
  const platform = {
    key,
    introspect: async ticket => ({ purpose: 'room', roomId: ticket, applicationId: '1', version: ticket === 'old' ? '1.0.2' : '1.0.4', userId: '4', role: 'player', exp: Math.floor(Date.now()/1000)+60 }),
    room: async id => structuredClone(saved.get(id)),
    lease: async () => ({ holder: 'h', fence: 1, expiresAt: new Date(Date.now()+15000).toISOString() }),
    release: async () => {}, receipt: async () => null,
    commit: async (id, input) => { const row = saved.get(id); row.state = structuredClone(input.state); row.revision++; return { version: row.revision } },
  }
  const loader = createBuiltinLoader({ root: releases, credentialsFile, kind: 'chess', platform, definitions: versions })
  const runtime = createAppServer({ platform, definitions: versions })
  const server = http.createServer(); runtime.attach(server)
  const snapshot = socket => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off('message', listener); reject(Error('snapshot timeout')) }, 5000)
    const listener = bytes => { const message = JSON.parse(bytes); if (message.type === 'error') { clearTimeout(timer); socket.off('message', listener); reject(Error(message.code)); return }; if (message.type !== 'snapshot' && message.type !== 'delta') return; clearTimeout(timer); socket.off('message', listener); resolve(message.data) }
    socket.on('message', listener)
  })
  const join = async id => {
    saved.set(id, { id, application_id: '1', application_version: id === 'old' ? '1.0.2' : '1.0.4', created_by: '4', revision: 0, state: {}, members: [{ user_id: '4', role: 'player' }] })
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/rooms`); sockets.push(socket)
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    const ready = snapshot(socket); socket.send(JSON.stringify({ v: 1, type: 'join', ticket: id })); await ready
    return socket
  }
  try {
    const oldDigest = await captureRelease(workspace, releases, '1.0.2')
    await loader.refresh()
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const old = await join('old')
    await fs.writeFile(path.join(examples, 'chess.cjs'), source(10))
    await assert.rejects(() => captureRelease(workspace, releases, '1.0.2'), /Existing runtime version differs/)
    const nextDigest = await captureRelease(workspace, releases, '1.0.4')
    await loader.refresh()
    const fresh = await join('new')
    for (const socket of [old, fresh]) {
      const update = snapshot(socket)
      socket.send(JSON.stringify({ v: 1, type: 'command', requestId: crypto.randomUUID(), command: 'increment', data: {} }))
      await update
    }
    assert.equal(saved.get('old').state.public.n, 1)
    assert.equal(saved.get('new').state.public.n, 10)
    assert.deepEqual(loader.health().versions, { '1.0.2': oldDigest, '1.0.4': nextDigest })
    assert.equal(loader.health().keyFingerprint, fingerprint(key))
    const rotated = `japp_${crypto.randomUUID()}.${crypto.randomBytes(32).toString('base64url')}`
    await fs.writeFile(credentialsFile, `JUBBIO_CHESS_BACKEND_KEY=${rotated}\n`)
    await loader.refresh(); assert.equal(platform.key, rotated)
    await fs.appendFile(path.join(releases, '1.0.4/chess.cjs'), '\n// tampered')
    assert.throws(() => loadRelease(releases, '1.0.4'), /integrity/)
    assert.equal(versions['1.0.2'].initialize().public.step, 1)
  } finally {
    for (const socket of sockets) socket.terminate()
    await runtime.close()
    if (server.listening) await new Promise(resolve => server.close(resolve))
    if (path.dirname(workspace) !== parent || !path.basename(workspace).startsWith('jubbio-release-test-')) throw Error('Invalid test cleanup path')
    await fs.rm(workspace, { recursive: true, force: true })
  }
})
