import { decode } from '@msgpack/msgpack'
import { isRoomParticipants, type RoomParticipant } from './protocol.js'
// instanceof is realm-specific: a valid buffer from another window/VM can fail
// that check. The native getter checks its real ArrayBuffer internal slot.
const bufferSize = (value: unknown): number | null => {
  try {
    return Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!.call(value)
  } catch {
    return null
  }
}
export interface AppTransportCredentials {
  endpoint: string
  ticket: string
}
export class AppTransport {
  private socket: WebSocket | null = null
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private lastMessage = 0
  private attempt = 0
  private pending = new Map<
    string,
    {
      resolve: (data: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private generation = 0
  private snapshot: {
    roomId: string
    version: number
    sequence?: number
    epoch?: string
    publicState: Record<string, unknown>
    privateState: unknown
    serverTime: number
  } | null = null
  private clockSamples: { rtt: number; offset: number }[] = []
  private ready = false
  private readyValue: unknown
  private waiters = new Set<{
    resolve: (value: unknown) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }>()
  private kind: 'room' | 'channel'
  private credentials: () => Promise<AppTransportCredentials>
  private event: (type: string, data: unknown) => void
  constructor(
    kind: 'room' | 'channel',
    credentials: () => Promise<AppTransportCredentials>,
    event: (type: string, data: unknown) => void
  ) {
    this.kind = kind
    this.credentials = credentials
    this.event = event
  }
  start() {
    if (!this.socket && !this.stopped) void this.connect()
  }
  whenReady(timeoutMs = 10000): Promise<unknown> {
    if (this.stopped)
      return Promise.reject(Object.assign(new Error('Transport disposed'), { code: 'DISPOSED' }))
    if (this.ready) return Promise.resolve(this.readyValue)
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.delete(waiter)
          reject(Object.assign(new Error('Room join timed out'), { code: 'TIMEOUT' }))
        }, timeoutMs),
      }
      this.waiters.add(waiter)
    })
  }
  private async connect() {
    const generation = ++this.generation
    this.event('status', 'connecting')
    try {
      const { endpoint, ticket } = await this.credentials()
      if (this.stopped || generation !== this.generation) return
      const url = new URL(endpoint)
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !['wss:', 'ws:'].includes(url.protocol)
      )
        throw new Error('Invalid app transport')
      const ws = new WebSocket(url)
      ws.binaryType = 'arraybuffer'
      this.socket = ws
      let ready = false
      this.timer = setTimeout(() => {
        this.timer = null
        if (this.socket === ws) ws.close(4000, 'App join timed out')
      }, 10000)
      ws.onopen = () => {
        this.lastMessage = Date.now()
        ws.send(
          JSON.stringify({
            v: 1,
            type: this.kind === 'room' ? 'join' : 'subscribe',
            ticket,
            encoding: 'msgpack',
          })
        )
      }
      ws.onmessage = (message) => {
        if (this.socket !== ws) return
        const size = typeof message.data === 'string' ? null : bufferSize(message.data)
        if (typeof message.data !== 'string' && size === null) return
        if (typeof message.data === 'string' ? message.data.length > 65536 : size! > 65536) {
          ws.close(1009)
          return
        }
        let data: { v?: number; type?: string; data?: unknown; requestId?: string; code?: string }
        try {
          data = (
            typeof message.data === 'string'
              ? JSON.parse(message.data)
              : decode(new Uint8Array(message.data), {
                  maxArrayLength: 4096,
                  maxMapLength: 4096,
                  maxStrLength: 65536,
                  maxBinLength: 65536,
                })
          ) as typeof data
        } catch {
          ws.close(4003, 'Invalid app protocol')
          return
        }
        if (
          !data ||
          typeof data !== 'object' ||
          Array.isArray(data) ||
          data.v !== 1 ||
          typeof data.type !== 'string'
        ) {
          this.event('status', 'disconnected')
          this.dispose(Object.assign(new Error('Invalid app protocol'), { code: 'BAD_REQUEST' }))
          return
        }
        if (data.type === 'snapshot') {
          const value = data.data as Record<string, unknown> | null
          if (
            !value ||
            typeof value.roomId !== 'string' ||
            !Number.isSafeInteger(value.version) ||
            !Number.isFinite(value.serverTime) ||
            !Object.hasOwn(value, 'publicState') ||
            !Object.hasOwn(value, 'privateState') ||
            (value.participants !== undefined && !isRoomParticipants(value.participants))
          ) {
            this.event('status', 'disconnected')
            this.dispose(Object.assign(new Error('Invalid app snapshot'), { code: 'BAD_REQUEST' }))
            return
          }
        }
        if (
          data.type === 'error' &&
          !data.requestId &&
          [
            'UNAUTHENTICATED',
            'PERMISSION_DENIED',
            'NOT_FOUND',
            'VERSION_CONFLICT',
            'ROOM_EXPIRED',
            'ROOM_FULL',
          ].includes(data.code || '')
        ) {
          const failure = Object.assign(new Error(data.code), { code: data.code })
          this.event('status', 'disconnected')
          this.dispose(failure)
          return
        }
        this.lastMessage = Date.now()
        if (data.type === 'snapshot' || data.type === 'subscribed') {
          this.ready = true
          this.readyValue = data.data
          for (const waiter of this.waiters) {
            clearTimeout(waiter.timer)
            waiter.resolve(data.data)
          }
          this.waiters.clear()
          if (!ready) {
            ready = true
            if (this.timer) clearTimeout(this.timer)
            this.timer = null
            ws.send(JSON.stringify({ v: 1, type: 'heartbeat', clientSentAt: Date.now() }))
          }
          this.attempt = 0
          this.event('status', 'connected')
          if (!this.heartbeat)
            this.heartbeat = setInterval(() => {
              if (Date.now() - this.lastMessage > 30000) this.restart()
              else if (ws.readyState === WebSocket.OPEN)
                ws.send(JSON.stringify({ v: 1, type: 'heartbeat', clientSentAt: Date.now() }))
            }, 10000)
          if (!this.timer)
            this.timer = setTimeout(() => {
              this.timer = null
              void this.renew(ws)
            }, 30000)
        }
        const result = data.data as { requestId?: string } | undefined
        if (data.type === 'snapshot') this.snapshot = data.data as typeof this.snapshot
        if (data.type === 'delta') {
          const delta = data.data as {
            roomId: string
            version: number
            sequence: number
            epoch: string
            baseSequence: number
            serverTime: number
            publicChanges: Record<string, unknown>
            removedPublicKeys: string[]
            privateState?: unknown
            participants?: RoomParticipant[]
          }
          if (
            !delta ||
            typeof delta.roomId !== 'string' ||
            typeof delta.epoch !== 'string' ||
            !Number.isSafeInteger(delta.version) ||
            delta.version < 0 ||
            !Number.isSafeInteger(delta.sequence) ||
            !Number.isSafeInteger(delta.baseSequence) ||
            delta.baseSequence < 0 ||
            delta.sequence <= delta.baseSequence ||
            !Number.isFinite(delta.serverTime) ||
            !delta.publicChanges ||
            typeof delta.publicChanges !== 'object' ||
            Array.isArray(delta.publicChanges) ||
            !Array.isArray(delta.removedPublicKeys) ||
            delta.removedPublicKeys.some((key) => typeof key !== 'string') ||
            (delta.participants !== undefined && !isRoomParticipants(delta.participants))
          ) {
            this.event('status', 'disconnected')
            this.dispose(Object.assign(new Error('Invalid app delta'), { code: 'BAD_REQUEST' }))
            return
          }
          if (
            !this.snapshot ||
            delta.roomId !== this.snapshot.roomId ||
            delta.epoch !== this.snapshot.epoch ||
            delta.baseSequence !== this.snapshot.sequence
          ) {
            ws.send(JSON.stringify({ v: 1, type: 'resync' }))
            return
          }
          const publicState = { ...this.snapshot.publicState, ...delta.publicChanges }
          for (const key of delta.removedPublicKeys || []) delete publicState[key]
          this.snapshot = {
            ...this.snapshot,
            roomId: delta.roomId,
            version: delta.version,
            sequence: delta.sequence,
            serverTime: delta.serverTime,
            publicState,
            ...(Object.hasOwn(delta, 'privateState') ? { privateState: delta.privateState } : {}),
            ...(delta.participants ? { participants: delta.participants } : {}),
          }
          this.event('snapshot', this.snapshot)
          return
        }
        if (data.type === 'heartbeat_ack') {
          const clock = data.data as { clientSentAt?: number; serverTime?: number } | undefined
          if (clock && Number.isFinite(clock.clientSentAt) && Number.isFinite(clock.serverTime)) {
            const rtt = Date.now() - clock.clientSentAt!
            if (rtt >= 0 && rtt <= 30000) {
              this.clockSamples.push({
                rtt,
                offset: clock.serverTime! - (Date.now() + clock.clientSentAt!) / 2,
              })
              this.clockSamples = this.clockSamples.slice(-10)
              const best = this.clockSamples.reduce((a, b) => (a.rtt <= b.rtt ? a : b))
              this.event('clock', { offsetMs: best.offset, roundTripMs: best.rtt })
            }
          }
        }
        const id = data.requestId || result?.requestId
        const pending = id ? this.pending.get(id) : undefined
        if (pending && id && (data.type === 'error' || data.type === 'command_result')) {
          this.pending.delete(id)
          clearTimeout(pending.timer)
          if (data.type === 'error')
            pending.reject(Object.assign(new Error(data.code), { code: data.code }))
          else if (data.type === 'command_result') pending.resolve(data.data)
        }
        if (data.type && !['heartbeat_ack', 'command_result'].includes(data.type))
          this.event(data.type, data.data)
      }
      ws.onclose = () => {
        if (this.socket !== ws) return
        this.clearSocket()
        this.event('status', 'disconnected')
        if (!this.stopped)
          this.timer = setTimeout(
            () => {
              this.timer = null
              void this.connect()
            },
            Math.min(15000, 500 * 2 ** Math.min(this.attempt++, 5)) + Math.random() * 250
          )
      }
      ws.onerror = () => {
        /* close is the single reconnect path */
      }
    } catch (error) {
      if (this.stopped || generation !== this.generation) return
      this.event('status', 'disconnected')
      if (
        [
          'PERMISSION_DENIED',
          'UNAUTHENTICATED',
          'NOT_FOUND',
          'ROOM_EXPIRED',
          'VERSION_CONFLICT',
        ].includes((error as { code?: string }).code || '')
      ) {
        this.dispose(error as Error)
        return
      }
      this.timer = setTimeout(
        () => {
          this.timer = null
          void this.connect()
        },
        Math.min(15000, 500 * 2 ** Math.min(this.attempt++, 5))
      )
    }
  }
  private async renew(ws: WebSocket) {
    try {
      const credential = await this.credentials()
      if (this.socket !== ws || this.stopped) return
      if (ws.readyState !== WebSocket.OPEN) return
      ws.send(JSON.stringify({ v: 1, type: 'renew', ticket: credential.ticket }))
      this.timer = setTimeout(() => {
        this.timer = null
        void this.renew(ws)
      }, 30000)
    } catch {
      if (this.socket === ws) this.restart()
    }
  }
  resume() {
    if (!this.stopped && this.socket && Date.now() - this.lastMessage > 20000) this.restart()
  }
  restart() {
    const ws = this.socket
    this.clearSocket()
    ws?.close()
    if (!this.stopped) void this.connect()
  }
  command(params: Record<string, unknown>): Promise<unknown> {
    const requestId = params.requestId
    if (typeof requestId !== 'string' || !requestId || requestId.length > 128)
      return Promise.reject(Object.assign(new Error('BAD_REQUEST'), { code: 'BAD_REQUEST' }))
    if (this.pending.has(requestId) || this.pending.size >= 32)
      return Promise.reject(Object.assign(new Error('RATE_LIMITED'), { code: 'RATE_LIMITED' }))
    const message = JSON.stringify({ ...params, v: 1, type: 'command' })
    if (new TextEncoder().encode(message).length > 65536)
      return Promise.reject(Object.assign(new Error('BAD_REQUEST'), { code: 'BAD_REQUEST' }))
    if (
      !this.ready ||
      this.socket?.readyState !== WebSocket.OPEN ||
      this.socket.bufferedAmount > 256 * 1024
    )
      return Promise.reject(
        Object.assign(new Error('SERVICE_UNAVAILABLE'), { code: 'SERVICE_UNAVAILABLE' })
      )
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' }))
      }, 10000)
      this.pending.set(requestId, { resolve, reject, timer })
      this.socket!.send(message)
    })
  }
  private clearSocket(
    reason: Error = Object.assign(new Error('Transport disconnected'), {
      code: 'SERVICE_UNAVAILABLE',
    })
  ) {
    if (this.timer) clearTimeout(this.timer)
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.timer = null
    this.heartbeat = null
    this.socket = null
    this.snapshot = null
    this.clockSamples = []
    this.ready = false
    this.readyValue = undefined
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(reason)
    }
    this.pending.clear()
  }
  dispose(reason: Error = Object.assign(new Error('Transport disposed'), { code: 'DISPOSED' })) {
    if (this.stopped) return
    this.stopped = true
    ++this.generation
    const ws = this.socket
    this.clearSocket(reason)
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(reason)
    }
    this.waiters.clear()
    ws?.close(1000, 'App disposed')
  }
}
