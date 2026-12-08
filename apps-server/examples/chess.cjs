'use strict'
const { Chess } = require('chess.js')
const denied = () => {
  throw Object.assign(new Error('Illegal chess action'), { code: 'BAD_REQUEST' })
}
const restore = (state) => {
  const board = new Chess()
  for (const move of state.internal.moves) board.move(move)
  return board
}
const update = (state, board) => {
  state.public.fen = board.fen()
  state.public.board = board.board()
  state.public.turn = board.turn()
  state.public.check = board.isCheck()
  state.public.pgn = board.pgn()
  if (board.isGameOver()) {
    state.public.status = 'finished'
    state.public.result = board.isCheckmate() ? `${board.turn() === 'w' ? 'b' : 'w'} wins` : 'draw'
  }
  return state
}
const timeout = (state) => {
  if (state.public.status === 'running' && Date.now() >= state.public.deadlineAt) {
    const loser = state.public.turn
    state.public.remainingMs[loser] = 0
    state.public.status = 'finished'
    state.public.result = `${loser === 'w' ? 'b' : 'w'} wins on time`
    return true
  }
  return false
}
module.exports = {
  autoReady: true,
  playerIds: state => Object.values(state.public.players),
  playersLeft(state, departure) {
    if (state.public.status === 'waiting') {
      for (const color of ['w', 'b']) if (departure.userIds.includes(state.public.players[color])) delete state.public.players[color]
      state.public.lastDeparture = departure
      return
    }
    const remaining = ['w', 'b'].filter(color => state.public.players[color] && !departure.userIds.includes(state.public.players[color]))
    state.public.status = 'finished'
    state.public.deadlineAt = null
    state.public.result = remaining.length === 1 ? `${remaining[0]} wins by departure` : 'abandoned'
    state.public.termination = departure
  },
  initialize: (room) =>
    update(
      {
        public: {
          players: room?.created_by ? { w: String(room.created_by) } : {},
          status: 'waiting',
          result: null,
          timeControl: room?.state?.public?.timeControl || { mode: 'blitz', initialSeconds: 300, incrementSeconds: 0 },
          remainingMs: {
            w: (room?.state?.public?.timeControl?.initialSeconds || 300) * 1000,
            b: (room?.state?.public?.timeControl?.initialSeconds || 300) * 1000,
          },
          deadlineAt: null,
        },
        private: {},
        internal: { moves: [] },
      },
      new Chess()
    ),
  reduce(state, action, actor) {
    if (action.name === 'ready') {
      if (state.public.players.w === actor.userId || state.public.players.b === actor.userId)
        return state
      const seat = !state.public.players.w ? 'w' : !state.public.players.b ? 'b' : null
      if (!seat || state.public.status === 'finished') denied()
      state.public.players[seat] = actor.userId
      delete state.public.lastDeparture
      if (state.public.players.w && state.public.players.b) {
        state.public.status = 'running'
        state.public.deadlineAt = Date.now() + state.public.remainingMs.w
      }
      return state
    }
    const color =
      state.public.players.w === actor.userId
        ? 'w'
        : state.public.players.b === actor.userId
          ? 'b'
          : null
    if (!color || state.public.status !== 'running') denied()
    if (timeout(state)) return state
    if (action.name === 'resign') {
      state.public.status = 'finished'
      state.public.result = `${color === 'w' ? 'b' : 'w'} wins by resignation`
      return state
    }
    const board = restore(state)
    if (
      action.name !== 'move' ||
      board.turn() !== color ||
      !action.data ||
      !/^[a-h][1-8]$/.test(action.data.from) ||
      !/^[a-h][1-8]$/.test(action.data.to) ||
      (action.data.promotion && !['q', 'r', 'b', 'n'].includes(action.data.promotion))
    )
      denied()
    let move
    try {
      move = board.move({
        from: action.data.from,
        to: action.data.to,
        promotion: action.data.promotion || 'q',
      })
    } catch {
      denied()
    }
    state.public.remainingMs[color] = Math.max(0, state.public.deadlineAt - Date.now()) + (state.public.timeControl?.incrementSeconds || 0) * 1000
    state.internal.moves.push({
      from: move.from,
      to: move.to,
      ...(move.promotion ? { promotion: move.promotion } : {}),
    })
    update(state, board)
    state.public.deadlineAt =
      state.public.status === 'running' ? Date.now() + state.public.remainingMs[board.turn()] : null
    return state
  },
  tick: (state) => (timeout(state) ? state : undefined),
  project: (state) => ({ publicState: state.public, privateState: null }),
}
