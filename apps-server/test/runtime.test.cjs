const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { WebSocket } = require('ws')
const { decode } = require('@msgpack/msgpack')
const read = (bytes, binary) => (binary ? decode(bytes) : JSON.parse(bytes))
const { createAppServer } = require('../src/index.cjs')
const chess = require('../examples/chess.cjs')

test('simulation checkpoints advance the delta sequence even when only the durable version changes', async () => {
  const saved = {
    id: 'r',
    application_id: '1',
    application_version: '1.0.0',
    created_by: '4',
    revision: 0,
    state: {},
    members: [],
  }
  let commits = 0
  const runtime = createAppServer({
    platform: {
      introspect: async () => ({
        purpose: 'room',
        roomId: 'r',
        applicationId: '1',
        version: '1.0.0',
        userId: '4',
        role: 'player',
        exp: Math.floor(Date.now() / 1000) + 60,
      }),
      lease: async () => ({
        holder: 'h',
        fence: 1,
        expiresAt: new Date(Date.now() + 15000).toISOString(),
      }),
      room: async () => structuredClone(saved),
      release: async () => {},
      commit: async (_id, input) => {
        saved.state = structuredClone(input.state)
        saved.revision++
        commits++
        return { version: saved.revision }
      },
    },
    definition: {
      initialize: () => ({ public: { time: 0 } }),
      reduce: (state) => state,
      tick: (state) => {
        state.public.time++
        return state
      },
      project: (state) => ({ publicState: state.public, privateState: null }),
    },
  })
  const server = http.createServer()
  runtime.attach(server)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/rooms`)
  const messages = []
  socket.on('message', (bytes, binary) => messages.push(read(bytes, binary)))
  try {
    await new Promise((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('error', reject)
    })
    socket.send(JSON.stringify({ v: 1, type: 'join', ticket: 'player', encoding: 'msgpack' }))
    await new Promise((resolve) => setTimeout(resolve, 1350))
    assert.ok(commits >= 2, 'a persisted simulation checkpoint must be observed')
    const deltas = messages.filter((message) => message.type === 'delta')
    assert.ok(deltas.length > 10)
    for (const message of deltas)
      assert.ok(message.data.sequence > message.data.baseSequence, JSON.stringify(message.data))
  } finally {
    socket.terminate()
    await runtime.close()
    await new Promise((resolve) => server.close(resolve))
  }
})

test('closing an app runtime releases its HTTP upgrade handler for replacement', async () => {
  const server = http.createServer()
  const create = () => createAppServer({ platform: {}, definition: chess })
  const first = create()
  first.attach(server)
  assert.equal(server.listenerCount('upgrade'), 1)
  assert.throws(() => first.attach(server), /already attached/)
  await first.close()
  assert.equal(server.listenerCount('upgrade'), 0)
  assert.throws(() => first.attach(server), /closed/)
  const replacement = create()
  replacement.attach(server)
  assert.equal(server.listenerCount('upgrade'), 1)
  await replacement.close()
  assert.equal(server.listenerCount('upgrade'), 0)
})
test('chess rejects out-of-turn and illegal moves and preserves checkmate after restore', () => {
  let state = chess.initialize()
  const white = { userId: '4' },
    black = { userId: '5' }
  state = chess.reduce(state, { name: 'ready' }, white)
  state = chess.reduce(state, { name: 'ready' }, black)
  assert.throws(() =>
    chess.reduce(structuredClone(state), { name: 'move', data: { from: 'e7', to: 'e5' } }, black)
  )
  assert.throws(() =>
    chess.reduce(structuredClone(state), { name: 'move', data: { from: 'e2', to: 'e5' } }, white)
  )
  for (const [from, to, actor] of [
    ['f2', 'f3', white],
    ['e7', 'e5', black],
    ['g2', 'g4', white],
    ['d8', 'h4', black],
  ])
    state = chess.reduce(structuredClone(state), { name: 'move', data: { from, to } }, actor)
  assert.equal(state.public.status, 'finished')
  assert.equal(state.public.result, 'b wins')
  assert.equal(state.internal.moves.length, 4)
  assert.throws(() => chess.reduce(state, { name: 'move', data: { from: 'a2', to: 'a3' } }, white))
})
test('chess clock expiry is server authoritative and survives state restore', () => {
  let state = chess.initialize()
  state = chess.reduce(state, { name: 'ready' }, { userId: '4' })
  state = chess.reduce(state, { name: 'ready' }, { userId: '5' })
  state.public.deadlineAt = Date.now() - 1
  const restored = JSON.parse(JSON.stringify(state))
  assert.equal(chess.tick(restored).public.result, 'b wins on time')
})
test('runtime isolates projections and replays durable receipts without reducing twice', async () => {
  const saved = {
    id: 'r',
    application_id: '1',
    application_version: '1.0.0',
    created_by: '4',
    revision: 0,
    state: {},
    members: [],
  }
  const receipts = new Map()
  let reductions = 0
  const platform = {
    introspect: async (ticket) => {
      if (!['player', 'spectator'].includes(ticket))
        throw Object.assign(new Error('Denied'), { code: 'UNAUTHENTICATED' })
      return {
        purpose: 'room',
        roomId: 'r',
        applicationId: '1',
        version: '1.0.0',
        userId: ticket === 'player' ? '4' : '5',
        role: ticket,
        exp: Math.floor(Date.now() / 1000) + 60,
      }
    },
    lease: async () => ({
      holder: 'h',
      fence: 1,
      expiresAt: new Date(Date.now() + 15000).toISOString(),
    }),
    release: async () => {},
    room: async () => structuredClone(saved),
    receipt: async (_id, input) => {
      const receipt = receipts.get(input.requestId)
      if (receipt && receipt.hash !== input.commandHash)
        throw Object.assign(new Error('Conflict'), { code: 'VERSION_CONFLICT' })
      return receipt?.result ?? null
    },
    commit: async (_id, input) => {
      saved.state = structuredClone(input.state)
      saved.revision++
      const result = { requestId: input.requestId, accepted: true, version: saved.revision }
      receipts.set(input.requestId, { hash: input.commandHash, result })
      return result
    },
  }
  const runtime = createAppServer({
    platform,
    definition: {
      initialize: () => ({ public: { count: 0 }, private: { 4: { hand: 'private' } } }),
      reduce: (state) => {
        reductions++
        state.public.count++
        return state
      },
      project: (state, actor) => ({
        publicState: state.public,
        privateState: state.private[actor.userId] || { secret: 'wrong' },
      }),
    },
  })
  const server = http.createServer()
  runtime.attach(server)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `ws://127.0.0.1:${server.address().port}/rooms`,
    clients = []
  const connect = async (ticket) => {
    const ws = new WebSocket(url)
    clients.push(ws)
    const messages = []
    ws.on('message', (bytes, binary) => messages.push(read(bytes, binary)))
    await new Promise((resolve) => ws.once('open', resolve))
    const initial = new Promise((resolve) =>
      ws.once('message', (bytes, binary) => resolve(read(bytes, binary)))
    )
    ws.send(JSON.stringify({ v: 1, type: 'join', ticket, encoding: 'msgpack' }))
    return { ws, messages, initial: await initial }
  }
  const command = async (client, input) =>
    new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Command timeout')), 2000)
      const listener = (bytes, binary) => {
        const message = read(bytes, binary)
        if (message.type === 'command_result' || message.type === 'error') {
          clearTimeout(timeout)
          client.ws.off('message', listener)
          resolve(message)
        }
      }
      client.ws.on('message', listener)
      client.ws.send(JSON.stringify({ v: 1, type: 'command', ...input }))
    })
  try {
    const player = await connect('player'),
      spectator = await connect('spectator')
    assert.equal(player.initial.data.privateState.hand, 'private')
    assert.equal(spectator.initial.data.privateState, null)
    const input = { requestId: 'request-1', command: 'increment', data: {} }
    const first = await command(player, input),
      replayed = await command(player, input)
    assert.deepEqual(first, replayed)
    assert.equal(reductions, 1)
    assert.equal(saved.state.public.count, 1)
    assert.ok(player.messages.some((message) => message.type === 'delta'))
    assert.equal(
      (await command(spectator, { ...input, requestId: 'forbidden' })).code,
      'PERMISSION_DENIED'
    )
    assert.ok(!JSON.stringify(spectator.messages).includes('"hand":"private"'))
    assert.ok(!JSON.stringify(spectator.messages).includes('"secret":"wrong"'))
  } finally {
    clients.forEach((socket) => socket.terminate())
    await runtime.close()
    await new Promise((resolve) => server.close(resolve))
  }
})
