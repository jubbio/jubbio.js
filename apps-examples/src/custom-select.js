let sequence = 0
export function createCustomSelect({ label, options, value }) {
  const element = document.createElement('div'); element.className = 'app-select'
  const trigger = document.createElement('button'); trigger.type = 'button'; trigger.className = 'app-select-trigger'
  const selected = document.createElement('span'), badge = document.createElement('span'), arrow = document.createElement('span')
  selected.className = 'app-select-value'; badge.className = 'app-select-badge'; arrow.className = 'app-select-arrow'
  arrow.setAttribute('aria-hidden', 'true'); trigger.append(selected, badge, arrow)
  trigger.setAttribute('role', 'combobox'); trigger.setAttribute('aria-label', label)
  trigger.setAttribute('aria-haspopup', 'listbox'); trigger.setAttribute('aria-expanded', 'false')
  const list = document.createElement('div'); list.className = 'app-select app-select-menu'; list.id = `app-select-${++sequence}`
  list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', label); list.hidden = true
  trigger.setAttribute('aria-controls', list.id)
  let current = value, active = options.findIndex(option => option.value === value)
  const rows = options.map((option, index) => {
    const row = document.createElement('button'); row.type = 'button'; row.tabIndex = -1
    row.className = 'app-select-option'; row.id = `${list.id}-${index}`; row.setAttribute('role', 'option')
    const copy = document.createElement('span'), title = document.createElement('strong'), detail = document.createElement('small'), time = document.createElement('span'), check = document.createElement('span')
    copy.className = 'app-select-copy'; title.textContent = option.title; detail.textContent = option.detail
    time.className = 'app-select-badge'; time.textContent = option.badge; check.className = 'app-select-check'; check.textContent = '✓'; check.setAttribute('aria-hidden', 'true')
    copy.append(title, detail); row.append(copy, time, check)
    row.onmousedown = event => event.preventDefault()
    row.onclick = () => choose(index)
    row.onpointermove = () => highlight(index)
    list.append(row); return row
  })
  function paint() {
    const option = options.find(option => option.value === current)
    selected.textContent = option?.title || ''; badge.textContent = option?.badge || ''
    rows.forEach((row, index) => row.setAttribute('aria-selected', String(options[index].value === current)))
  }
  function highlight(index) {
    active = index
    rows.forEach((row, i) => row.classList.toggle('is-active', i === index))
    trigger.setAttribute('aria-activedescendant', rows[index].id)
    rows[index].scrollIntoView?.({ block: 'nearest' })
  }
  function close() {
    list.hidden = true; trigger.setAttribute('aria-expanded', 'false'); trigger.removeAttribute('aria-activedescendant')
    element.append(list)
  }
  function position() {
    if (list.hidden) return
    const rect = trigger.getBoundingClientRect(), below = window.innerHeight - rect.bottom - 18, above = rect.top - 18
    const upwards = below < 220 && above > below
    list.style.width = `${rect.width}px`; list.style.left = `${rect.left}px`
    list.style.maxHeight = `${Math.max(100, Math.min(280, upwards ? above : below))}px`
    list.style.top = upwards ? 'auto' : `${rect.bottom + 6}px`
    list.style.bottom = upwards ? `${window.innerHeight - rect.top + 6}px` : 'auto'
  }
  function open() {
    if (trigger.disabled) return
    // Stay inside the accessible dialog, but outside its scrolling form.
    ;(element.closest('[role="dialog"]') || document.body).append(list)
    list.hidden = false; trigger.setAttribute('aria-expanded', 'true')
    position()
    highlight(Math.max(0, options.findIndex(option => option.value === current)))
  }
  function choose(index) {
    current = options[index].value; paint(); close(); trigger.focus(); api.onchange?.()
  }
  trigger.onclick = () => list.hidden ? open() : close()
  trigger.onkeydown = event => {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
      event.preventDefault()
      if (list.hidden) { open(); return }
      if (event.key === 'Enter' || event.key === ' ') { choose(active); return }
      highlight(event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (active + (event.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length)
    } else if (event.key === 'Escape' && !list.hidden) { event.preventDefault(); event.stopPropagation(); close() }
    else if (event.key === 'Tab') close()
  }
  const outside = event => { if (!element.contains(event.target) && !list.contains(event.target)) close() }
  document.addEventListener('pointerdown', outside)
  window.addEventListener('resize', position)
  window.addEventListener('scroll', position, true)
  element.append(trigger, list)
  const api = {
    element, onchange: null, close,
    get value() { return current }, set value(value) { current = value; paint() },
    get disabled() { return trigger.disabled }, set disabled(value) { trigger.disabled = value; if (value) close() },
    dispose() {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); list.remove()
    },
  }
  paint(); return api
}
