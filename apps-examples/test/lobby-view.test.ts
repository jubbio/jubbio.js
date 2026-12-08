// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { mountLobby } from '../src/lobby-view.js'
afterEach(() => { document.body.replaceChildren(); document.body.className = '' })
const seed = [
  { id: 'a', name: 'Akşam masası', participants: 2, capacity: 4, status: 'waiting', canClose: true },
  { id: 'b', name: 'Dolu masa', participants: 4, capacity: 4, status: 'running' },
  { id: 'c', name: 'Kendi masam', participants: 4, capacity: 4, status: 'running', myRole: 'player' },
  { id: 'd', name: 'Eski masa', participants: 4, capacity: 4, status: 'finished', canClose: true },
]
async function setup(initial = seed, kind = 'okey') {
  const root = document.createElement('main'); document.body.append(root); document.body.dataset.appKind = kind
  let listener: any, errorListener: any, rows = structuredClone(initial)
  const errors = vi.fn(), onJoin = vi.fn()
  const element = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node }
  const input = placeholder => { const node = document.createElement('input'); node.placeholder = placeholder; return node }
  const button = (label, callback, disabled) => { const node = document.createElement('button'); node.type = 'button'; node.textContent = label; node.disabled = disabled; node.onclick = () => { void Promise.resolve().then(callback).catch(errors) }; return node }
  const refresh = vi.fn(async () => listener(rows)), disposeWatcher = vi.fn()
  const app = { rooms: {
    watch: (next, fail) => { listener = next; errorListener = fail; queueMicrotask(() => listener(rows)); return { refresh, dispose: disposeWatcher } },
    create: vi.fn(async name => { const room = { ...seed[0], id: 'new', name }; rows.push(room); listener(rows); return room }),
    close: vi.fn(async id => { rows.find(room => room.id === id).status = 'finished'; listener(rows) }),
    delete: vi.fn(async id => { rows = rows.filter(room => room.id !== id); listener(rows) }),
  } }
  const dispose = await mountLobby({ root, app, element, input, button, onJoin, onError: errors })
  const click = label => (Array.from(root.querySelectorAll('button')).find(node => node.textContent === label) as HTMLButtonElement).click()
  return { root, app, click, onJoin, dispose, refresh, disposeWatcher, fail: error => errorListener(error), emit: data => listener(data), errors }
}

it('separates active/archived rooms and allows returning to a full owned room', async () => {
  const ui = await setup()
  expect(ui.root.querySelectorAll('.lobby-room')).toHaveLength(3)
  expect((ui.root.querySelector('[data-room-id="b"] .lobby-play') as HTMLButtonElement).disabled).toBe(true)
  ;(ui.root.querySelector('[data-room-id="c"] .lobby-play') as HTMLButtonElement).click()
  await vi.waitFor(() => expect(ui.onJoin).toHaveBeenCalledWith('c', 'player'))
  ui.click('Tümü'); await vi.waitFor(() => expect(ui.root.querySelectorAll('.lobby-room')).toHaveLength(4))
  expect((ui.root.querySelector('[data-room-id="d"] .lobby-play') as HTMLButtonElement).disabled).toBe(true)
  ui.dispose()
})

it('searches Turkish names and recovers from empty results without fetching', async () => {
  const ui = await setup()
  const search = ui.root.querySelector('[aria-label="Masa ara"]') as HTMLInputElement
  search.value = 'AKŞAM'; search.dispatchEvent(new Event('input'))
  expect(ui.root.querySelectorAll('.lobby-room')).toHaveLength(1)
  search.value = 'missing'; search.dispatchEvent(new Event('input'))
  expect(ui.root.textContent).toContain('Masa bulunamadı')
  ui.click('Aramayı temizle'); await vi.waitFor(() => expect(ui.root.querySelectorAll('.lobby-room')).toHaveLength(3))
  expect(ui.refresh).not.toHaveBeenCalled(); ui.dispose()
})

it('creates a named room from the optional form and receives the live result', async () => {
  const ui = await setup([])
  ui.click('Oda oluştur'); await vi.waitFor(() => expect((ui.root.querySelector('form') as HTMLFormElement).hidden).toBe(false))
  ;(ui.root.querySelector('[aria-label="Masa adı"]') as HTMLInputElement).value = '  Yeni masa  '
  ui.click('Oluştur')
  await vi.waitFor(() => expect(ui.app.rooms.create).toHaveBeenCalledWith('Yeni masa'))
  await vi.waitFor(() => expect(ui.onJoin).toHaveBeenCalledWith('new', 'player'))
  await vi.waitFor(() => expect(ui.root.querySelectorAll('.lobby-room')).toHaveLength(1))
  expect((ui.root.querySelector('form') as HTMLFormElement).hidden).toBe(true)
  expect(ui.errors).not.toHaveBeenCalled(); ui.dispose()
})

it('opens chess creation in a keyboard-accessible modal and passes clock settings', async () => {
  const ui = await setup([], 'chess')
  try {
    ui.click('Oda oluştur')
    await vi.waitFor(() => expect((ui.root.querySelector('[role="dialog"]') as HTMLElement).hidden).toBe(false))
    const mode = ui.root.querySelector('[role="combobox"]') as HTMLButtonElement
    mode.click()
    ;(ui.root.querySelectorAll('[role="option"]')[1] as HTMLButtonElement).click()
    expect((ui.root.querySelector('[aria-label="Süre (dakika)"]') as HTMLInputElement).value).toBe('3')
    ui.click('Oluştur')
    await vi.waitFor(() => expect(ui.app.rooms.create).toHaveBeenCalledWith('Yeni oyun', { initialSeconds: 180, incrementSeconds: 2 }))
    await vi.waitFor(() => expect(ui.onJoin).toHaveBeenCalledWith('new', 'player'))
  } finally { ui.dispose() }
})

it('closes the creation modal with Escape and restores focus', async () => {
  const ui = await setup([], 'chess')
  try {
    ui.click('Oda oluştur')
    const modal = ui.root.querySelector('[role="dialog"]') as HTMLElement
    await vi.waitFor(() => expect(modal.hidden).toBe(false))
    modal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(modal.hidden).toBe(true)
    expect(document.activeElement?.textContent).toBe('Oda oluştur')
  } finally { ui.dispose() }
})

it('shows load failures, retries, and ignores late events after disposal', async () => {
  const ui = await setup()
  ui.fail(Error('offline'))
  expect(ui.root.textContent).toContain('Masalar yüklenemedi')
  ui.click('Tekrar dene'); await vi.waitFor(() => expect(ui.root.querySelectorAll('.lobby-room')).toHaveLength(3))
  ui.dispose(); const text = ui.root.textContent; ui.emit([])
  expect(ui.root.textContent).toBe(text)
  expect(ui.disposeWatcher).toHaveBeenCalledOnce()
  expect(document.body.classList.contains('app-lobby-open')).toBe(false)
})

it('keeps archive deletion behind the existing second explicit click', async () => {
  const ui = await setup()
  ui.click('Tümü'); await vi.waitFor(() => expect(ui.root.querySelector('[data-room-id="d"]')).not.toBeNull())
  ui.click('Arşivi sil'); await vi.waitFor(() => expect(ui.root.textContent).toContain('Kalıcı sil'))
  expect(ui.app.rooms.delete).not.toHaveBeenCalled()
  ui.click('Kalıcı sil'); await vi.waitFor(() => expect(ui.app.rooms.delete).toHaveBeenCalledWith('d'))
  await vi.waitFor(() => expect(ui.root.querySelector('[data-room-id="d"]')).toBeNull()); ui.dispose()
})
