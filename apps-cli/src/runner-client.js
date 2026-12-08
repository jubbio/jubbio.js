import { AppBridgeHost, AppTransport, validAppHello } from '@jubbio/apps-host'
const config = JSON.parse(document.querySelector('#runner-config').textContent)
const call = async (path, input) => {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Runner-Nonce': config.nonce },
    body: JSON.stringify(input),
  })
  const result = await response.json()
  if (!response.ok || result.error)
    throw Object.assign(new Error(result.error?.code || 'SERVICE_UNAVAILABLE'), result.error)
  return result.data
}
const session = await call('/session', {})
const host = new AppBridgeHost(session.context, async (method, params) => {
  return call('/rpc', { v: 1, type: 'request', id: crypto.randomUUID(), method, params })
})
const events = new AppTransport(
  'channel',
  async () => {
    const latest = await call('/session', {})
    host.updateContext(latest.context)
    return { endpoint: latest.eventEndpoint, ticket: latest.ticket }
  },
  (type, data) => {
    if (type === 'document_changed') host.event('document.changed', data)
    if (type === 'rooms_changed') host.event('rooms.changed', data)
    if (type === 'status') host.event('lifecycle.changed', { connection: data })
    if (type === 'status') document.querySelector('#status').textContent = `Local runner · ${data}`
  }
)
events.start()
const frame = document.createElement('iframe')
frame.sandbox = 'allow-scripts allow-forms'
frame.title = session.manifest.name
frame.src = `/assets/${session.manifest.entryPoint}`
window.addEventListener('message', (event) => {
  if (!validAppHello(event, frame.contentWindow, 'null')) return
  const channel = new MessageChannel()
  if (!host.attach(channel.port1)) {
    channel.port2.close()
    return
  }
  frame.contentWindow.postMessage({ type: 'jubbio.app.port', v: 1, nonce: event.data.nonce }, '*', [
    channel.port2,
  ])
})
window.addEventListener('focus', () => events.resume())
window.addEventListener(
  'pagehide',
  () => {
    events.dispose()
    host.dispose()
  },
  { once: true }
)
document.body.append(frame)
