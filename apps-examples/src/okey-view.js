const names = ['Kırmızı', 'Sarı', 'Mavi', 'Siyah']
const colors = ['red', 'yellow', 'blue', 'black']
const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
export const okeyFace = (tile, indicator) => tile.falseJoker && indicator
  ? { color: indicator.color, value: indicator.value % 13 + 1 } : tile
export const okeyWild = (tile, indicator) => !!indicator && !tile.falseJoker && tile.color === indicator.color && tile.value === indicator.value % 13 + 1
export function reconcileRack(order, hand) {
  const ids = new Set(hand.map(tile => tile.id))
  return [...order.filter(id => ids.has(id)), ...hand.filter(tile => !order.includes(tile.id)).map(tile => tile.id)]
}
export function moveRackTile(order, id, before) {
  if (id === before || !order.includes(id)) return order
  const next = order.filter(value => value !== id)
  const index = next.indexOf(before)
  next.splice(index < 0 ? next.length : index, 0, id)
  return next
}
export function createOkeyView({ root, user, onCommand, onLeave, onRedraw, displayName, kind }) {
  let order = [], selected = [], groups = [], representations = {}, room = null, round = -1, busy = false
  let cleanup = () => {}
  function redraw() { onRedraw() }
  const action = (label, callback, disabled = false, className = '') => {
    const button = el('button', `ok-action ${className}`, label)
    button.type = 'button'
    button.disabled = disabled
    button.onclick = callback
    return button
  }
  function render(state = {}, context = {}) {
    cleanup()
    const removers = []
    cleanup = () => { removers.splice(0).forEach(remove => remove()) }
    if (room !== context.roomId || round !== state.round) { room = context.roomId; round = state.round; order = []; groups = []; selected = []; representations = {} }
    const me = String(user().id), hand = context.privateState?.hand || []
    const players = state.players || [], mine = players.indexOf(me)
    const playing = state.status === 'running', ownTurn = playing && players[state.turn] === me && context.role === 'player'
    const canDraw = ownTurn && state.phase === 'draw' && !busy
    const canDiscard = ownTurn && state.phase === 'discard' && !busy
    const previous = state.discards?.[((state.turn || 0) + 3) % 4]?.at(-1)
    const name = id => displayName(id, context.participants)
    order = reconcileRack(order, hand)
    const eligible = [...hand, ...(previous && kind === 'okey101' && canDraw ? [previous] : [])]
    selected = selected.filter(id => eligible.some(tile => tile.id === id))
    groups = groups.filter(group => group.tiles.every(tile => eligible.some(item => item.id === tile.id)))
    const grouped = new Set(groups.flatMap(group => group.tiles.map(tile => tile.id)))
    const input = tile => ({ id: tile.id, ...(okeyWild(tile, state.indicator) ? { as: representations[tile.id] || { color: 0, value: 1 } } : {}) })
    async function send(type, data = {}, clear = false) {
      if (busy) return
      busy = true; redraw()
      try {
        await onCommand(type, data)
        if (clear) { groups = []; selected = [] }
      } finally { busy = false; redraw() }
    }
    // onCommand's host reports errors. Pointer handlers must consume rejection.
    const perform = (...args) => { void send(...args).catch(() => {}) }
    function tileNode(tile, interactive = false, faceOnly = false) {
      const face = tile.displayAs || okeyFace(tile, state.indicator)
      const wild = tile.wild === true || okeyWild(tile, state.indicator)
      const node = el(interactive ? 'button' : 'div', `tile ok-tile ${colors[face.color] || 'black'}${selected.includes(tile.id) ? ' selected' : ''}${grouped.has(tile.id) ? ' is-grouped' : ''}${wild ? ' is-wild' : ''}`)
      if (interactive) node.type = 'button'
      node.dataset.tileId = tile.id
      node.setAttribute('aria-label', `${names[face.color] || ''} ${face.value ?? '★'}${tile.falseJoker ? ' sahte okey' : ''}${wild ? ' okey' : ''}`)
      node.append(el('span', 'ok-tile-corner', face.value ?? '★'), el('span', 'ok-tile-number', tile.falseJoker ? '✦' : face.value), el('span', 'ok-tile-seal', wild ? '✦' : '●'))
      if (interactive) {
        node.setAttribute('aria-pressed', String(selected.includes(tile.id)))
        node.onclick = () => {
          if (node.dataset.dragged === 'true' || busy || grouped.has(tile.id)) return
          selected = selected.includes(tile.id) ? selected.filter(id => id !== tile.id) : [...selected, tile.id]
          redraw()
        }
        if (!faceOnly) bindDrag(node, tile)
      }
      return node
    }
    function bindDrag(node, tile) {
      node.onpointerdown = event => {
        if (event.button !== 0 || busy) return
        let ghost = null, target = null
        const x = event.clientX, y = event.clientY
        const stop = () => {
          document.removeEventListener('pointermove', move)
          document.removeEventListener('pointerup', up)
          document.removeEventListener('pointercancel', cancel)
          window.removeEventListener('blur', cancel)
          ghost?.remove(); target?.classList.remove('is-drop-target')
          node.classList.remove('is-dragging')
        }
        const move = moveEvent => {
          if (moveEvent.pointerId !== event.pointerId) return
          if (!ghost && Math.hypot(moveEvent.clientX - x, moveEvent.clientY - y) < 7) return
          moveEvent.preventDefault()
          if (!ghost) {
            ghost = node.cloneNode(true)
            ghost.className += ' ok-drag-ghost'
            ghost.style.width = `${node.offsetWidth}px`; ghost.style.height = `${node.offsetHeight}px`
            document.body.append(ghost); node.classList.add('is-dragging'); node.dataset.dragged = 'true'
          }
          ghost.style.left = `${moveEvent.clientX}px`; ghost.style.top = `${moveEvent.clientY}px`
          const next = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest('[data-drop], .rack [data-tile-id]')
          if (next !== target) { target?.classList.remove('is-drop-target'); target = next; target?.classList.add('is-drop-target') }
        }
        const cancel = () => { stop(); node.dataset.dragged = 'false' }
        const up = upEvent => {
          if (upEvent.pointerId !== event.pointerId) return
          const dragged = !!ghost, drop = target?.dataset.drop, before = target?.dataset.tileId
          stop()
          if (!dragged) return
          if (drop === 'discard' && canDiscard && !grouped.has(tile.id)) perform('discard', { tileId: tile.id }, true)
          else if (drop === 'finish' && canDiscard && groups.length && !grouped.has(tile.id)) perform('finish', { tileId: tile.id, groups }, true)
          else if (drop?.startsWith('extend:') && canDiscard) {
            const [, index, side] = drop.split(':')
            perform('extend', { index: Number(index), side, tile: input(tile) }, true)
          } else if (before || drop === 'rack') { order = moveRackTile(order, tile.id, before); redraw() }
          else redraw()
        }
        document.addEventListener('pointermove', move, { passive: false })
        document.addEventListener('pointerup', up)
        document.addEventListener('pointercancel', cancel)
        window.addEventListener('blur', cancel)
        removers.push(stop)
      }
      node.onkeydown = event => {
        if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
        event.preventDefault()
        const index = order.indexOf(tile.id), next = index + (event.key === 'ArrowLeft' ? -1 : 1)
        if (next < 0 || next >= order.length) return
        ;[order[index], order[next]] = [order[next], order[index]]
        redraw()
        root.querySelector(`.rack [data-tile-id="${tile.id}"]`)?.focus()
      }
    }
    const shell = el('section', 'okey-game')
    shell.setAttribute('aria-label', kind === 'okey101' ? '101 Okey masası' : 'Okey masası')
    const table = el('div', 'ok-table')
    const tableLayout = el('div', 'ok-table-layout')
    tableLayout.append(table)
    const tableTools = el('div', 'ok-table-tools')
    const leave = action('×', onLeave, busy, 'ok-quiet ok-leave')
    leave.setAttribute('aria-label', 'Masadan ayrıl'); leave.title = 'Masadan ayrıl'
    tableTools.append(el('span', 'ok-round', `El ${state.round || 1}`), leave)
    table.append(tableTools)
    const status = el('div', `ok-turn ${ownTurn ? 'is-yours' : ''}`)
    const message = state.status === 'waiting' || !state.indicator ? 'Masa kuruluyor' : state.status === 'finished' ? 'Oyun tamamlandı' : state.status === 'round_finished' ? 'El tamamlandı' : ownTurn ? (state.phase === 'draw' ? 'Sıra sende · bir taş çek' : 'Sıra sende · bir taş at') : 'Rakibin sırası'
    status.append(el('span', 'ok-status-dot'), el('h2', '', message))
    const presenceMessage = playerPresenceMessage(state, context.participants)
    if (presenceMessage) {
      const warning = el('p', 'ok-presence-notice', presenceMessage)
      warning.setAttribute('role', 'status')
      table.append(warning)
    }
    status.setAttribute('role', 'status'); table.append(status)
    const origin = mine >= 0 ? mine : 0
    for (let seat = 0; seat < 4; seat++) {
      const index = (origin + seat) % 4, id = players[index], player = el('div', `ok-player seat-${seat}${playing && state.turn === index ? ' is-active' : ''}`)
      const label = id ? name(id) : 'Oyuncu bekleniyor'
      const details = el('div', 'ok-player-details')
      details.append(el('strong', '', id === me ? 'Sen' : label))
      if (id) {
        const score = el('span', 'ok-player-score', String(state.scores?.[id] ?? 0))
        score.title = `${state.scores?.[id] ?? 0} puan · ${state.handCounts?.[id] ?? 0} taş`
        details.append(score)
      }
      player.setAttribute('aria-label', id ? `${label}, ${state.scores?.[id] ?? 0} puan, ${state.handCounts?.[id] ?? 0} taş` : 'Boş koltuk')
      player.append(details)
      if (seat && id && state.indicator) {
        const backs = el('div', `ok-hidden-hand hand-${seat}`)
        backs.setAttribute('aria-hidden', 'true')
        for (let n = 0; n < Math.min(7, state.handCounts?.[id] || 0); n++) backs.append(el('i'))
        table.append(backs)
      }
      tableLayout.append(player)
      const discarded = state.discards?.[index]?.at(-1)
      if (discarded) {
        const pile = el('div', `ok-discard-pile pile-${seat}`)
        pile.title = `${label} attı`
        pile.append(tileNode(discarded)); table.append(pile)
      }
    }
    const center = el('div', 'ok-center')
    if (state.indicator) {
      const indicator = el('div', 'ok-indicator')
      indicator.append(tileNode(state.indicator), el('small', '', 'Gösterge'))
      const stock = action('', () => { if (canDraw) perform('draw', { source: 'stock' }) }, !canDraw, 'ok-stock')
      stock.setAttribute('aria-label', 'Ortadan çek')
      stock.append(el('span', 'ok-tile-back', '✦'), el('strong', '', String(state.stock ?? 0)), el('small', '', canDraw ? 'Taş çek' : 'Kalan taş'))
      center.append(indicator, stock)
      if (previous) {
        const previousArea = el('div', 'ok-previous')
        const take = action('', () => {
          if (kind === 'okey101' && !groups.some(group => group.tiles.some(tile => tile.id === previous.id))) {
            if (!grouped.has(previous.id)) { selected = selected.includes(previous.id) ? selected.filter(id => id !== previous.id) : [...selected, previous.id]; redraw() }
          } else perform('draw', { source: 'discard', ...(kind === 'okey101' ? { groups } : {}) }, true)
        }, !canDraw)
        take.className = 'ok-previous-tile'; take.setAttribute('aria-label', 'Atılanı al')
        take.append(tileNode(previous)); previousArea.append(take, el('small', '', kind === 'okey101' ? 'Perine ekle / al' : 'Atılanı al'))
        center.append(previousArea)
      }
    } else {
      const waiting = el('div', 'ok-waiting')
      waiting.append(el('div', 'ok-table-mark', '✦'), el('p', '', 'Dört oyuncu hazır olduğunda taşlar dağıtılır.'))
      if (context.role === 'player') waiting.append(action('Hazırım', () => perform('ready'), busy, 'ok-primary'))
      center.append(waiting)
    }
    table.append(center)
    if (context.role === 'player' && state.indicator && state.status === 'running') {
      const discard = action('', () => { if (canDiscard && selected.length === 1) perform('discard', { tileId: selected[0] }, true) }, !canDiscard, 'ok-discard-zone')
      discard.dataset.drop = 'discard'; discard.setAttribute('aria-label', 'Taş at')
      discard.title = 'Taşı buraya sürükle veya seçip dokun'
      discard.append(el('span', 'ok-discard-outline', '↓'), el('strong', '', 'Taş at'))
      table.append(discard)
    }
    if (state.status === 'round_finished' && context.role === 'player') table.append(action('Sonraki el', () => perform('next_round'), busy, 'ok-next ok-primary'))
    if (state.status === 'finished') table.append(el('p', 'ok-next', `${state.termination ? 'Maç sonlandırıldı' : 'Oyun tamamlandı'} · Yeni oyun için lobiye dön.`))
    shell.append(tableLayout)
    if (state.winningMelds?.length) {
      const winning = el('section', 'ok-open-melds')
      winning.append(el('h3', '', 'Kazanan el'))
      state.winningMelds.forEach(group => {
        const row = el('div', 'ok-meld')
        group.tiles.forEach(tile => row.append(tileNode(tile)))
        winning.append(row)
      }); shell.append(winning)
    }
    if (state.melds?.length) {
      const melds = el('section', 'ok-open-melds')
      melds.append(el('h3', '', 'Açılan perler'))
      state.melds.forEach((group, index) => {
        const row = el('div', 'ok-meld')
        for (const side of ['start', 'end']) {
          const target = action('＋', () => {
            const tile = hand.find(tile => tile.id === selected[0])
            if (canDiscard && selected.length === 1 && tile) perform('extend', { index, side, tile: input(tile) }, true)
          }, !canDiscard, 'ok-extend')
          target.dataset.drop = `extend:${index}:${side}`
          target.setAttribute('aria-label', `${index + 1}. perin ${side === 'start' ? 'başına' : 'sonuna'} işle`)
          if (side === 'start') row.append(target)
          else { group.tiles.forEach(tile => row.append(tileNode(tile))); row.append(target) }
        }
        melds.append(row)
      }); shell.append(melds)
    }
    if (context.role === 'player' && hand.length) {
      const rackSection = el('section', 'ok-rack-section')
      rackSection.style.setProperty('--rack-columns', kind === 'okey101' ? '11' : '8')
      const tools = el('div', 'ok-rack-tools')
      tools.append(el('span', 'ok-rack-count', `${hand.length} taş`))
      const sort = el('div', 'ok-sort-tools')
      for (const [label, byNumber] of [['Renge diz', false], ['Sayıya diz', true]]) sort.append(action(label, () => {
        order = [...hand].sort((a, b) => {
          const af = okeyFace(a, state.indicator), bf = okeyFace(b, state.indicator)
          return byNumber ? af.value - bf.value || af.color - bf.color : af.color - bf.color || af.value - bf.value
        }).map(tile => tile.id); redraw()
      }, busy, 'ok-quiet'))
      tools.append(sort); rackSection.append(tools)
      const rack = el('div', 'rack ok-rack')
      rack.dataset.drop = 'rack'; rack.setAttribute('aria-label', 'Taş ıstakası')
      for (const id of order) rack.append(tileNode(hand.find(tile => tile.id === id), true))
      rack.title = 'Taşları sürükleyerek diz. Per oluşturmak için taşları sırayla seç.'
      rackSection.append(rack)
      const controls = el('div', 'ok-selection-tools')
      controls.append(el('span', '', `${selected.length} taş seçili`))
      for (const [type, label, min] of [['run', 'Seri yap', 3], ['set', 'Aynı sayı', 3], ['pair', 'Çift yap', 2]]) controls.append(action(label, () => {
        if (selected.some(id => grouped.has(id))) return
        groups.push({ kind: type, tiles: selected.map(id => input(eligible.find(tile => tile.id === id))) }); selected = []; redraw()
      }, busy || selected.length < min || (type === 'pair' && selected.length !== 2)))
      if (selected.length) controls.append(action('Seçimi kaldır', () => { selected = []; redraw() }, busy, 'ok-quiet'))
      if (selected.length) rackSection.append(controls)
      for (const id of selected) {
        const tile = eligible.find(tile => tile.id === id)
        if (!tile || !okeyWild(tile, state.indicator)) continue
        const joker = el('div', 'ok-joker-picker')
        joker.append(el('span', '', 'Okey yerine'))
        for (const [field, options] of [['color', names], ['value', Array.from({ length: 13 }, (_, i) => String(i + 1))]]) {
          const select = el('select')
          select.setAttribute('aria-label', field === 'color' ? 'Okeyin temsil ettiği renk' : 'Okeyin temsil ettiği sayı')
          options.forEach((label, index) => { const option = el('option', '', label); option.value = String(field === 'color' ? index : index + 1); select.append(option) })
          select.value = String(representations[id]?.[field] ?? (field === 'color' ? 0 : 1))
          select.onchange = () => { representations[id] = { color: 0, value: 1, ...representations[id], [field]: Number(select.value) } }
          joker.append(select)
        }; rackSection.append(joker)
      }
      if (groups.length) {
        const tray = el('div', 'ok-draft-tray')
        groups.forEach((group, index) => {
          const row = el('div', 'ok-meld ok-draft')
          group.tiles.forEach(tile => row.append(tileNode({ ...eligible.find(item => item.id === tile.id), ...(tile.as ? { displayAs: tile.as } : {}) })))
          const remove = action('×', () => { groups.splice(index, 1); redraw() }, busy, 'ok-remove')
          remove.setAttribute('aria-label', `${index + 1}. per taslağını çöz`)
          row.append(remove)
          tray.append(row)
        }); rackSection.append(tray)
        if (kind === 'okey101') rackSection.append(action('Perleri aç', () => perform('meld', { groups }, true), !canDiscard, 'ok-primary'))
        else {
          const finish = action('Eli bitir', () => {
            if (canDiscard && selected.length === 1 && !grouped.has(selected[0])) perform('finish', { tileId: selected[0], groups }, true)
          }, !canDiscard, 'ok-finish')
          finish.dataset.drop = 'finish'; rackSection.append(finish)
        }
      }
      if (kind === 'okey' && playing && hand.some(tile => !tile.falseJoker && tile.color === state.indicator?.color && tile.value === state.indicator?.value)) rackSection.append(action('Göstergeyi göster', () => perform('show_indicator'), busy, 'ok-quiet ok-indicator-action'))
      shell.append(rackSection)
    } else if (state.indicator) shell.append(el('p', 'ok-spectator', 'İzleyici modundasın. Oyuncuların ıstakaları gizlidir.'))
    if (context.retryCommand) shell.append(action('Bağlantı sonrası hamleyi tekrar dene', context.onRetry, busy, 'ok-quiet'))
    root.replaceChildren(shell)
    return cleanup
  }
  return { render, dispose: () => cleanup() }
}
import { playerPresenceMessage } from './player-presence.js'
