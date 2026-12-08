import { createJubbioApp, participantDisplayName } from '@jubbio/apps'
import { mountLobby } from './lobby-view.js'
import { applyAppTheme } from './theme.js'
const kind = document.querySelector('meta[name="app-kind"]').content
document.body.dataset.appKind = kind
const app = createJubbioApp(),
  root = document.querySelector('#app'),
  error = document.querySelector('#error'),
  connection = document.querySelector('#connection')
document.querySelector('#title').textContent = `Jubbio · ${kind === 'chess' ? 'Satranç' : kind}`
const element = (tag, text, className) => {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}
const button = (text, action, disabled = false) => {
  const node = element('button', text)
  node.type = 'button'
  node.disabled = disabled
  node.onclick = () => void attempt(action)
  return node
}
const input = (placeholder, type = 'text') => {
  const node = element('input')
  node.placeholder = placeholder
  node.type = type
  node.setAttribute('aria-label', placeholder)
  return node
}
const select = (label, options) => {
  const node = element('select')
  node.setAttribute('aria-label', label)
  for (const [value, title] of options) {
    const option = element('option', title)
    option.value = value
    node.append(option)
  }
  return node
}
let busy = false,
  roomId = null,
  currentRoomRole = 'player',
  snapshot = null,
  disposeView = () => {},
  retryCommand = null
async function attempt(action) {
  if (busy) return
  busy = true
  error.textContent = ''
  try {
    await action()
  } catch (failure) {
    const messages = {
      TIMEOUT: 'Odaya bağlantı zaman aşımına uğradı. Tekrar deneyebilirsin.',
      SERVICE_UNAVAILABLE: 'Oyun sunucusuna şu an ulaşılamıyor. Biraz sonra tekrar dene.',
      ROOM_FULL: 'Bu masa dolu. Başka bir masaya katılabilir veya izleyebilirsin.',
      ROOM_EXPIRED: 'Bu masa kapanmış. Başka bir masa seçebilirsin.',
      VERSION_CONFLICT: 'Oyun sürümü güncellendi. Oda listesini yenileyip tekrar dene.',
    }
    error.textContent = messages[failure.code] || failure.message || 'İşlem tamamlanamadı. Tekrar dene.'
    console.warn('Jubbio app operation failed', { code: failure.code || 'UNKNOWN' })
  } finally {
    busy = false
  }
}
const command = async (name, data) => {
  const requestId = crypto.randomUUID()
  retryCommand = { roomId, name, data, requestId }
  try {
    const result = await app.rooms.command(roomId, name, data, { requestId })
    retryCommand = null
    return result
  } catch (failure) {
    if (!['TIMEOUT', 'SERVICE_UNAVAILABLE'].includes(failure.code)) retryCommand = null
    renderGame()
    throw failure
  }
}
const chessView =
  kind === 'chess'
    ? (await import('./chess-view.js')).createChessView({
        root,
        user: () => app.context.user,
        clock: () => app.clock.now(roomId),
        attempt,
        onCommand: command,
        onRedraw: renderGame,
        onLeave: async () => {
          await leaveRoom()
        },
        onRetry: async () => {
          const pending = retryCommand
          if (!pending) return
          await app.rooms.command(pending.roomId, pending.name, pending.data, {
            requestId: pending.requestId,
          })
          retryCommand = null
          renderGame()
        },
      })
    : null
const okeyView = ['okey', 'okey101'].includes(kind)
  ? (await import('./okey-view.js')).createOkeyView({
      root, kind, user: () => app.context.user, onRedraw: renderGame,
      displayName: (id, participants) => participantDisplayName(participants?.find(p => p.id === id), id === app.context.user.id ? participantDisplayName(app.context.user) : 'Oyuncu'),
      onCommand: async (name, data) => {
        error.textContent = ''
        try { return await command(name, data) }
        catch (failure) {
          error.textContent = ['TIMEOUT', 'SERVICE_UNAVAILABLE'].includes(failure.code)
            ? 'Bağlantı bekleniyor. Hamleyi tekrar deneyebilirsin.'
            : 'Hamle kabul edilmedi. Sıranı, perlerdeki taş sırasını ve okeyin temsil ettiği değeri kontrol et.'
          throw failure
        }
      },
      onLeave: () => void attempt(leaveRoom),
    })
  : null
