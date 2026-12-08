import { createCustomSelect } from './custom-select.js'
// Sample apps opt into this view. The SDK watcher remains authoritative.
export async function mountLobby({ root, app, element, input, button, onJoin, onError }) {
  let rooms = [], loading = true, failed = false, disposed = false, pending = false
  let filter = 'active', armedDelete = null, watcher
  const title = { chess: 'Satranç', okey: 'Okey', okey101: '101 Okey', cooperative: 'Birlikte oyna' }[document.body.dataset.appKind] || 'Oyun odaları'
  const node = (tag, className, text) => element(tag, text, className)
  const shell = node('section', 'app-lobby')
  shell.setAttribute('aria-label', `${title} lobisi`)
  document.body.classList.add('app-lobby-open')
  const makeButton = (label, callback, disabled = false, className = '') => {
    const control = button(label, callback, disabled)
    control.className = `lobby-button ${className}`
    return control
  }
  async function run(operation) {
    if (pending || disposed) return
    pending = true; updateControls(); renderRooms()
    try { return await operation() }
    finally { if (!disposed) { pending = false; updateControls(); renderRooms() } }
  }
  async function reload() {
    try { await watcher.refresh() }
    catch (error) { if (!disposed) { failed = true; loading = false; renderRooms() }; throw error }
  }
  const heading = node('div', 'lobby-heading'), headingText = node('div', 'lobby-heading-text')
  headingText.append(node('h1', '', title), node('p', '', 'Bir masaya katıl veya kendi masanı aç.'))
  const createToggle = makeButton('Oda oluştur', () => {
    openCreate()
  }, false, 'lobby-primary')
  createToggle.setAttribute('aria-expanded', 'false'); createToggle.setAttribute('aria-controls', 'lobby-create-form')
  heading.append(headingText, createToggle)
  const createForm = node('form', 'lobby-create')
  createForm.id = 'lobby-create-form'; createForm.hidden = true
  const createModal = node('div', 'lobby-modal')
  createModal.hidden = true; createModal.setAttribute('role', 'dialog'); createModal.setAttribute('aria-modal', 'true')
  createModal.setAttribute('aria-labelledby', 'lobby-create-title')
  const modalTitle = node('h2', '', 'Oda oluştur'); modalTitle.id = 'lobby-create-title'
  const formError = node('p', 'lobby-form-error'); formError.setAttribute('role', 'alert')
  let mode, minutes, increment
  function openCreate() {
    createModal.hidden = false; createForm.hidden = false
    createToggle.setAttribute('aria-expanded', 'true'); formError.textContent = ''; name.focus()
  }
  function closeCreate() {
    if (pending) return
    mode?.close(); createModal.hidden = true; createForm.hidden = true
    createToggle.setAttribute('aria-expanded', 'false'); createToggle.focus()
  }
  createModal.onclick = event => { if (event.target === createModal) closeCreate() }
  createModal.onkeydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); closeCreate() }
    if (event.key === 'Tab') {
      const controls = [...createForm.querySelectorAll('input:not(:disabled), select:not(:disabled), button:not(:disabled)')]
      const first = controls[0], last = controls.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
  }
  const label = node('label', '', 'Masa adı'), name = input('Örneğin: Akşam masası')
  name.id = 'lobby-room-name'; name.maxLength = 80; label.htmlFor = name.id; name.setAttribute('aria-label', 'Masa adı')
  const createFields = node('div', 'lobby-create-fields')
  const submit = makeButton('Oluştur', () => createForm.requestSubmit(), false, 'lobby-primary')
  const cancel = makeButton('Vazgeç', () => {
    closeCreate()
  }, false, 'lobby-quiet')
  createFields.append(submit, cancel); createForm.append(modalTitle, label, name)
  if (document.body.dataset.appKind === 'chess') {
    const settings = node('div', 'lobby-chess-settings')
    const field = (text, control) => { const label = node('label', '', text); control.setAttribute('aria-label', text); label.append(control); settings.append(label) }
    mode = createCustomSelect({ label: 'Oyun modu', value: '5+0', options: [
      { value: '1+0', title: 'Yıldırım', detail: '1 dakika · Ek süre yok', badge: '1+0' },
      { value: '3+2', title: 'Blitz', detail: '3 dakika · Hamle başına 2 saniye', badge: '3+2' },
      { value: '5+0', title: 'Blitz', detail: '5 dakika · Ek süre yok', badge: '5+0' },
      { value: '10+0', title: 'Hızlı', detail: '10 dakika · Ek süre yok', badge: '10+0' },
      { value: '15+10', title: 'Hızlı', detail: '15 dakika · Hamle başına 10 saniye', badge: '15+10' },
      { value: '30+0', title: 'Klasik', detail: '30 dakika · Ek süre yok', badge: '30+0' },
      { value: 'custom', title: 'Özel süre', detail: 'Süreyi ve artışı kendin belirle', badge: 'Özel' },
    ] })
    mode.value = '5+0'
    minutes = input('Süre (dakika)'); minutes.type = 'number'; minutes.min = '1'; minutes.max = '180'; minutes.step = '1'; minutes.required = true; minutes.value = '5'
    increment = input('Hamle başına ek süre (saniye)'); increment.type = 'number'; increment.min = '0'; increment.max = '60'; increment.step = '1'; increment.required = true; increment.value = '0'
    mode.onchange = () => { if (mode.value !== 'custom') [minutes.value, increment.value] = mode.value.split('+') }
    minutes.oninput = increment.oninput = () => { mode.value = 'custom' }
    const modeField = node('div', 'lobby-mode-field'); modeField.append(node('span', 'lobby-mode-label', 'Oyun modu'), mode.element); settings.append(modeField);
    field('Süre (dakika)', minutes); field('Hamle başına ek süre (saniye)', increment)
    createForm.append(settings)
  }
  createForm.append(formError, createFields); createModal.append(createForm)
  createForm.onsubmit = event => {
    event.preventDefault()
    if (!createForm.reportValidity()) return
    formError.textContent = ''
    void run(async () => {
      const title = name.value.trim() || 'Yeni oyun'
      const room = minutes
        ? await app.rooms.create(title, { initialSeconds: Number(minutes.value) * 60, incrementSeconds: Number(increment.value) })
        : await app.rooms.create(title)
      if (disposed) return
      await onJoin(room.id, 'player')
      if (disposed) return
      name.value = ''; search.value = ''; filter = 'active'
      createModal.hidden = true; createForm.hidden = true; createToggle.setAttribute('aria-expanded', 'false')
      await reload()
    }).catch(error => { if (!disposed) { formError.textContent = 'Oda açılamadı. Ayarları kontrol edip tekrar dene.'; onError?.(error) } })
  }
  const toolbar = node('div', 'lobby-toolbar'), tabs = node('div', 'lobby-tabs')
  tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', 'Masa filtresi')
  const activeTab = makeButton('Açık masalar', () => { filter = 'active'; renderRooms() }, false, 'lobby-tab')
  const allTab = makeButton('Tümü', () => { filter = 'all'; renderRooms() }, false, 'lobby-tab')
  tabs.append(activeTab, allTab)
  const search = input('Masa ara')
  search.type = 'search'; search.className = 'lobby-search'; search.setAttribute('aria-label', 'Masa ara'); search.oninput = renderRooms
  const refresh = makeButton('↻', () => run(async () => { failed = false; await reload() }), false, 'lobby-refresh')
  refresh.setAttribute('aria-label', 'Masaları yenile'); refresh.title = 'Masaları yenile'
  toolbar.append(tabs, search, refresh)
  const list = node('div', 'lobby-list'), footer = node('div', 'lobby-footer'), count = node('span'), live = node('span', 'lobby-live')
  list.setAttribute('aria-label', 'Oyun masaları'); footer.append(live, count)
  shell.append(heading, toolbar, list, footer, createModal); root.replaceChildren(shell)
  function updateControls() {
    for (const control of [createToggle, submit, cancel, name, refresh, mode, minutes, increment].filter(Boolean)) control.disabled = pending
    submit.textContent = pending ? 'Açılıyor…' : 'Oluştur'
    createForm.setAttribute('aria-busy', String(pending))
  }
  function renderRooms() {
    if (disposed) return
    const query = search.value.trim().toLocaleLowerCase('tr')
    const visible = rooms.filter(room => (filter === 'all' || room.status !== 'finished') && (!query || room.name.toLocaleLowerCase('tr').includes(query)))
    activeTab.setAttribute('aria-pressed', String(filter === 'active')); allTab.setAttribute('aria-pressed', String(filter === 'all'))
    list.setAttribute('aria-busy', String(loading)); count.textContent = loading ? '' : `${visible.length} masa`
    live.textContent = failed ? 'Bağlantı yok' : loading ? 'Bağlanıyor' : 'Canlı'
    live.dataset.state = failed ? 'failed' : loading ? 'loading' : 'connected'
    list.replaceChildren()
    if (loading) {
      const skeleton = node('div', 'lobby-loading')
      skeleton.setAttribute('role', 'status'); skeleton.setAttribute('aria-label', 'Masalar yükleniyor')
      for (let index = 0; index < 3; index++) skeleton.append(node('div', 'lobby-skeleton'))
      list.append(skeleton); return
    }
    if (failed || !visible.length) {
      const empty = node('div', 'lobby-empty'), mark = node('div', 'lobby-empty-mark')
      mark.setAttribute('aria-hidden', 'true'); mark.append(node('i'), node('i'), node('i'))
      empty.append(mark, node('h2', '', failed ? 'Masalar yüklenemedi' : query ? 'Masa bulunamadı' : filter === 'all' ? 'Henüz masa yok' : 'Henüz açık masa yok'))
      empty.append(node('p', '', failed ? 'Bağlantını kontrol edip tekrar deneyebilirsin.' : query ? 'Başka bir masa adı aramayı dene.' : 'İlk masayı açıp arkadaşlarınla oynamaya başla.'))
      empty.append(failed ? makeButton('Tekrar dene', () => run(async () => { failed = false; await reload() }), pending)
        : query ? makeButton('Aramayı temizle', () => { search.value = ''; renderRooms(); search.focus() }, false, 'lobby-quiet')
          : makeButton('Masa aç', openCreate, pending, 'lobby-quiet'))
      list.append(empty); return
    }
    const columns = node('div', 'lobby-columns'); columns.setAttribute('aria-hidden', 'true')
    columns.append(node('span', '', 'Masa'), node('span', '', 'Oyuncular'), node('span')); list.append(columns)
    for (const room of visible) {
      const full = room.participants >= room.capacity, finished = room.status === 'finished'
      const row = node('article', `lobby-room${room.myRole === 'player' ? ' is-mine' : ''}`)
      row.dataset.roomId = room.id; row.setAttribute('aria-label', room.name)
      const info = node('div', 'lobby-room-info')
      const status = node('span', `lobby-status status-${room.status}`, finished ? 'Tamamlandı' : room.status === 'running' ? 'Oynanıyor' : 'Oyuncu bekleniyor')
      if (room.myRole === 'player' && !finished) status.append(node('span', 'lobby-own', 'Senin masan'))
      info.append(node('h2', '', room.name), status)
      const seats = node('div', 'lobby-seats'), dots = node('div', 'lobby-seat-dots')
      seats.setAttribute('aria-label', `${room.participants}/${room.capacity} oyuncu`); dots.setAttribute('aria-hidden', 'true')
      for (let seat = 0; seat < Math.min(room.capacity, 8); seat++) dots.append(node('i', seat < room.participants ? 'occupied' : ''))
      seats.append(dots, node('span', '', `${room.participants}/${room.capacity}`))
      const actions = node('div', 'lobby-room-actions')
      actions.append(
        makeButton(room.myRole === 'player' && !finished ? 'Devam et' : full && !finished ? 'Dolu' : 'Oyna', () => run(() => onJoin(room.id, 'player')), pending || finished || (full && room.myRole !== 'player'), 'lobby-play'),
        makeButton('İzle', () => run(() => onJoin(room.id, 'spectator')), pending, 'lobby-quiet'))
      if (room.canClose) {
        const menu = node('details', 'lobby-room-menu'), trigger = node('summary', '', '···'), options = node('div', 'lobby-menu-options')
        trigger.setAttribute('aria-label', `${room.name}: masa seçenekleri`)
        options.append(finished ? makeButton(armedDelete === room.id ? 'Kalıcı sil' : 'Arşivi sil', () => {
          if (armedDelete !== room.id) { armedDelete = room.id; options.querySelector('button').textContent = 'Kalıcı sil'; return }
          return run(async () => { await app.rooms.delete(room.id); armedDelete = null; await reload() })
        }, pending, 'lobby-danger') : makeButton('Odayı kapat', () => run(async () => { await app.rooms.close(room.id); await reload() }), pending, 'lobby-danger'))
        menu.append(trigger, options); actions.append(menu)
      } else actions.append(node('span', 'lobby-menu-spacer'))
      row.append(info, seats, actions); list.append(row)
    }
  }
  renderRooms()
  watcher = app.rooms.watch(value => { if (!disposed) { rooms = value; loading = false; failed = false; renderRooms() } }, error => {
    if (!disposed) { loading = false; failed = true; renderRooms(); onError?.(error) }
  })
  return () => { disposed = true; mode?.dispose(); watcher.dispose(); document.body.classList.remove('app-lobby-open') }
}
