import { Chess } from 'chess.js'

export function predictChessMove(state, move, now) {
  const board = new Chess(state.fen)
  if (state.pgn) board.loadPgn(state.pgn)
  const played = board.move(move)
  if (!played) throw new Error('Geçersiz hamle')
  return {
    fen: board.fen(), board: board.board(), pgn: board.pgn(), turn: board.turn(), check: board.isCheck(),
    remainingMs: { ...state.remainingMs, [played.color]: Math.max(0, state.deadlineAt - now) + (state.timeControl?.incrementSeconds || 0) * 1000 },
    deadlineAt: now + state.remainingMs[board.turn()],
  }
}
