import {
  isBridgeRequest,
  type AppContext,
  type AppMethod,
  type BridgeMessage,
} from '@jubbio/apps/protocol'

export type AppRPC = (
  method: AppMethod,
  params: Record<string, unknown>,
  signal: AbortSignal
) => Promise<unknown>
const caps: Partial<Record<AppMethod, string>> = {
  'rooms.list': 'rooms',
  'rooms.create': 'rooms',
  'rooms.join': 'rooms',
  'rooms.leave': 'rooms',
  'rooms.close': 'rooms',
  'rooms.delete': 'rooms',
  'rooms.command': 'rooms',
  'documents.get': 'documents',
  'documents.update': 'documents',
  'jobs.list': 'jobs',
  'jobs.create': 'jobs',
  'jobs.delete': 'jobs',
  'notifications.send': 'notifications',
  'voice.join': 'voice',
  'voice.leave': 'voice',
}
export class AppBridgeHost {
  private port: MessagePort | null = null
  private disposed = false
  private abort = new AbortController()
  private active = new Set<string>()
  private count = 0
  private windowAt = Date.now()
  private generation = 0
  private context: AppContext
  private rpc: AppRPC
  constructor(context: AppContext, rpc: AppRPC) {
    this.context = context
    this.rpc = rpc
  }
  attach(port: MessagePort) {
    if (this.disposed) {
      port.close()
      return false
    }
    if (this.port) {
      this.port.onmessage = null
      this.port.onmessageerror = null
      this.port.close()
      this.abort.abort()
      this.abort = new AbortController()
      this.active.clear()
    }
    ++this.generation
    this.port = port
    port.onmessage = (event) => {
      void this.receive(event.data)
    }
    port.onmessageerror = () => this.dispose()
    port.start()
    return true
  }
  private send(message: BridgeMessage) {
    if (!this.disposed) this.port?.postMessage(message)
  }
  async receive(input: unknown) {
    if (this.disposed || !isBridgeRequest(input) || this.active.has(input.id)) return
    const { id, method, params } = input
    const generation = this.generation
    const respond = (message: BridgeMessage) => {
      if (generation === this.generation) this.send(message)
    }
    if (Date.now() - this.windowAt > 1000) {
      this.windowAt = Date.now()
      this.count = 0
    }
    if (++this.count > 100 || this.active.size >= 32) {
      respond({
        v: 1,
        type: 'response',
        id,
        error: { code: 'RATE_LIMITED', message: 'App request limit exceeded' },
      })
      return
    }
    this.active.add(id)
    try {
      const required = caps[method]
      if (
        required &&
        !this.context.capabilities.includes(required as (typeof this.context.capabilities)[number])
      )
        throw Object.assign(new Error('Capability is not granted'), { code: 'PERMISSION_DENIED' })
      const result =
        method === 'context.get' ? this.context : await this.rpc(method, params, this.abort.signal)
      respond({ v: 1, type: 'response', id, ...(result === undefined ? {} : { result }) })
    } catch (error) {
      const code = (error as { code?: string })?.code
      const allowed = [
        'BAD_REQUEST',
        'UNAUTHENTICATED',
        'PERMISSION_DENIED',
        'NOT_FOUND',
        'VERSION_CONFLICT',
        'RATE_LIMITED',
        'ROOM_EXPIRED',
        'ROOM_FULL',
        'ROOM_BUSY',
        'STORAGE_LIMIT_EXCEEDED',
        'TIMEOUT',
        'DISPOSED',
      ]
      respond({
        v: 1,
        type: 'response',
        id,
        error: {
          code: (allowed.includes(code || '')
            ? code
            : 'SERVICE_UNAVAILABLE') as 'SERVICE_UNAVAILABLE',
          message: code && allowed.includes(code) ? code : 'Application request failed',
        },
      })
    } finally {
      if (generation === this.generation) this.active.delete(id)
    }
  }
  event(name: Extract<BridgeMessage, { type: 'event' }>['name'], data: unknown) {
    this.send({ v: 1, type: 'event', name, data })
  }
  updateContext(context: AppContext) {
    this.context = context
    this.event('context.changed', context)
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.abort.abort()
    if (this.port) {
      this.port.onmessage = null
      this.port.onmessageerror = null
      this.port.close()
    }
    this.port = null
    this.active.clear()
  }
}

export function validAppHello(event: MessageEvent, frame: Window | null, origin: string): boolean {
  return (
    !!frame &&
    event.source === frame &&
    event.origin === origin &&
    event.data?.v === 1 &&
    event.data?.type === 'jubbio.app.hello' &&
    typeof event.data.nonce === 'string' &&
    /^[a-f0-9-]{36}$/.test(event.data.nonce) &&
    !event.ports.length
  )
}
