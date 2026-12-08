// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { createOkeyView, reconcileRack, moveRackTile } from '../src/okey-view.js'
const require = createRequire(import.meta.url)
const { createOkey } = require('../../apps-server/examples/okey.cjs')
const { tiles: allTiles } = require('../../apps-server/examples/okey.cjs')

it('retains local rack order across draws and removes discarded tiles', () => {
  expect(reconcileRack(['b', 'a', 'gone'], [{ id: 'a' }, { id: 'b' }, { id: 'new' }])).toEqual(['b', 'a', 'new'])
  expect(moveRackTile(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
  expect(moveRackTile(['a', 'b', 'c'], 'a', undefined)).toEqual(['b', 'c', 'a'])
})

it.each(['okey', '101'])('plays a real %s discard/draw turn through the tile table', async variant => {
  const engine = createOkey(variant)
  let state = engine.initialize(), viewer = '4'
  for (const userId of ['4', '5', '6', '7']) state = engine.reduce(state, { name: 'ready' }, { userId })
  const root = document.createElement('div')
  document.body.append(root)
  let view: any
  const render = () => view.render(state.public, { roomId: variant, role: 'player', privateState: state.private[viewer] })
  const command = vi.fn(async (name, data) => { state = engine.reduce(structuredClone(state), { name, data }, { userId: viewer }) })
  view = createOkeyView({ root, kind: variant === '101' ? 'okey101' : 'okey', user: () => ({ id: viewer }), displayName: id => `Player ${id}`, onRedraw: render, onCommand: command, onLeave: () => {} })
  try {
    render()
    const count = variant === '101' ? 22 : 15
    expect(root.querySelectorAll('.rack .tile')).toHaveLength(count)
    const tile = root.querySelector('.rack .tile') as HTMLButtonElement
    const id = tile.dataset.tileId
    tile.click()
    ;(root.querySelector('[aria-label="Taş at"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(state.public.turn).toBe(1))
    await vi.waitFor(() => expect(root.querySelectorAll('.rack .tile')).toHaveLength(count - 1))
    expect(command).toHaveBeenCalledWith('discard', { tileId: id })
    viewer = '5'; render()
    ;(root.querySelector('[aria-label="Ortadan çek"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(state.public.phase).toBe('discard'))
    expect(command).toHaveBeenCalledWith('draw', { source: 'stock' })
  } finally { view.dispose(); root.remove() }
})

it('never renders another player hand in spectator mode', () => {
  const root = document.createElement('div')
  const view = createOkeyView({ root, kind: 'okey', user: () => ({ id: 'spectator' }), displayName: id => id, onRedraw: () => {}, onCommand: vi.fn(), onLeave: () => {} })
  view.render({ indicator: { color: 0, value: 4 }, players: ['4'], handCounts: { '4': 15 } }, { roomId: 'a', role: 'spectator', privateState: { hand: [{ id: 'secret', color: 1, value: 7 }] } })
  expect(root.querySelector('.rack')).toBeNull()
  expect(root.querySelector('[data-tile-id="secret"]')).toBeNull()
  view.dispose()
})

it.each(['okey', '101'])('builds visible melds and submits a legal %s completion', async variant => {
  const engine = createOkey(variant)
  let state = engine.initialize()
  for (const userId of ['4', '5', '6', '7']) state = engine.reduce(state, { name: 'ready' }, { userId })
  state.public.indicator = { color: 3, value: 12 }
  const tiles = allTiles(), tile = (color, value) => tiles.find(t => t.color === color && t.value === value)
  const definitions = variant === 'okey'
    ? [[0, [1, 2, 3]], [1, [4, 5, 6]], [2, [7, 8, 9, 10]]]
    : [[0, [10, 11, 12, 13]], [1, [9, 10, 11, 12]], [2, [8, 9, 10, 11]]]
  const groups = definitions.map(([color, values]) => ({ kind: 'run', tiles: values.map(value => tile(color, value)) }))
  if (variant === 'okey') groups.push({ kind: 'set', tiles: [0, 1, 2, 3].map(color => tile(color, 11)) })
  const grouped = groups.flatMap(group => group.tiles)
  const other = variant === 'okey' ? [tile(0, 13)] : [tile(2, 12), ...tiles.filter(t => !t.falseJoker && !grouped.some(g => g.id === t.id) && t.id !== tile(2, 12).id).slice(0, 9)]
  state.private['4'].hand = [...grouped, ...other]
  const root = document.createElement('div')
  document.body.append(root)
  let view: any
  const render = () => view.render(state.public, { roomId: 'completion', role: 'player', privateState: state.private['4'] })
  const command = vi.fn(async (name, data) => { state = engine.reduce(structuredClone(state), { name, data }, { userId: '4' }) })
  view = createOkeyView({ root, kind: variant === '101' ? 'okey101' : 'okey', user: () => ({ id: '4' }), displayName: id => id, onRedraw: render, onCommand: command, onLeave: () => {} })
  try {
    render()
    for (const group of groups) {
      for (const tile of group.tiles) (root.querySelector(`.rack [data-tile-id="${tile.id}"]`) as HTMLButtonElement).click()
      const label = group.kind === 'set' ? 'Aynı sayı' : 'Seri yap'
      ;([...root.querySelectorAll('button')].find(button => button.textContent === label) as HTMLButtonElement).click()
    }
    expect(root.querySelectorAll('.ok-draft')).toHaveLength(groups.length)
    if (variant === 'okey') {
      ;(root.querySelector(`.rack [data-tile-id="${other[0].id}"]`) as HTMLButtonElement).click()
      ;(root.querySelector('[data-drop="finish"]') as HTMLButtonElement).click()
      await vi.waitFor(() => expect(state.public.status).toBe('round_finished'))
      expect(state.public.winningMelds).toHaveLength(4)
    } else {
      ;([...root.querySelectorAll('button')].find(button => button.textContent === 'Perleri aç') as HTMLButtonElement).click()
      await vi.waitFor(() => expect(state.public.melds).toHaveLength(3))
      await vi.waitFor(() => expect(root.querySelectorAll('.rack .tile')).toHaveLength(10))
      ;(root.querySelector(`.rack [data-tile-id="${other[0].id}"]`) as HTMLButtonElement).click()
      ;(root.querySelector('[data-drop="extend:2:end"]') as HTMLButtonElement).click()
      await vi.waitFor(() => expect(state.public.melds[2].tiles).toHaveLength(5))
    }
  } finally { view.dispose(); root.remove() }
})
