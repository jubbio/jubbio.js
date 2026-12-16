import {
  APP_PROTOCOL_VERSION,
  isBridgeRequest,
  type AppContext,
  type AppErrorCode,
  type AppMethod,
  type BridgeMessage,
  type RoomSnapshot,
  type RoomSummary,
  type CommandResult,
} from './protocol.js'
export * from './protocol.js'
import { AppTransport, type AppTransportCredentials } from './transport.js'

export class JubbioAppError extends Error {
  readonly code: AppErrorCode

  constructor(code: AppErrorCode, message: string) {
    super(message)
    this.code = code
    this.name = 'JubbioAppError'
  }
}
type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
type EventName = Extract<BridgeMessage, { type: 'event' }>['name']

export class JubbioApp {
  private readonly timeoutMs: number
  private port: MessagePort | null = null
  private disposed = false
  private pending = new Map<string, PendingRequest>()
  private listeners = new Map<EventName, Set<(data: unknown) => void>>()
  private reportedListenerErrors = new WeakSet<(data: unknown) => void>()
  private contextValue: AppContext | null = null
  private counter = 0
  private connecting: Promise<AppContext> | null = null
  private cancelHandshake: (() => void) | null = null
  private joined = new Map<
    string,
    { role: 'player' | 'spectator'; refs: number; promise: Promise<RoomSnapshot> }
  >()
  private snapshots = new Map<string, RoomSnapshot>()
  private clockOffsets = new Map<string, number>()
  private roomTransports = new Map<string, AppTransport>()
  private resume = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible')
      this.roomTransports.forEach((transport) => transport.resume())
  }
  constructor(timeoutMs = 10_000) {
    this.timeoutMs = timeoutMs
  }

  get context(): AppContext {
    if (!this.contextValue) throw new JubbioAppError('UNAUTHENTICATED', 'App is not connected')
    return this.contextValue
  }
  connect(options: { port?: MessagePort; hostOrigin?: string } = {}): Promise<AppContext> {
    if (this.disposed)
      return Promise.reject(new JubbioAppError('DISPOSED', 'App has been disposed'))
    if (this.contextValue) return Promise.resolve(this.contextValue)
    if (this.connecting) return this.connecting
    this.connecting = this.establish(options).finally(() => {
      this.connecting = null
    })
    return this.connecting
  }
  private async establish(options: {
    port?: MessagePort
    hostOrigin?: string
  }): Promise<AppContext> {
    if (this.disposed) throw new JubbioAppError('DISPOSED', 'App has been disposed')
    if (this.port) return this.context
    const port = options.port ?? (await this.handshake(options.hostOrigin))
    if (this.disposed) {
      port.close()
      throw new JubbioAppError('DISPOSED', 'App has been disposed')
    }
    this.port = port
    this.port.onmessage = (event) => this.receive(event.data)
    this.port.onmessageerror = () => this.dispose()
    this.port.start()
    try {
      this.contextValue = await this.request<AppContext>('context.get', {})
      if (typeof window !== 'undefined') {
        window.addEventListener('focus', this.resume)
        document.addEventListener('visibilitychange', this.resume)
      }
      return this.contextValue
    } catch (error) {
      this.dispose()
      throw error
    }
  }
  private handshake(hostOrigin?: string): Promise<MessagePort> {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || window.parent === window) {
        reject(
          new JubbioAppError(
            'UNAUTHENTICATED',
            'Open this app inside Jubbio or the development runner'
          )
        )
        return
      }
      const nonce = crypto.randomUUID()
      const finish = () => {
        clearTimeout(timer)
        window.removeEventListener('message', receive)
        this.cancelHandshake = null
      }
      const receive = (event: MessageEvent) => {
        if (event.source !== window.parent || (hostOrigin && event.origin !== hostOrigin)) return
        if (
          event.data?.type !== 'jubbio.app.port' ||
          event.data?.v !== APP_PROTOCOL_VERSION ||
          event.data?.nonce !== nonce ||
          event.ports.length !== 1
        )
          return
        finish()
        resolve(event.ports[0])
      }
      const timer = setTimeout(() => {
        finish()
        reject(new JubbioAppError('TIMEOUT', 'Host handshake timed out'))
      }, this.timeoutMs)
      this.cancelHandshake = () => {
        finish()
        reject(new JubbioAppError('DISPOSED', 'App has been disposed'))
      }
      window.addEventListener('message', receive)
      // This hello contains no credentials. The host binds its port to this exact frame.
      window.parent.postMessage(
        { type: 'jubbio.app.hello', v: APP_PROTOCOL_VERSION, nonce },
        hostOrigin ?? '*'
      )
    })
  }
  request<T>(
    method: AppMethod,
    params: Record<string, unknown>,
    timeoutMs = this.timeoutMs
  ): Promise<T> {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
      return Promise.reject(new JubbioAppError('BAD_REQUEST', 'Invalid request timeout'))
    if (this.disposed || !this.port)
      return Promise.reject(new JubbioAppError('DISPOSED', 'App is not connected'))
    if (this.pending.size >= 128)
      return Promise.reject(new JubbioAppError('RATE_LIMITED', 'Too many pending requests'))
    const id = String(++this.counter)
    const message: BridgeMessage = { v: 1, type: 'request', id, method, params }
    if (!isBridgeRequest(message))
      return Promise.reject(new JubbioAppError('BAD_REQUEST', 'Invalid RPC payload'))
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new JubbioAppError('TIMEOUT', `${method} timed out`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (data: unknown) => void, reject, timer })
      try {
        this.port!.postMessage(message)
      } catch {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new JubbioAppError('BAD_REQUEST', 'Payload is not transferable'))
      }
    })
  }
  private receive(message: BridgeMessage) {
    if (this.disposed || message?.v !== 1) return
    if (message.type === 'response') {
      const request = this.pending.get(message.id)
      if (!request) return
      this.pending.delete(message.id)
      clearTimeout(request.timer)
      if (message.error)
        request.reject(new JubbioAppError(message.error.code, message.error.message))
      else request.resolve(message.result)
    } else if (message.type === 'event') {
      if (message.name === 'context.changed') this.contextValue = message.data as AppContext
      if (message.name === 'room.snapshot') {
        const snapshot = message.data as RoomSnapshot
        this.snapshots.set(snapshot.roomId, snapshot)
      }
      if (message.name === 'clock.updated') {
        const clock = message.data as { roomId?: string; offsetMs: number }
        if (Number.isFinite(clock.offsetMs))
          this.clockOffsets.set(clock.roomId || 'channel', clock.offsetMs)
      }
      this.listeners.get(message.name)?.forEach((listener) => {
        try {
          listener(message.data)
        } catch (error) {
          // Keep other callbacks alive, but make a broken renderer observable.
          if (!this.reportedListenerErrors.has(listener)) {
            this.reportedListenerErrors.add(listener)
            console.error('[JubbioApp] Event listener failed', message.name, error)
          }
        }
      })
    }
  }
  on<T = unknown>(name: EventName, listener: (data: T) => void): () => void {
    const listeners = this.listeners.get(name) ?? new Set()
    listeners.add(listener as (data: unknown) => void)
    this.listeners.set(name, listeners)
    return () => {
      listeners.delete(listener as (data: unknown) => void)
      if (!listeners.size) this.listeners.delete(name)
    }
  }
  readonly rooms = {
    list: () => this.request<RoomSummary[]>('rooms.list', {}),
    watch: (
      listener: (rooms: RoomSummary[]) => void,
      onError: (error: unknown) => void = error => console.error('[JubbioApp] Room list failed', error)
    ) => {
      let active=true, dirty=false, pending:Promise<void>|null=null
      const refresh=():Promise<void> => {
        if(!active)return Promise.resolve()
        dirty=true
        if(pending)return pending
        pending=(async()=>{
          do {
            dirty=false
            const rows=await this.rooms.list()
            if(!active)return
            listener(rows)
          }while(dirty&&active)
        })().finally(()=>{pending=null;if(dirty&&active)return refresh()})
        return pending
      }
      const reload=()=>{void refresh().catch(error=>{if(active)onError(error)})}
      const offRooms=this.on('rooms.changed',reload)
      const offConnection=this.on<{connection:string}>('lifecycle.changed',event=>{if(event.connection==='connected')reload()})
      reload()
      return {refresh,dispose:()=>{active=false;offRooms();offConnection()}}
    },
    create: (name: string, settings?: { initialSeconds: number; incrementSeconds: number }) =>
      this.request<RoomSummary>('rooms.create', { name, ...(settings ? { settings } : {}) }),
    join: <Public = unknown, Private = unknown>(
      roomId: string,
      role: 'player' | 'spectator' = 'player'
    ): Promise<RoomSnapshot<Public, Private>> => {
      const existing = this.joined.get(roomId)
      if (existing) {
        if (existing.role !== role)
          return Promise.reject(
            new JubbioAppError('BAD_REQUEST', 'Leave the current room role first')
          )
        existing.refs++
        return existing.promise.then(async (value) => {
          await this.roomTransports.get(roomId)?.whenReady(this.timeoutMs)
          return this.snapshots.get(roomId) || value
        }) as Promise<RoomSnapshot<Public, Private>>
      }
      const entry = {
        role,
        refs: 1,
        promise: this.request<RoomSnapshot & { transport?: AppTransportCredentials }>(
          'rooms.join',
          { roomId, role }
        ).then(async (initial) => {
          if (initial.transport) {
            let first = true
            const transport = new AppTransport(
              'room',
              async () => {
                if (first) {
                  first = false
                  return initial.transport!
                }
                return (
                  await this.request<{ transport: AppTransportCredentials }>('rooms.join', {
                    roomId,
                    role,
                    renew: true,
                  })
                ).transport
              },
              (type, data) => {
                if (type === 'snapshot')
                  this.receive({ v: 1, type: 'event', name: 'room.snapshot', data })
                if (type === 'status')
                  this.receive({
                    v: 1,
                    type: 'event',
                    name: 'room.status',
                    data: { roomId, status: data },
                  })
                if (type === 'clock')
                  this.receive({
                    v: 1,
                    type: 'event',
                    name: 'clock.updated',
                    data: { ...(data as object), roomId },
                  })
              }
            )
            this.roomTransports.set(roomId, transport)
            transport.start()
            try {
              await transport.whenReady(this.timeoutMs)
            } catch (error) {
              transport.dispose()
              this.roomTransports.delete(roomId)
              void this.request('rooms.leave', { roomId }).catch(() => {})
              throw error
            }
          }
          const latest = this.snapshots.get(roomId)
          return latest && latest.version >= initial.version
            ? latest
            : {
                roomId: initial.roomId,
                version: initial.version,
                serverTime: initial.serverTime,
                publicState: initial.publicState,
                privateState: initial.privateState,
              }
        }),
      }
      this.joined.set(roomId, entry)
      void entry.promise.catch(() => {
        if (this.joined.get(roomId) === entry) this.joined.delete(roomId)
      })
      return entry.promise as Promise<RoomSnapshot<Public, Private>>
    },
    leave: async (roomId: string) => {
      const entry = this.joined.get(roomId)
      if (!entry) return
      entry.refs = Math.max(0, entry.refs - 1)
      if (entry.refs) return
      try {
        await entry.promise
      } catch {
        return
      }
      if (entry.refs || this.joined.get(roomId) !== entry || this.disposed) return
      this.joined.delete(roomId)
      this.snapshots.delete(roomId)
      this.roomTransports.get(roomId)?.dispose()
      this.roomTransports.delete(roomId)
      await this.request<void>('rooms.leave', { roomId })
    },
    close: (roomId: string) => this.request<void>('rooms.close', { roomId }),
    delete: (roomId: string) => this.request<void>('rooms.delete', { roomId }),
    command: (
      roomId: string,
      command: string,
      data: unknown,
      options: { requestId?: string; expectedVersion?: number } = {}
    ) =>
      this.roomTransports.has(roomId)
        ? (this.roomTransports.get(roomId)!.command({
            roomId,
            command,
            data,
            requestId: options.requestId ?? crypto.randomUUID(),
            ...(options.expectedVersion === undefined
              ? {}
              : { expectedVersion: options.expectedVersion }),
          }) as Promise<CommandResult>)
        : this.request<CommandResult>('rooms.command', {
            roomId,
            command,
            data,
            requestId: options.requestId ?? crypto.randomUUID(),
            ...(options.expectedVersion === undefined
              ? {}
              : { expectedVersion: options.expectedVersion }),
          }),
  }
  readonly documents = {
    get: <T = unknown>(key: string, scope: 'channel' | 'user' = 'channel') =>
      this.request<{ value: T; version: number }>('documents.get', { key, scope }),
    update: <T>(
      key: string,
      value: T,
      expectedVersion: number,
      scope: 'channel' | 'user' = 'channel'
    ) =>
      this.request<{ value: T; version: number }>('documents.update', {
        key,
        value,
        expectedVersion,
        scope,
      }),
  }
  readonly jobs = {
    list: () => this.request<unknown[]>('jobs.list', {}),
    create: (input: { title: string; dueAt: string; timezone: string; repeatMinutes?: number }) =>
      this.request<unknown>('jobs.create', input),
    delete: (jobId: string) => this.request<void>('jobs.delete', { jobId }),
  }
  readonly notifications = {
    send: (title: string, body = '', requestId = crypto.randomUUID()) =>
      this.request<{ id: string }>('notifications.send', { title, body, requestId }),
  }
  readonly voice = {
    join: (channelId: string) =>
      this.request<{ channelId: string; connected: true }>('voice.join', { channelId }, 120000),
    leave: () => this.request<void>('voice.leave', {}, 30000),
  }
  readonly clock = {
    now: (roomId?: string) => Date.now() + (this.clockOffsets.get(roomId || 'channel') || 0),
    synchronized: (roomId?: string) => this.clockOffsets.has(roomId || 'channel'),
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.cancelHandshake?.()
    if (this.port) {
      this.port.onmessage = null
      this.port.onmessageerror = null
    }
    this.port?.close()
    this.port = null
    this.pending.forEach((request) => {
      clearTimeout(request.timer)
      request.reject(new JubbioAppError('DISPOSED', 'App has been disposed'))
    })
    this.pending.clear()
    this.listeners.clear()
    this.contextValue = null
    this.joined.clear()
    this.snapshots.clear()
    this.clockOffsets.clear()
    this.roomTransports.forEach((transport) => transport.dispose())
    this.roomTransports.clear()
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', this.resume)
      document.removeEventListener('visibilitychange', this.resume)
    }
  }
}
export const createJubbioApp = (options: { timeoutMs?: number } = {}) =>
  new JubbioApp(options.timeoutMs)
