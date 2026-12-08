const { test } = require('node:test')
const assert = require('node:assert/strict')
const { reconcilePlayerPresence } = require('../src/player-presence.cjs')
const chess = require('../examples/chess.cjs')
const { createOkey } = require('../examples/okey.cjs')
const members = ['4', '5'].map(id => ({ id, role: 'player' }))
function game() {
  const state = chess.initialize()
  chess.reduce(state, { name: 'ready' }, { userId: '4' })
  chess.reduce(state, { name: 'ready' }, { userId: '5' })
  return state
}
const check = (state, overrides = {}, definition = chess) => reconcilePlayerPresence(state, definition, {
  members, connected: new Set(['4']), now: 1000, graceMs: 30000, ...overrides,
})
test('a disconnect produces a persistent deadline, and polls never extend it', () => {
  const state = game(), next = check(state)
  assert.equal(next.public.status, 'running')
  assert.equal(next.public.playerConnections['5'].reconnectUntil, 31000)
  assert.equal(state.public.playerConnections, undefined, 'canonical state is not mutated before commit')
  assert.equal(check(JSON.parse(JSON.stringify(next)), { now: 20000 }), undefined)
  const expired = check(next, { now: 31000 })
  assert.equal(expired.public.status, 'finished')
  assert.equal(expired.public.result, 'w wins by departure')
  assert.equal(expired.public.termination.reason, 'disconnect_timeout')
})
test('reconnecting or retaining another authenticated tab prevents a forfeit', () => {
  const disconnected = check(game())
  const restored = check(disconnected, { now: 20000, connected: new Set(['4', '5']) })
  assert.deepEqual(restored.public.playerConnections, {})
  assert.equal(restored.public.status, 'running')
  assert.equal(check(restored, { now: 40000, connected: new Set(['4', '5']) }), undefined)
})
test('explicit departure ends chess immediately, even while an old socket is still open', () => {
  const next = check(game(), { members: [members[0]], connected: new Set(['4', '5']) })
  assert.equal(next.public.result, 'w wins by departure')
  assert.equal(next.public.termination.reason, 'player_left')
})
test('simultaneous disconnect expiry does not award a win to an absent opponent', () => {
  const next = check(game(), { connected: new Set() })
  assert.equal(check(next, { connected: new Set(), now: 31000 }).public.result, 'abandoned')
})
test('a waiting seat is released and spectators never count as player presence', () => {
  const state = chess.initialize()
  chess.reduce(state, { name: 'ready' }, { userId: '5' })
  const next = check(state, { members: [{ id: '5', role: 'spectator' }] })
  assert.deepEqual(next.public.players, {})
  assert.equal(next.public.status, 'waiting')
})
test('missing authoritative metadata and finished games cannot cause new forfeits', () => {
  assert.equal(check(game(), { members: undefined }), undefined)
  const state = game(); state.public.status = 'finished'
  assert.equal(check(state, { members: [] }), undefined)
})
for (const variant of ['okey', '101']) test(`${variant} ends an interrupted match without inventing a round winner or scores`, () => {
  const definition = createOkey(variant), state = definition.initialize()
  for (const id of ['4', '5', '6', '7']) definition.reduce(state, { name: 'ready' }, { userId: id })
  const scores = structuredClone(state.public.scores)
  const next = check(state, { members: ['4', '6', '7'].map(id => ({ id, role: 'player' })), connected: new Set(['4', '6', '7']) }, definition)
  assert.equal(next.public.status, 'finished')
  assert.equal(next.public.winner, null)
  assert.deepEqual(next.public.scores, scores)
  assert.deepEqual(next.public.termination.userIds, ['5'])
  assert.throws(() => definition.reduce(next, { name: 'next_round' }, { userId: '4' }))
})
