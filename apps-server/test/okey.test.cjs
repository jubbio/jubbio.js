const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createOkey, validateMeld, tiles } = require('../examples/okey.cjs')
const indicator = { color: 3, value: 12 } // black 13 is wild
const all = tiles(),
  tile = (color, value, copy = 0) => all.filter((t) => t.color === color && t.value === value)[copy]
const group = (kind, values) => ({ kind, tiles: values.map((t) => ({ id: t.id })) })
test('melds enforce colour uniqueness, fake/real joker semantics, and distinct Okey/101 wrap rules', () => {
  assert.throws(() =>
    validateMeld(group('set', [tile(0, 7), tile(0, 7, 1), tile(1, 7)]), all, indicator, 'okey')
  )
  const wrap = group('run', [tile(0, 12), tile(0, 13), tile(0, 1)])
  assert.equal(validateMeld(wrap, all, indicator, 'okey').score, 26)
  assert.throws(() => validateMeld(wrap, all, indicator, '101'))
  assert.throws(() =>
    validateMeld(group('run', [tile(0, 13), tile(0, 1), tile(0, 2)]), all, indicator, 'okey')
  )
  const wild = tile(3, 13)
  assert.throws(() =>
    validateMeld(group('run', [tile(0, 1), wild, tile(0, 3)]), all, indicator, 'okey')
  )
  assert.equal(
    validateMeld(
      {
        kind: 'run',
        tiles: [
          { id: tile(0, 1).id },
          { id: wild.id, as: { color: 0, value: 2 } },
          { id: tile(0, 3).id },
        ],
      },
      all,
      indicator,
      'okey'
    ).score,
    6
  )
  const fake = all.find((t) => t.falseJoker)
  assert.throws(() =>
    validateMeld(
      {
        kind: 'run',
        tiles: [
          { id: tile(0, 1).id },
          { id: fake.id, as: { color: 0, value: 2 } },
          { id: tile(0, 3).id },
        ],
      },
      all,
      indicator,
      'okey'
    )
  )
})
test('deals conserve all 106 tiles, conceal opponents hands, and enforce turn/draw/discard phases', () => {
  for (const variant of ['okey', '101']) {
    const app = createOkey(variant)
    let state = app.initialize()
    for (const userId of ['4', '5', '6', '7'])
      state = app.reduce(state, { name: 'ready' }, { userId })
    const held = Object.values(state.private).flatMap((value) => value.hand)
    const ids = [...held, ...state.internal.deck, state.public.indicator].map((t) => t.id)
    assert.equal(ids.length, 106)
    assert.equal(new Set(ids).size, 106)
    assert.equal(state.private['4'].hand.length, variant === '101' ? 22 : 15)
    const own = app.project(state, { userId: '4' })
    assert.equal(own.privateState.hand.length, state.private['4'].hand.length)
    assert.equal(own.publicState.deck, undefined)
    assert.throws(() =>
      app.reduce(
        structuredClone(state),
        { name: 'discard', data: { tileId: state.private['5'].hand[0].id } },
        { userId: '5' }
      )
    )
    const discarded = state.private['4'].hand[0].id
    state = app.reduce(state, { name: 'discard', data: { tileId: discarded } }, { userId: '4' })
    assert.equal(state.public.phase, 'draw')
    assert.equal(state.public.turn, 1)
    assert.throws(() =>
      app.reduce(
        structuredClone(state),
        { name: 'discard', data: { tileId: state.private['5'].hand[0].id } },
        { userId: '5' }
      )
    )
    state = app.reduce(state, { name: 'draw', data: { source: 'stock' } }, { userId: '5' })
    assert.equal(state.public.phase, 'discard')
    assert.throws(() =>
      app.reduce(
        structuredClone(state),
        { name: 'draw', data: { source: 'stock' } },
        { userId: '5' }
      )
    )
  }
})
test('101 opening requires 101 points, prevents reused tiles, and keeps a final discard', () => {
  const app = createOkey('101')
  let state = app.initialize()
  for (const userId of ['4', '5', '6', '7'])
    state = app.reduce(state, { name: 'ready' }, { userId })
  state.public.indicator = indicator
  const groups = [
    group(
      'run',
      [5, 6, 7, 8].map((v) => tile(0, v))
    ),
    group(
      'set',
      [0, 1, 2].map((c) => tile(c, 13))
    ),
    group(
      'run',
      [9, 10, 11].map((v) => tile(0, v))
    ),
    group(
      'set',
      [0, 1, 2].map((c) => tile(c, 2))
    ),
  ]
  const hand = groups.flatMap((g) => g.tiles).map((input) => all.find((t) => t.id === input.id))
  state.private['4'].hand = [...hand, tile(3, 1)]
  assert.throws(() =>
    app.reduce(
      structuredClone(state),
      { name: 'meld', data: { groups: groups.slice(0, 3) } },
      { userId: '4' }
    )
  )
  assert.throws(() =>
    app.reduce(
      structuredClone(state),
      { name: 'meld', data: { groups: [...groups, groups[0]] } },
      { userId: '4' }
    )
  )
  state = app.reduce(state, { name: 'meld', data: { groups } }, { userId: '4' })
  assert.equal(state.internal.opened['4'], 'melds')
  assert.equal(state.private['4'].hand.length, 1)
  state = app.reduce(state, { name: 'discard', data: { tileId: tile(3, 1).id } }, { userId: '4' })
  assert.equal(state.public.winner, '4')
  assert.equal(state.public.scores['4'], -101)
})
