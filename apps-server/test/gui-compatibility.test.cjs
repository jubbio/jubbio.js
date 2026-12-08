const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  http = require('node:http')
const { WebSocket } = require('ws')
const { createAppServer } = require('../src/index.cjs'),
  chess = require('../examples/chess.cjs')
test('the unchanged chess engine serves old and new GUI rooms in the same worker', async () => {
  const rooms = new Map(
    ['1.0.0', '1.0.1', '1.0.2', '1.0.3','1.0.4'].map((version) => [
      version,
      {
        id: version,
        application_id: '1',
        application_version: version,
        created_by: '4',
        state: {},
        revision: 0,
        members: [],
      },
    ])
  )
  const runtime = createAppServer({
    maxRoomsPerUser: 8,
    definitions: { '1.0.0': chess, '1.0.1': chess, '1.0.2': chess, '1.0.3': chess,'1.0.4':chess },
    platform: {
      introspect: async (ticket) => ({
        purpose: 'room',
        roomId: ticket,
        applicationId: '1',
        version: ticket,
        userId: '4',
        role: 'player',
        exp: Math.floor(Date.now() / 1000) + 60,
      }),
      room: async (id) => structuredClone(rooms.get(id)),
      lease: async () => ({
        holder: 'fixture',
        fence: 1,
        expiresAt: new Date(Date.now() + 15000).toISOString(),
      }),
      release: async () => {},
      commit: async (id, input) => {
        const room = rooms.get(id)
        room.state = structuredClone(input.state)
        room.revision++
        return { version: room.revision }
      },
    },
  })
  const server = http.createServer()
  runtime.attach(server)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const clients = []
  try {
    for (const version of rooms.keys()) {
      const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/rooms`)
      clients.push(socket)
      await new Promise((resolve, reject) => {
        socket.once('open', resolve)
        socket.once('error', reject)
      })
      const snapshot = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Join timeout')), 2000)
        socket.once('message', (data) => {
          clearTimeout(timer)
          resolve(JSON.parse(data))
        })
      })
      socket.send(JSON.stringify({ v: 1, type: 'join', ticket: version }))
      const message = await snapshot
      assert.equal(message.type, 'snapshot')
      assert.equal(message.data.publicState.status, 'waiting')
      assert.equal(message.data.publicState.board.length, 8)
    }
    assert.equal(runtime.roomCount, 5)
    assert.equal(rooms.get('1.0.4').application_version,'1.0.4')
    assert.equal(rooms.get('1.0.0').application_version, '1.0.0')
    assert.equal(rooms.get('1.0.1').application_version, '1.0.1')
  } finally {
    clients.forEach((socket) => socket.terminate())
    await runtime.close()
    await new Promise((resolve) => server.close(resolve))
  }
})
