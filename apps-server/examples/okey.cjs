'use strict'
const crypto = require('node:crypto')
const fail = () => {
  throw Object.assign(new Error('Illegal okey action'), { code: 'BAD_REQUEST' })
}
const tiles = () => {
  const result = []
  for (let color = 0; color < 4; color++)
    for (let value = 1; value <= 13; value++)
      for (let copy = 0; copy < 2; copy++)
        result.push({ id: String(result.length), color, value, falseJoker: false })
  for (let i = 0; i < 2; i++)
    result.push({ id: String(result.length), color: null, value: null, falseJoker: true })
  return result
}
const shuffle = (deck) => {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1)
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return deck
}
const joker = (indicator) => ({ color: indicator.color, value: (indicator.value % 13) + 1 })
const isWild = (tile, indicator) =>
  !tile.falseJoker && tile.color === joker(indicator).color && tile.value === joker(indicator).value
function face(tile, indicator, as) {
  const wild = isWild(tile, indicator),
    effective = tile.falseJoker ? joker(indicator) : tile
  if (wild) {
    if (
      !as ||
      !Number.isInteger(as.color) ||
      as.color < 0 ||
      as.color > 3 ||
      !Number.isInteger(as.value) ||
      as.value < 1 ||
      as.value > 13
    )
      fail()
    return { id: tile.id, color: as.color, value: as.value, wild: true }
  }
  if (as && (as.color !== effective.color || as.value !== effective.value)) fail()
  return { id: tile.id, color: effective.color, value: effective.value, wild: false }
}
function validateMeld(group, hand, indicator, variant) {
  if (
    !group ||
    !Array.isArray(group.tiles) ||
    group.tiles.length > 13 ||
    !['set', 'run', 'pair'].includes(group.kind)
  )
    fail()
  const used = new Set(),
    mapped = group.tiles.map((input) => {
      if (!input || typeof input.id !== 'string' || used.has(input.id)) fail()
      used.add(input.id)
      const tile = hand.find((tile) => tile.id === input.id)
      if (!tile) fail()
      return face(tile, indicator, input.as)
    })
  return validateFaces({ kind: group.kind, tiles: mapped }, variant)
}
function validateFaces(group, variant) {
  const values = group.tiles
  if (group.kind === 'pair') {
    if (
      values.length !== 2 ||
      values[0].color !== values[1].color ||
      values[0].value !== values[1].value
    )
      fail()
  } else if (group.kind === 'set') {
    if (
      values.length < 3 ||
      values.length > 4 ||
      new Set(values.map((t) => t.color)).size !== values.length ||
      values.some((t) => t.value !== values[0].value)
    )
      fail()
  } else {
    if (values.length < 3 || values.length > 13 || values.some((t) => t.color !== values[0].color))
      fail()
    for (let i = 1; i < values.length; i++)
      if (values[i].value !== values[i - 1].value + 1) {
        if (
          variant !== 'okey' ||
          i !== values.length - 1 ||
          values[i - 1].value !== 13 ||
          values[i].value !== 1 ||
          values[0].value === 1
        )
          fail()
      }
  }
  return { ...group, score: values.reduce((sum, tile) => sum + tile.value, 0) }
}
function takeGroups(groups, hand, indicator, variant) {
  if (!Array.isArray(groups) || !groups.length || groups.length > 10) fail()
  const all = new Set(),
    melds = groups.map((group) => validateMeld(group, hand, indicator, variant))
  for (const group of melds)
    for (const tile of group.tiles) {
      if (all.has(tile.id)) fail()
      all.add(tile.id)
    }
  return { melds, remaining: hand.filter((tile) => !all.has(tile.id)), used: all }
}
function deal(state) {
  const deck = shuffle(tiles())
  const index = deck.findIndex((tile) => !tile.falseJoker),
    indicator = deck.splice(index, 1)[0]
  const first = state.public.round % 4,
    handSize = state.public.variant === '101' ? 21 : 14
  state.internal.deck = deck
  state.internal.opened = {}
  state.internal.turnDrew = {}
  state.internal.acted = {}
  state.internal.shown = []
  state.internal.penalties = {}
  state.public.indicator = indicator
  state.public.turn = first
  state.public.phase = 'discard'
  state.public.status = 'running'
  state.public.discards = [[], [], [], []]
  state.public.melds = []
  state.public.winningMelds = []
  state.public.winner = null
  state.public.stock = deck.length - 4 * handSize - 1
  state.public.handCounts = {}
  for (let i = 0; i < 4; i++) {
    const id = state.public.players[i]
    const hand = deck.splice(0, handSize + (i === first ? 1 : 0))
    state.private[id] = { hand }
    state.public.handCounts[id] = hand.length
    state.internal.turnDrew[id] = i === first
    state.internal.penalties[id] = 0
  }
  return state
}
function endRound(state, winner, discard, mode, special = false) {
  for (const id of state.public.players) state.public.handCounts[id] = state.private[id].hand.length
  state.public.stock = state.internal.deck.length
  const variant = state.public.variant
  state.public.status = 'round_finished'
  state.public.winner = winner
  if (variant === 'okey' && winner) {
    const loss = 2 * (mode === 'pairs' ? 2 : 1) * (isWild(discard, state.public.indicator) ? 2 : 1)
    for (const id of state.public.players) if (id !== winner) state.public.scores[id] -= loss
  }
  if (variant === '101') {
    const multiplier =
      (mode === 'pairs' ? 2 : 1) * (discard && isWild(discard, state.public.indicator) ? 2 : 1)
    for (const id of state.public.players) {
      let points = 0
      if (winner) {
        if (id === winner) points = -101 * multiplier * (special ? 2 : 1)
        else if (!state.internal.opened[id])
          points = special ? 202 * multiplier * 2 : Math.min(202 * multiplier, 404)
        else
          points =
            state.private[id].hand.reduce(
              (sum, tile) =>
                sum +
                (isWild(tile, state.public.indicator)
                  ? 101
                  : tile.falseJoker
                    ? joker(state.public.indicator).value
                    : tile.value),
              0
            ) *
            (state.internal.opened[id] === 'pairs' ? 2 : 1) *
            multiplier
      } else
        points =
          state.private[id].hand.filter((tile) => isWild(tile, state.public.indicator)).length * 101
      state.public.scores[id] += points + state.internal.penalties[id]
    }
  }
  if (
    (variant === 'okey' && Object.values(state.public.scores).some((score) => score <= 0)) ||
    (variant === '101' && state.public.round >= 2)
  )
    state.public.status = 'finished'
  return state
}
function createOkey(variant = 'okey') {
  if (!['okey', '101'].includes(variant)) throw new Error('Unknown okey variant')
  const meld = (state, actor, input) => {
    const id = actor.userId,
      hand = state.private[id].hand
    const selected = takeGroups(input.groups, hand, state.public.indicator, variant)
    const pairs = selected.melds.every((group) => group.kind === 'pair'),
      regular = selected.melds.every((group) => group.kind !== 'pair')
    if ((!pairs && !regular) || selected.remaining.length < 1) fail()
    const mode = pairs ? 'pairs' : 'melds',
      opened = state.internal.opened[id]
    const special =
      regular && !opened && selected.used.size === 21 && selected.remaining.length === 1
    if (opened && opened !== mode) fail()
    if (
      !opened &&
      !special &&
      (pairs
        ? selected.melds.length < 5
        : selected.melds.reduce((sum, group) => sum + group.score, 0) < 101)
    )
      fail()
    state.internal.opened[id] = mode
    state.private[id].hand = selected.remaining
    for (const group of selected.melds) state.public.melds.push({ ...group, owner: id })
    state.internal.special =
      id === state.public.players[state.public.turn] &&
      special &&
      !state.public.melds.some((group) => group.owner !== id)
    return selected.used
  }
  const extend = (state, actor, input) => {
    const id = actor.userId
    if (
      !state.internal.opened[id] ||
      !Number.isInteger(input.index) ||
      !['start', 'end'].includes(input.side)
    )
      fail()
    const target = state.public.melds[input.index]
    if (!target || target.kind === 'pair') fail()
    const hand = state.private[id].hand,
      tile = hand.find((tile) => tile.id === input.tile?.id)
    if (!tile || hand.length <= 1) fail()
    const represented = face(tile, state.public.indicator, input.tile.as)
    const candidate = {
      ...target,
      tiles:
        input.side === 'start' ? [represented, ...target.tiles] : [...target.tiles, represented],
    }
    state.public.melds[input.index] = validateFaces(candidate, variant)
    state.private[id].hand = hand.filter((t) => t.id !== tile.id)
    state.internal.special = false
    return new Set([tile.id])
  }
  const reduce = (state, action, actor) => {
    const id = actor.userId
    if (action.name === 'ready') {
      if (state.public.players.includes(id)) return state
      if (state.public.status !== 'waiting' || state.public.players.length >= 4) fail()
      state.public.players.push(id)
      delete state.public.lastDeparture
      state.public.scores[id] = variant === 'okey' ? 20 : 0
      if (state.public.players.length === 4) deal(state)
      return state
    }
    if (!state.public.players.includes(id)) fail()
    if (action.name === 'next_round') {
      if (state.public.status !== 'round_finished') fail()
      state.public.round++
      return deal(state)
    }
    if (state.public.status !== 'running') fail()
    const hand = state.private[id].hand,
      data = action.data || {}
    if (action.name === 'show_indicator') {
      if (
        variant !== 'okey' ||
        state.internal.shown.includes(id) ||
        state.internal.acted[id] ||
        !hand.some(
          (tile) =>
            tile.color === state.public.indicator.color &&
            tile.value === state.public.indicator.value
        )
      )
        fail()
      state.internal.shown.push(id)
      for (const other of state.public.players) if (other !== id) state.public.scores[other]--
      return state
    }
    if (state.public.players[state.public.turn] !== id) fail()
    state.internal.acted[id] = true
    if (action.name === 'draw') {
      if (state.public.phase !== 'draw' || !['stock', 'discard'].includes(data.source)) fail()
      const previous = (state.public.turn + 3) % 4
      if (data.source === 'stock' && !state.internal.deck.length)
        return endRound(state, null, null, null)
      const tile =
        data.source === 'stock'
          ? state.internal.deck.shift()
          : state.public.discards[previous].pop()
      if (!tile) fail()
      hand.push(tile)
      state.internal.turnDrew[id] = true
      state.public.phase = 'discard'
      state.internal.special = false
      if (data.source === 'discard' && variant === '101') {
        const used = data.groups
          ? meld(state, actor, data)
          : extend(state, actor, data.extend || {})
        if (!used.has(tile.id)) fail()
      }
    } else if (action.name === 'meld') {
      if (variant !== '101' || state.public.phase !== 'discard') fail()
      meld(state, actor, data)
    } else if (action.name === 'extend') {
      if (variant !== '101' || state.public.phase !== 'discard') fail()
      extend(state, actor, data)
    } else if (action.name === 'discard' || action.name === 'finish') {
      if (state.public.phase !== 'discard' || typeof data.tileId !== 'string') fail()
      const current = state.private[id].hand,
        tile = current.find((tile) => tile.id === data.tileId)
      if (!tile) fail()
      const remaining = current.filter((other) => other.id !== tile.id)
      if (action.name === 'finish' && variant === 'okey') {
        if (remaining.length !== 14) fail()
        const checked = takeGroups(data.groups, remaining, state.public.indicator, variant)
        const pairs = checked.melds.every((group) => group.kind === 'pair')
        if (
          checked.remaining.length ||
          (pairs
            ? checked.melds.length !== 7
            : checked.melds.some((group) => group.kind === 'pair'))
        )
          fail()
        state.private[id].hand = remaining
        state.public.discards[state.public.turn].push(tile)
        state.public.winningMelds = checked.melds
        return endRound(state, id, tile, pairs ? 'pairs' : 'melds')
      }
      if (action.name === 'finish') fail()
      state.private[id].hand = remaining
      state.public.discards[state.public.turn].push(tile)
      if (variant === '101' && !remaining.length)
        return endRound(state, id, tile, state.internal.opened[id], state.internal.special)
      if (variant === '101') {
        let penalty = isWild(tile, state.public.indicator)
        if (!penalty)
          for (const group of state.public.melds) {
            if (group.kind === 'pair') continue
            for (const side of ['start', 'end'])
              try {
                const represented = face(tile, state.public.indicator)
                validateFaces(
                  {
                    ...group,
                    tiles:
                      side === 'start'
                        ? [represented, ...group.tiles]
                        : [...group.tiles, represented],
                  },
                  variant
                )
                penalty = true
              } catch {}
          }
        if (penalty) state.internal.penalties[id] += 101
      }
      state.public.turn = (state.public.turn + 1) % 4
      state.public.phase = 'draw'
      state.internal.special = false
    } else fail()
    for (const player of state.public.players)
      state.public.handCounts[player] = state.private[player].hand.length
    state.public.stock = state.internal.deck.length
    if (
      variant === '101' &&
      state.public.players.every((player) => state.internal.opened[player] === 'pairs')
    )
      return endRound(state, null, null, null)
    return state
  }
  return {
    initialize: (room) => ({
      public: {
        variant,
        players: room?.created_by ? [String(room.created_by)] : [],
        scores: room?.created_by ? { [String(room.created_by)]: variant === 'okey' ? 20 : 0 } : {},
        round: 0,
        status: 'waiting',
        handCounts: {},
        melds: [],
      },
      private: {},
      internal: {},
    }),
    playerIds: state => state.public.players,
    playersLeft(state, departure) {
      if (state.public.status === 'waiting') {
        state.public.players = state.public.players.filter(id => !departure.userIds.includes(id))
        for (const id of departure.userIds) delete state.public.scores[id]
        state.public.lastDeparture = departure
        return
      }
      state.public.status = 'finished'
      state.public.winner = null
      state.public.termination = departure
    },
    reduce,
    project: (state, actor) => ({
      publicState: state.public,
      privateState: state.private[actor.userId] || { hand: [] },
    }),
  }
}
module.exports = { createOkey, validateMeld, tiles, isWild }
