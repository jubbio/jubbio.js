const { test } = require('node:test')
const assert = require('node:assert/strict')
const chess = require('../examples/chess.cjs')
test('custom room clocks initialize both players and award increment only for accepted moves', t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const timeControl = { mode: 'rapid', initialSeconds: 900, incrementSeconds: 10 }
  const state = chess.initialize({ state: { public: { timeControl } } })
  assert.deepEqual(state.public.remainingMs, { w: 900000, b: 900000 })
  for (const userId of ['4', '5']) chess.reduce(state, { name: 'ready' }, { userId })
  now += 3000
  chess.reduce(state, { name: 'move', data: { from: 'e2', to: 'e4' } }, { userId: '4' })
  assert.equal(state.public.remainingMs.w, 907000)
  assert.equal(state.public.deadlineAt, now + 900000)
  assert.throws(() => chess.reduce(state, { name: 'move', data: { from: 'd2', to: 'd4' } }, { userId: '4' }))
  assert.equal(state.public.remainingMs.w, 907000)
})
