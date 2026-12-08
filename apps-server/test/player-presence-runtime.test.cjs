const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { WebSocket } = require('ws')
const { createAppServer } = require('../src/index.cjs')
const chess = require('../examples/chess.cjs')

test('real sockets publish a durable disconnect warning, recover and end the match on explicit departure', async () => {
  const state = chess.initialize({ created_by: '4' })
  state.runtime = { initialized: true }
  const saved = { id: 'r', application_id: '1', application_version: '1.0.0', created_by: '4', revision: 0,
    participants: [...['4', '5'].map(id => ({ id, role: 'player' })), { id: '6', role: 'spectator' }], state }
  const runtime = createAppServer({ definition: chess, reconnectGraceMs: 5000, platform: {
    introspect: async userId => ({ purpose: 'room', roomId: 'r', applicationId: '1', version: '1.0.0', userId, role: userId === '6' ? 'spectator' : 'player', exp: Math.floor(Date.now() / 1000) + 60 }),
    room: async () => structuredClone(saved),
    lease: async () => ({ holder: 'h', fence: 1, expiresAt: new Date(Date.now() + 15000).toISOString() }),
    release: async () => {}, receipt: async () => null,
    commit: async (_id, input) => { saved.state = structuredClone(input.state); return { version: ++saved.revision } },
  } })
  const server = http.createServer(), sockets = [], messages = []
  runtime.attach(server)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const wait = async predicate => {
    const until = Date.now() + 4000
    while (!predicate()) { if (Date.now() > until) throw Error('Presence update timeout'); await new Promise(resolve => setTimeout(resolve, 10)) }
  }
  const connect = async userId => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/rooms`)
    sockets.push(socket)
    const local = []
    socket.on('message', bytes => { const message = JSON.parse(bytes); messages.push(message); local.push(message) })
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    socket.send(JSON.stringify({ v: 1, type: 'join', ticket: userId }))
    await wait(() => local.some(message => message.type === 'snapshot'))
    return socket
  }
  try {
    await connect('4')
    await connect('6')
    assert.equal(saved.state.public.status, 'waiting', 'spectators must not start the match')
    const guest = await connect('5')
    assert.equal(saved.state.public.status, 'running', 'joining automatically readies both players')
    assert.deepEqual(saved.state.public.players, { w: '4', b: '5' })
    guest.terminate()
    await wait(() => saved.state.public.playerConnections?.['5'])
    assert.equal(saved.state.public.status, 'running')
    await connect('5')
    await wait(() => !saved.state.public.playerConnections?.['5'])
    assert.equal(saved.state.public.status, 'running')
    saved.participants = saved.participants.filter(player => player.id !== '5')
    await wait(() => saved.state.public.status === 'finished')
    assert.equal(saved.state.public.result, 'w wins by departure')
    assert.equal(saved.state.public.termination.reason, 'player_left')
    await wait(() => messages.some(message => (message.data?.publicState || message.data?.publicChanges)?.termination))
    await wait(() => messages.some(message => message.data?.participants?.length === 2 &&
      !message.data.participants.some(player => player.id === '5')))
    // A platform cleanup must reach clients even when the game reducer made no change.
    saved.state.public.termination = { reason: 'room_inactive', at: Date.now(), userIds: [] }
    saved.state.public.result = 'abandoned'
    saved.revision++
    await wait(() => messages.some(message =>
      (message.data?.publicState || message.data?.publicChanges)?.termination?.reason === 'room_inactive'))
  } finally {
    for (const socket of sockets) socket.terminate()
    await runtime.close()
    await new Promise(resolve => server.close(resolve))
  }
})