app.on('lifecycle.changed', (event) => {
  connection.textContent = event.connection || 'Bağlı'
})
app.on('room.status', (event) => {
  connection.textContent = event.status
})
app.on('rooms.changed', (event) => {
  if (event.reason === 'removed' && event.roomId === roomId)
    void leaveRoom().catch(failure => { error.textContent = failure.message || 'Lobi açılamadı.' })
})
app.on('room.snapshot', (value) => {
  if (
    value.roomId === roomId &&
    (!snapshot ||
      value.epoch !== snapshot.epoch ||
      value.version > snapshot.version ||
      (value.version === snapshot.version && (value.sequence || 0) >= (snapshot.sequence || 0)))
  ) {
    snapshot = value
    try {
      renderGame()
    } catch (failure) {
      error.textContent = 'Oyun ekranı güncellenemedi. Tarayıcı konsolunda hata ayrıntısı var.'
      throw failure
    }
  }
})
window.addEventListener(
  'pagehide',
  () => {
    disposeView()
    app.dispose()
  },
  { once: true }
)
await app.connect()
applyAppTheme(app.context)
app.on('context.changed', context => applyAppTheme(context))
connection.textContent = 'Bağlı'
if (kind === 'todo') await renderTodo()
else if (kind === 'alarm') await renderAlarms()
else if (app.context.initialRoom) {
  await attempt(() => join(app.context.initialRoom.roomId, app.context.initialRoom.role))
  if (!roomId) await lobby()
} else await lobby()

