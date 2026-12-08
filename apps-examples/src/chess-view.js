import { Chess } from 'chess.js'
import { participantDisplayName } from '@jubbio/apps'
import { playOutcome, playPlace } from './chess-sound.js'
import { predictChessMove } from './chess-optimistic.js'

const shapes = {
  p: '<circle cx="22" cy="11" r="5"/><path d="M17 18h10l-2 8 5 7H14l5-7z"/><path d="M12 34h20v5H12z"/>',
  r: '<path d="M11 7h5v5h4V7h4v5h4V7h5v10l-5 3 1 12H15l1-12-5-3z"/><path d="M12 33h20v6H12z"/>',
  n: '<path d="M12 33c0-6 3-10 10-13l-7 2-5-4 7-9 1-5 6 4c9 2 10 13 7 25z"/><path d="M12 34h21v5H12z"/><path d="m17 9 7 3" fill="none"/><circle cx="23" cy="15" r="1.5" class="piece-eye"/>',
  b: '<path d="M22 5c-4 5-8 7-8 12 0 4 4 6 8 6s8-2 8-6c0-5-4-7-8-12z"/><path d="m25 11-5 7M18 24h8l-1 5 5 4H14l5-4z"/><path d="M12 34h20v5H12z"/>',
  q: '<path d="m11 13 5 4 6-7 6 7 5-4-4 14H15z"/><circle cx="10" cy="10" r="2.5"/><circle cx="22" cy="7" r="2.5"/><circle cx="34" cy="10" r="2.5"/><path d="M15 28h14l2 5H13zM12 34h20v5H12z"/>',
  k: '<path class="piece-cross" d="M22 3v8M18 7h8" fill="none" stroke-width="2.4"/><path d="M17 12h10l3 5-4 8h-8l-4-8z"/><path d="M17 27h10l3 6H14zM12 34h20v5H12z"/>',
}
const pieceNames = { p: 'piyon', r: 'kale', n: 'at', b: 'fil', q: 'vezir', k: 'şah' }
const colorNames = { w: 'Beyaz', b: 'Siyah' }
function node(tag, text, className) {
  const value = document.createElement(tag)
  if (text !== undefined) value.textContent = text
  if (className) value.className = className
  return value
}
function pieceIcon(piece) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 44 44')
  icon.setAttribute('aria-hidden', 'true')
  icon.classList.add('chess-piece', piece.color === 'w' ? 'piece-white' : 'piece-black')
  // The markup is a fixed local vector set; no server/user HTML is inserted.
  icon.innerHTML = shapes[Object.hasOwn(shapes, piece.type) ? piece.type : 'p']
  return icon
}
function legalMoves(fen, square) {
  try {
    return new Chess(fen).moves({ square, verbose: true })
  } catch {
    return []
  }
}
function finishReason(state, rules, winner, ownColor) {
  if (state.termination?.reason === 'room_inactive') return '5 dakika boyunca kimse katılmadığı için oda kapatıldı.'
  if (state.termination) return playerPresenceMessage(state)
  if (state.result?.includes('on time')) return 'Süre doldu'
  if (state.result?.includes('resignation')) {
    if (!ownColor) return `${colorNames[winner === 'w' ? 'b' : 'w']} teslim oldu`
    return winner === ownColor ? 'Rakibin teslim oldu' : 'Teslim oldun'
  }
  if (winner) return 'Şah mat'
  if (!rules) return 'Oyun bitti'
  if (rules.isStalemate()) return 'Pat'
  if (rules.isInsufficientMaterial()) return 'Yetersiz taş'
  if (rules.isThreefoldRepetition()) return 'Üç kez tekrar'
  return '50 hamle kuralı'
}
export function createChessView({
  root,
  user,
  clock,
  attempt,
  onCommand,
  onLeave,
  onRedraw,
  onRetry,
}) {
  let selected = null,
    manualFlip = null,
    resignArmed = false,
    lastRoom = null,
    lastPosition = null,
    heardPosition = null,
    lastStatus = null,
    localMove = null,
    pendingPromotion = null,
    dismissedResult = null,
    suppressClickAt = 0,
    optimisticMove = null,
    displayState = null
  const action = (label, fn, className = 'chess-button', local = false) => {
    const value = node('button', label, className)
    value.type = 'button'
    value.onclick = () => {
      if (!local) {
        value.disabled = true
        value.setAttribute('aria-busy', 'true')
        void Promise.resolve(attempt(fn)).finally(() => {
          value.disabled = false
          value.removeAttribute('aria-busy')
        })
        return
      }
      try { void Promise.resolve(fn()).catch(error => attempt(() => { throw error })) }
      catch (error) { void attempt(() => { throw error }) }
    }
    return value
  }
  const sendMove = async (from, to, promotion, capture) => {
    if (optimisticMove) return
    const prediction = {
      roomId: lastRoom, fromFen: displayState.fen,
      state: predictChessMove(displayState, { from, to, promotion }, clock()),
    }
    optimisticMove = prediction
    localMove = `${from}${to}`
    playPlace(capture)
    try {
      const request = onCommand('move', { from, to, promotion })
      onRedraw()
      return await request
    }
    catch (error) {
      if (optimisticMove === prediction) {
        optimisticMove = null
        heardPosition = prediction.fromFen
        localMove = null
        onRedraw()
      }
      throw error
    }
  }
  return {
    render(state, { roomId, role, retryCommand, participants = [] }) {
      if (!state.board) return () => {}
      if (lastRoom !== roomId) {
        lastRoom = roomId
        selected = null
        manualFlip = null
        resignArmed = false
        lastPosition = null
        heardPosition = state.fen
        lastStatus = state.status
        localMove = null
        pendingPromotion = null
        dismissedResult = null
        optimisticMove = null
      }
      if (optimisticMove) {
        // Presence/clock snapshots can arrive before the command acknowledgement.
        // Keep the prediction only while the authoritative board is its base.
        if (state.fen === optimisticMove.fromFen && state.status === 'running')
          state = { ...state, ...optimisticMove.state }
        else optimisticMove = null
      }
      displayState = state
      const actor = user(),
        ownColor = state.players.w === actor.id ? 'w' : state.players.b === actor.id ? 'b' : null
      const canMove = !optimisticMove && ownColor === state.turn && state.status === 'running' && role === 'player'
      if (lastPosition !== state.fen || !canMove) {
        selected = null
        pendingPromotion = null
        lastPosition = state.fen
      }
      const flipped = manualFlip ?? ownColor === 'b',
        bottom = flipped ? 'b' : 'w',
        top = bottom === 'w' ? 'b' : 'w'
      let history = [],
        rules = null
      try {
        rules = new Chess(state.fen)
        if (state.pgn) {
          rules.loadPgn(state.pgn)
          history = rules.history({ verbose: true })
        }
      } catch {
        /* Hints never replace the authoritative server's rules. */
      }
      const legal = selected ? legalMoves(state.fen, selected) : []
      const previousMove = history.at(-1)
      const targets = new Set(legal.map((move) => move.to))

      const finished = state.status === 'finished',
        winner = state.result?.startsWith('w') ? 'w' : state.result?.startsWith('b') ? 'b' : null,
        outcome = !finished
          ? null
          : !winner
            ? 'draw'
            : ownColor
              ? winner === ownColor
                ? 'win'
                : 'lose'
              : 'spectate'
      const resultTitle = state.result === 'abandoned' ? 'Maç tamamlanamadı' : !finished
        ? ''
        : outcome === 'win'
          ? 'Kazandın'
          : outcome === 'lose'
            ? 'Kaybettin'
            : outcome === 'draw'
              ? 'Berabere'
              : `${colorNames[winner]} kazandı`
      const reason = finished ? finishReason(state, rules, winner, ownColor) : ''

      if (heardPosition !== state.fen) {
        heardPosition = state.fen
        if (previousMove && `${previousMove.from}${previousMove.to}` !== localMove)
          playPlace(!!previousMove.captured)
        localMove = null
      }
      if (lastStatus !== state.status) {
        if (lastStatus === 'running' && finished)
          playOutcome(outcome === 'spectate' ? 'win' : outcome)
        lastStatus = state.status
      }

      const submit = async (from, to, moves) => {
        const options = moves.filter((move) => move.to === to)
        if (!options.length) return
        selected = null
        resignArmed = false
        if (options.some((move) => move.promotion)) {
          pendingPromotion = { from, to, capture: options.some((move) => move.captured) }
          onRedraw()
          return
        }
        await sendMove(from, to, 'q', options.some((move) => move.captured))
      }

      root.replaceChildren()
      const shell = node('section', undefined, 'chess-shell')
      const layout = node('div', undefined, 'chess-layout'),
        arena = node('div', undefined, 'chess-arena')
      const clocks = {}
      const playerRow = (color) => {
        const id = state.players[color],
          own = id === actor.id
        const row = node(
          'div',
          undefined,
          `chess-player${state.status === 'running' && state.turn === color ? ' is-active' : ''}`
        )
        const dot = node('span', undefined, `chess-player-dot ${color === 'w' ? 'light' : 'dark'}`)
        dot.title = colorNames[color]
        const info = node('div', undefined, 'chess-player-info')
        const name = node(
          'strong',
          id
            ? participantDisplayName(
                participants.find((p) => p.id === id),
                own ? participantDisplayName(actor, 'Sen') : 'Rakip'
              )
            : 'Oyuncu bekleniyor'
        )
        name.title = colorNames[color]
        const nameLine = node('div', undefined, 'chess-player-name')
        nameLine.append(name)
        if (finished && winner === color) nameLine.append(node('span', 'Kazandı', 'chess-tag'))
        info.append(nameLine)
        const captured = node('div', undefined, 'chess-captured')
        const opposite = color === 'w' ? 'b' : 'w'
        for (const move of history) {
          if (move.color === color && move.captured)
            captured.append(pieceIcon({ type: move.captured, color: opposite }))
        }
        if (captured.childNodes.length) {
          captured.setAttribute('aria-label', 'Alınan taşlar')
          info.append(captured)
        }
        clocks[color] = node('div', '05:00', 'chess-clock')
        clocks[color].setAttribute('aria-label', `${colorNames[color]} saati`)
        row.append(dot, info, clocks[color])
        return row
      }
      arena.append(playerRow(top))
      const frame = node('div', undefined, 'chess-board-frame'),
        board = node('div', undefined, `chess-board${canMove ? ' can-move' : ''}`)
      board.setAttribute('role', 'group')
      board.setAttribute('aria-label', 'Satranç tahtası')
      board.addEventListener(
        'click',
        (event) => {
          if (Date.now() - suppressClickAt < 300) {
            event.stopPropagation()
            event.preventDefault()
          }
        },
        true
      )

      let drag = null
      const squareAt = (x, y) => {
        const hit = document.elementFromPoint?.(x, y)?.closest('.chess-square')
        return hit && board.contains(hit) ? hit : null
      }
      const endDrag = () => {
        window.removeEventListener('pointermove', onDragMove)
        window.removeEventListener('pointerup', onDragEnd)
        window.removeEventListener('pointercancel', onDragCancel)
        if (!drag) return
        drag.ghost?.remove()
        drag.cell.classList.remove('is-drag-source')
        drag.over?.classList.remove('is-drop-hover')
        drag = null
      }
      const onDragMove = (event) => {
        if (!drag || event.pointerId !== drag.pointerId) return
        // The button was released outside the window, so no pointerup reached us.
        if (event.pointerType === 'mouse' && event.buttons === 0) return onDragEnd(event)
        if (!drag.ghost) {
          if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
          drag.ghost = pieceIcon(drag.piece)
          drag.ghost.classList.add('chess-drag-ghost')
          drag.ghost.style.width = `${drag.width}px`
          drag.ghost.style.height = `${drag.height}px`
          document.body.append(drag.ghost)
          drag.cell.classList.add('is-drag-source')
          const reachable = new Map(drag.moves.map((move) => [move.to, move]))
          for (const cell of board.children) {
            const move = reachable.get(cell.dataset.square)
            cell.classList.toggle('is-selected', cell === drag.cell)
            cell.classList.toggle('is-legal', !!move)
            cell.classList.toggle('is-capture', !!move?.captured)
          }
        }
        drag.ghost.style.left = `${event.clientX - drag.grabX}px`
        drag.ghost.style.top = `${event.clientY - drag.grabY}px`
        const over = squareAt(event.clientX, event.clientY)
        if (over !== drag.over) {
          drag.over?.classList.remove('is-drop-hover')
          if (over?.classList.contains('is-legal')) over.classList.add('is-drop-hover')
          drag.over = over
        }
      }
      const onDragEnd = (event) => {
        if (!drag || event.pointerId !== drag.pointerId) return
        if (!drag.ghost) return endDrag()
        suppressClickAt = Date.now()
        const { from, moves } = drag,
          to = squareAt(event.clientX, event.clientY)?.dataset.square
        endDrag()
        if (to && to !== from && moves.some((move) => move.to === to)) {
          void submit(from, to, moves).catch(error => attempt(() => { throw error }))
        } else {
          selected = to === from ? from : null
          onRedraw()
        }
      }
      const onDragCancel = () => {
        endDrag()
        onRedraw()
      }

      for (let displayRow = 0; displayRow < 8; displayRow++)
        for (let displayCol = 0; displayCol < 8; displayCol++) {
          const row = flipped ? 7 - displayRow : displayRow,
            col = flipped ? 7 - displayCol : displayCol
          const square = `${'abcdefgh'[col]}${8 - row}`,
            piece = state.board[row][col]
          const cell = action(
            '',
            async () => {
              if (!canMove) return
              if (piece?.color === ownColor) {
                selected = selected === square ? null : square
                pendingPromotion = null
                onRedraw()
                return
              }
              if (selected && targets.has(square)) {
                await submit(selected, square, legal)
              } else {
                selected = null
                onRedraw()
              }
            },
            `chess-square ${(row + col) % 2 ? 'dark' : 'light'}`, true
          )
          cell.dataset.square = square
          cell.setAttribute(
            'aria-label',
            `${square}${piece ? ` ${colorNames[piece.color]} ${pieceNames[piece.type]}` : ''}${targets.has(square) ? ' · geçerli hedef' : ''}`
          )
          cell.setAttribute('aria-pressed', String(selected === square))
          cell.tabIndex = (selected ? square === selected : displayRow === 7 && displayCol === 0)
            ? 0
            : -1
          cell.classList.toggle('is-selected', selected === square)
          cell.classList.toggle(
            'is-last-move',
            previousMove?.from === square || previousMove?.to === square
          )
          cell.classList.toggle('is-legal', targets.has(square))
          cell.classList.toggle('is-capture', targets.has(square) && !!piece)
          cell.classList.toggle(
            'is-check',
            !!state.check && piece?.type === 'k' && piece.color === state.turn
          )
          if (piece) cell.append(pieceIcon(piece))
          if (displayCol === 0) cell.append(node('span', String(8 - row), 'chess-rank'))
          if (displayRow === 7) cell.append(node('span', 'abcdefgh'[col], 'chess-file'))
          if (canMove && piece?.color === ownColor) {
            cell.classList.add('is-draggable')
            cell.onpointerdown = (event) => {
              if (event.button !== 0 || drag) return
              const bounds = cell.querySelector('.chess-piece').getBoundingClientRect()
              drag = {
                pointerId: event.pointerId,
                cell,
                piece,
                from: square,
                moves: legalMoves(state.fen, square),
                x: event.clientX,
                y: event.clientY,
                width: bounds.width,
                height: bounds.height,
                grabX: event.clientX - bounds.left,
                grabY: event.clientY - bounds.top,
                ghost: null,
                over: null,
              }
              window.addEventListener('pointermove', onDragMove)
              window.addEventListener('pointerup', onDragEnd)
              window.addEventListener('pointercancel', onDragCancel)
            }
          }
          cell.onkeydown = (event) => {
            const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8 }[event.key]
            if (!step) return
            const index = displayRow * 8 + displayCol,
              target = index + step
            if (
              target < 0 ||
              target >= 64 ||
              (Math.abs(step) === 1 && Math.floor(target / 8) !== displayRow)
            )
              return
            event.preventDefault()
            board.children[target].focus()
          }
          board.append(cell)
        }
      frame.append(board)

      if (pendingPromotion && canMove) {
        const picker = node('div', undefined, 'chess-overlay chess-promotion')
        const card = node('div', undefined, 'chess-overlay-card')
        card.append(node('p', 'Piyonu neye terfi ettireceksin?'))
        const choices = node('div', undefined, 'chess-promotion-choices')
        for (const type of ['q', 'r', 'b', 'n']) {
          const choice = action(
            '',
            () => {
              const { from, to, capture } = pendingPromotion
              pendingPromotion = null
              return sendMove(from, to, type, capture)
            },
            'chess-promotion-choice', true
          )
          choice.setAttribute('aria-label', pieceNames[type])
          choice.append(pieceIcon({ type, color: ownColor }))
          choices.append(choice)
        }
        card.append(
          choices,
          action('Vazgeç', () => {
            pendingPromotion = null
            onRedraw()
          }, 'chess-button chess-button-quiet')
        )
        picker.append(card)
        frame.append(picker)
      }

      const resultKey = finished ? `${roomId}:${state.result}:${state.fen}` : null
      if (finished && dismissedResult !== resultKey) {
        const overlay = node('div', undefined, `chess-overlay chess-result is-${outcome}`)
        overlay.setAttribute('role', 'dialog')
        overlay.setAttribute('aria-label', resultTitle)
        const card = node('div', undefined, 'chess-overlay-card')
        const actions = node('div', undefined, 'chess-result-actions')
        actions.append(
          action('Tahtaya bak', () => {
            dismissedResult = resultKey
            onRedraw()
          }),
          action('Odadan ayrıl', onLeave, 'chess-button chess-button-primary')
        )
        card.append(
          node('h2', resultTitle),
          node('p', `${reason} · ${Math.ceil(history.length / 2)} hamle`),
          actions
        )
        overlay.append(card)
        frame.append(overlay)
      }

      arena.append(frame, playerRow(bottom))
      layout.append(arena)

      const panel = node('aside', undefined, 'chess-panel')
      let statusTitle = 'Oyuncular bekleniyor',
        statusDetail = ''
      if (state.status === 'waiting')
        statusDetail =
          role !== 'player' ? '' : ownColor ? 'Rakibin hazır olması bekleniyor.' : 'Hazır olduğunda oyun başlar.'
      if (state.status === 'running') {
        statusTitle = state.check && canMove
          ? 'Şah!'
          : canMove
            ? 'Sıra sende'
            : ownColor && role !== 'spectator'
              ? 'Rakibin düşünüyor'
              : 'Maçı izliyorsun'
        if (state.check && !canMove) statusDetail = `${colorNames[state.turn]} şah altında.`
      }
      if (finished) {
        statusTitle = resultTitle
        statusDetail = reason
      }
      const status = node(
        'div',
        undefined,
        `chess-status${state.check && state.status === 'running' ? ' in-check' : ''}${outcome ? ` is-${outcome}` : ''}`
      )
      status.setAttribute('role', 'status')
      status.append(node('h2', statusTitle))
      if (statusDetail) status.append(node('p', statusDetail))
      const presenceMessage = !finished && playerPresenceMessage(state, participants)
      if (presenceMessage) status.append(node('p', presenceMessage))
      panel.append(status)

      const moves = node('ol', undefined, 'chess-moves')
      moves.setAttribute('aria-label', 'Hamle geçmişi')
      if (!history.length) moves.append(node('li', 'Henüz hamle yok', 'chess-empty'))
      for (let index = 0; index < history.length; index += 2) {
        const row = node('li', undefined, 'chess-move-row')
        row.append(node('span', `${index / 2 + 1}.`, 'chess-move-number'))
        for (const move of history.slice(index, index + 2))
          row.append(node('span', move.san, move === previousMove ? 'is-latest' : ''))
        moves.append(row)
      }
      panel.append(moves)

      const tools = node('div', undefined, 'chess-tools')
      tools.append(
          action('Tahtayı çevir', () => {
          manualFlip = !flipped
          onRedraw()
          }, 'chess-button', true)
      )
      if (ownColor && state.status === 'running' && role === 'player') {
        tools.append(
          action(
            resignArmed ? 'Emin misin? Teslim ol' : 'Teslim ol',
            () => {
              if (resignArmed) return onCommand('resign', {})
              resignArmed = true
              onRedraw()
            },
            'chess-button chess-button-danger'
          )
        )
        if (resignArmed)
          tools.append(
            action('Vazgeç', () => {
              resignArmed = false
              onRedraw()
            })
          )
      }
      if (retryCommand) tools.append(action('Son hamleyi tekrar gönder', onRetry))
      tools.append(action('Odadan ayrıl', onLeave, 'chess-button chess-button-quiet'))
      panel.append(tools)
      layout.append(panel)
      shell.append(layout)
      root.append(shell)
      moves.scrollTop = moves.scrollHeight

      const updateClocks = () => {
        for (const color of ['w', 'b']) {
          const remaining =
            state.status === 'running' && state.turn === color
              ? Math.max(0, state.deadlineAt - clock())
              : state.remainingMs[color]
          const seconds = Math.ceil(remaining / 1000)
          clocks[color].textContent = `${Math.floor(seconds / 60)
            .toString()
            .padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
          clocks[color].classList.toggle('is-low', remaining < 30000)
        }
      }
      updateClocks()
      const timer = setInterval(updateClocks, 250)
      if (selected)
        board.querySelector(`[data-square="${selected}"]`)?.focus({ preventScroll: true })
      return () => {
        clearInterval(timer)
        endDrag()
      }
    },
  }
}
import { playerPresenceMessage } from './player-presence.js'