async function renderTodo() {
  let value = { items: [] },
    version = 0,
    active = true
  const reload = async () => {
    const doc = await app.documents.get('todo')
    if (!active || doc.version < version) return
    version = doc.version
    value = doc.value || { items: [] }
    render()
  }
  const update = async (items) => {
    try {
      const doc = await app.documents.update('todo', { items }, version)
      value = doc.value
      version = doc.version
      render()
    } catch (failure) {
      await reload()
      throw failure
    }
  }
  const render = () => {
    root.replaceChildren(
      element('h2', 'Ortak yapılacaklar'),
      element('p', `Sürüm ${version} · Değişiklikler kanaldaki herkesle paylaşılır.`, 'muted')
    )
    const form = element('form'),
      title = input('Yeni görev')
    title.maxLength = 120
    const add = element('button', 'Ekle')
    add.type = 'submit'
    form.append(title, add)
    form.onsubmit = (event) => {
      event.preventDefault()
      if (title.value.trim())
        void attempt(() =>
          update([
            ...value.items,
            { id: crypto.randomUUID(), title: title.value.trim(), done: false },
          ])
        )
    }
    root.append(form)
    for (const item of value.items) {
      const row = element('div', undefined, 'row card'),
        label = element('label'),
        checkbox = input('Tamamlandı', 'checkbox')
      checkbox.checked = item.done
      checkbox.onchange = () =>
        void attempt(() =>
          update(
            value.items.map((current) =>
              current.id === item.id ? { ...current, done: checkbox.checked } : current
            )
          )
        )
      label.append(checkbox, document.createTextNode(` ${item.title}`))
      row.append(
        label,
        button('Sil', () => update(value.items.filter((current) => current.id !== item.id)))
      )
      root.append(row)
    }
  }
  const off = app.on('document.changed', (event) => {
    if (event.key === 'todo' && event.scope === 'channel')
      void reload().catch((failure) => {
        error.textContent = failure.message
      })
  })
  disposeView = () => {
    active = false
    off()
  }
  await reload()
}
async function renderAlarms() {
  root.replaceChildren(
    element('h2', 'Alarmlar'),
    element(
      'p',
      'Uygulamayı kapatsanız da alarm sunucuda çalışır. DND sırasında bildirim sesi/gösterimi bastırılır.',
      'muted'
    )
  )
  const form = element('form'),
    title = input('Alarm başlığı'),
    due = input('Alarm zamanı', 'datetime-local'),
    repeat = input('Tekrar aralığı (dakika)', 'number')
  title.maxLength = 120
  repeat.min = '1'
  const add = element('button', 'Alarm kur')
  add.type = 'submit'
  form.append(title, due, repeat, add)
  root.append(form)
  const list = element('div')
  root.append(list)
  const reload = async () => {
    list.replaceChildren()
    for (const job of await app.jobs.list()) {
      const row = element('div', undefined, 'row card')
      row.append(
        element('span', `${job.title} · ${new Date(job.due_at).toLocaleString()} · ${job.status}`),
        button('Sil', async () => {
          await app.jobs.delete(job.id)
          await reload()
        })
      )
      list.append(row)
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault()
    void attempt(async () => {
      await app.jobs.create({
        title: title.value,
        dueAt: new Date(due.value).toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(repeat.value ? { repeatMinutes: Number(repeat.value) } : {}),
      })
      title.value = ''
      await reload()
    })
  }
  await reload()
}
async function leaveRoom() {
  const previous = roomId
  if (!previous) return
  roomId = null
  snapshot = null
  retryCommand = null
  disposeView()
  disposeView = () => {}
  try { await app.rooms.leave(previous) }
  catch (failure) { if (failure.code !== 'NOT_FOUND' && failure.code !== 'ROOM_EXPIRED') throw failure }
  finally { await lobby() }
}
async function lobby() {
  disposeView()
  disposeView = () => {}
  roomId = null
  snapshot = null
  disposeView = await mountLobby({
    root,
    app,
    element,
    input,
    button,
    onJoin: join,
    onError: (failure) => {
      error.textContent = failure.message || 'Oda listesi güncellenemedi.'
    },
  })
}
async function join(id, role) {
  const initial = await app.rooms.join(id, role)
  disposeView()
  disposeView = () => {}
  roomId = id
  currentRoomRole = role
  snapshot = initial
  renderGame()
}
function renderGame() {
  if (!snapshot) return
  if (kind === 'cooperative') { renderCoop(); return }
  disposeView()
  const context = {
    roomId, role: currentRoomRole, participants: snapshot.participants,
    privateState: snapshot.privateState, retryCommand,
    onRetry: () => void attempt(async () => {
      const pending = retryCommand
      if (!pending) return
      await app.rooms.command(pending.roomId, pending.name, pending.data, { requestId: pending.requestId })
      retryCommand = null
      renderGame()
    }),
  }
  if (kind === 'chess') disposeView = chessView.render(snapshot.publicState, context)
  else if (okeyView) disposeView = okeyView.render(snapshot.publicState, context)
}
let coopCanvas = null,
  coopInitialized = false,
  lastCoop = null,
  keys = new Set(),
  inputSequence = 0
function renderCoop() {
  lastCoop = snapshot.publicState
  if (!lastCoop?.resources) {
    root.replaceChildren(element('p', 'Oda bağlanıyor…'))
    return
  }
  inputSequence = Math.max(inputSequence, snapshot.privateState?.lastInputSequence || 0)
  if (coopInitialized && coopCanvas?.isConnected) return
  disposeView()
  coopInitialized = true
  root.replaceChildren(element('h2', 'Birlikte hayatta kal'))
  const toolbar = element('div', undefined, 'toolbar')
  toolbar.append(
    button('Oyuna katıl', () => command('ready', {})),
    button('Yemek ye', () => command('eat', {})),
    button('Odadan ayrıl', async () => {
      await leaveRoom()
    })
  )
  root.append(toolbar)
  coopCanvas = element('canvas')
  coopCanvas.width = 900
  coopCanvas.height = 600
  root.append(
    coopCanvas,
    element(
      'p',
      'WASD / ok tuşlarıyla hareket edin. Kaynağa yaklaşınca toplama düğmesini kullanın.',
      'muted'
    )
  )
  const inventory = element('p'),
    resources = element('div', undefined, 'toolbar')
  root.append(inventory, resources)
  for (const resource of lastCoop?.resources || [])
    resources.append(
      button(`${resource.kind} topla`, () => command('collect', { resourceId: resource.id }))
    )
  const down = (event) => {
    if (['INPUT', 'SELECT'].includes(event.target.tagName)) return
    if (
      ['w', 'a', 's', 'd', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)
    ) {
      event.preventDefault()
      keys.add(event.key)
    }
  }
  const up = (event) => keys.delete(event.key),
    blur = () => keys.clear()
  window.addEventListener('keydown', down)
  window.addEventListener('keyup', up)
  window.addEventListener('blur', blur)
  let stopped = false,
    frame = 0
  const draw = () => {
    if (stopped) return
    const ctx = coopCanvas.getContext('2d')
    ctx.clearRect(0, 0, 900, 600)
    for (const resource of lastCoop?.resources || []) {
      ctx.fillStyle = resource.kind === 'wood' ? '#72543f' : '#ed7ea2'
      ctx.beginPath()
      ctx.arc(resource.x * 9, resource.y * 6, 15, 0, Math.PI * 2)
      ctx.fill()
    }
    for (const [id, player] of Object.entries(lastCoop?.players || {})) {
      ctx.fillStyle = id === app.context.user.id ? '#f1ce55' : '#89c7ed'
      ctx.beginPath()
      ctx.arc(player.x * 9, player.y * 6, 12, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#fff'
      ctx.font = '14px system-ui'
      ctx.fillText(`${id} · ${Math.floor(player.hunger)}`, player.x * 9 - 18, player.y * 6 - 20)
    }
    inventory.textContent = `Odun: ${snapshot.privateState?.wood || 0} · Yemek: ${snapshot.privateState?.food || 0}`
    frame = requestAnimationFrame(draw)
  }
  draw()
  const timer = setInterval(() => {
    if (!snapshot.privateState || !lastCoop?.players?.[app.context.user.id]) return
    const x =
        Number(keys.has('d') || keys.has('ArrowRight')) -
        Number(keys.has('a') || keys.has('ArrowLeft')),
      y =
        Number(keys.has('s') || keys.has('ArrowDown')) -
        Number(keys.has('w') || keys.has('ArrowUp'))
    void app.rooms.command(roomId, 'input', { x, y, sequence: ++inputSequence }).catch(() => {})
  }, 100)
  disposeView = () => {
    stopped = true
    coopInitialized = false
    cancelAnimationFrame(frame)
    clearInterval(timer)
    keys.clear()
    window.removeEventListener('keydown', down)
    window.removeEventListener('keyup', up)
    window.removeEventListener('blur', blur)
  }
}
