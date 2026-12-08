export const APP_PROTOCOL_VERSION = 1 as const
export const MAX_RPC_BYTES = 64 * 1024
export const APP_CAPABILITIES = ['rooms', 'documents', 'notifications', 'jobs', 'voice'] as const
export type AppCapability = (typeof APP_CAPABILITIES)[number]
export type RoomKind = 'workspace' | 'turn_based' | 'realtime'

export interface AppManifest {
  schemaVersion: 1
  name: string
  version: string
  entryPoint: string
  capabilities: AppCapability[]
  room: { kind: RoomKind; maxParticipants: number; spectators: boolean }
  backend: { mode: 'managed' | 'external'; endpoint?: string }
  networkOrigins: string[]
}
export interface AppContext {
  initialRoom?: { roomId: string; role: 'player' | 'spectator' }
  applicationId: string
  applicationVersion: string
  installationId: string
  guildId: string
  channelId: string
  user: { id: string; displayName: string; username?: string; avatarUrl?: string }
  capabilities: AppCapability[]
  locale: string
  permissions: { canUse: boolean; canManage: boolean }
  theme: 'dark' | 'light'
  themeColors?: Partial<Record<'background' | 'surface' | 'elevated' | 'text' | 'muted' | 'border' | 'accent' | 'accentText', string>>
}
export interface RoomSummary {
  id: string
  name: string
  kind: RoomKind
  applicationVersion: string
  participants: number
  capacity: number
  status: 'waiting' | 'running' | 'finished'
  canClose?: boolean
  myRole?: 'player' | 'spectator' | null
}
export interface RoomParticipant {
  id: string
  displayName: string
  username?: string
  avatarUrl?: string
  role: 'player' | 'spectator'
}
export function participantDisplayName(
  user: { displayName?: string; username?: string } | undefined,
  fallback = 'Oyuncu'
): string {
  return user?.displayName?.trim() || user?.username?.trim() || fallback
}
export function isRoomParticipants(value: unknown): value is RoomParticipant[] {
  return (
    Array.isArray(value) &&
    value.length <= 128 &&
    value.every(
      (p) =>
        p &&
        typeof p.id === 'string' &&
        p.id.length <= 64 &&
        typeof p.displayName === 'string' &&
        p.displayName.length <= 80 &&
        ['player', 'spectator'].includes(p.role) &&
        (p.username === undefined || (typeof p.username === 'string' && p.username.length <= 80)) &&
        (p.avatarUrl === undefined ||
          (typeof p.avatarUrl === 'string' && p.avatarUrl.length <= 2048))
    )
  )
}
export interface RoomSnapshot<Public = unknown, Private = unknown> {
  roomId: string
  version: number
  serverTime: number
  sequence?: number
  epoch?: string
  publicState: Public
  privateState: Private | null
  participants?: RoomParticipant[]
}
export interface CommandResult {
  requestId: string
  accepted: boolean
  version: number
  error?: AppErrorCode
}
export type AppErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHENTICATED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'SERVICE_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'ROOM_EXPIRED'
  | 'ROOM_FULL'
  | 'ROOM_BUSY'
  | 'STORAGE_LIMIT_EXCEEDED'
  | 'TIMEOUT'
  | 'DISPOSED'
export const APP_METHODS = [
  'context.get',
  'rooms.list',
  'rooms.create',
  'rooms.join',
  'rooms.leave',
  'rooms.close',
  'rooms.delete',
  'rooms.command',
  'documents.get',
  'documents.update',
  'jobs.list',
  'jobs.create',
  'jobs.delete',
  'notifications.send',
  'voice.join',
  'voice.leave',
] as const
export type AppMethod = (typeof APP_METHODS)[number]
export type BridgeMessage =
  | { v: 1; type: 'request'; id: string; method: AppMethod; params: Record<string, unknown> }
  | {
      v: 1
      type: 'response'
      id: string
      result?: unknown
      error?: { code: AppErrorCode; message: string }
    }
  | {
      v: 1
      type: 'event'
      name:
        | 'room.snapshot'
        | 'room.status'
        | 'rooms.changed'
        | 'clock.updated'
        | 'document.changed'
        | 'context.changed'
        | 'lifecycle.changed'
      data: unknown
    }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)

function isJSONPayload(
  value: unknown,
  budget: { nodes: number; chars: number },
  depth = 0
): boolean {
  if (++budget.nodes > 8192 || depth > 16) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') {
    budget.chars += value.length
    return budget.chars <= MAX_RPC_BYTES
  }
  if (Array.isArray(value))
    return value.length <= 4096 && value.every((v) => isJSONPayload(v, budget, depth + 1))
  if (!isRecord(value)) return false
  return Object.entries(value).every(([key, v]) => {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) return false
    budget.chars += key.length
    return budget.chars <= MAX_RPC_BYTES && isJSONPayload(v, budget, depth + 1)
  })
}

export function isBridgeRequest(
  value: unknown
): value is Extract<BridgeMessage, { type: 'request' }> {
  if (
    !isRecord(value) ||
    value.v !== 1 ||
    value.type !== 'request' ||
    typeof value.id !== 'string' ||
    !value.id ||
    value.id.length > 128
  )
    return false
  if (!APP_METHODS.includes(value.method as AppMethod) || !isRecord(value.params)) return false
  if (!isJSONPayload(value, { nodes: 0, chars: 0 })) return false
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength <= MAX_RPC_BYTES
  } catch {
    return false
  }
}

export function validateManifest(value: unknown, development = false): AppManifest {
  if (!isRecord(value) || value.schemaVersion !== 1) throw new Error('Unsupported manifest schema')
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80)
    throw new Error('Invalid application name')
  if (
    typeof value.version !== 'string' ||
    value.version.length > 80 ||
    !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(value.version)
  )
    throw new Error('Invalid application version')
  if (
    typeof value.entryPoint !== 'string' ||
    value.entryPoint.length > 240 ||
    !/^[a-zA-Z0-9_./-]+\.html$/.test(value.entryPoint) ||
    value.entryPoint.startsWith('/') ||
    value.entryPoint.split('/').some((segment) => ['', '.', '..'].includes(segment))
  )
    throw new Error('Invalid entry point')
  if (
    !Array.isArray(value.capabilities) ||
    value.capabilities.some((c) => !APP_CAPABILITIES.includes(c as AppCapability)) ||
    new Set(value.capabilities).size !== value.capabilities.length
  )
    throw new Error('Invalid capabilities')
  if (
    !isRecord(value.room) ||
    !['workspace', 'turn_based', 'realtime'].includes(String(value.room.kind)) ||
    !Number.isInteger(value.room.maxParticipants) ||
    Number(value.room.maxParticipants) < 1 ||
    Number(value.room.maxParticipants) > 128 ||
    typeof value.room.spectators !== 'boolean'
  )
    throw new Error('Invalid room configuration')
  if (!isRecord(value.backend) || !['managed', 'external'].includes(String(value.backend.mode)))
    throw new Error('Invalid backend mode')
  if (!Array.isArray(value.networkOrigins) || value.networkOrigins.length > 10)
    throw new Error('Invalid network origins')
  const validateOrigin = (input: unknown) => {
    if (typeof input !== 'string') throw new Error('Invalid network origin')
    const url = new URL(input)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (
      !['https:', 'wss:'].includes(url.protocol) &&
      !(development && loopback && ['http:', 'ws:'].includes(url.protocol))
    )
      throw new Error('Network origin must use TLS')
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      throw new Error('Network entry must be an origin')
    return url.origin
  }
  const origins = value.networkOrigins.map(validateOrigin)
  if (new Set(origins).size !== origins.length) throw new Error('Duplicate network origins')
  if (value.backend.mode === 'external') {
    if (typeof value.backend.endpoint !== 'string')
      throw new Error('External backend requires an endpoint')
    const endpoint = new URL(value.backend.endpoint)
    if (
      value.backend.endpoint.length > 2048 ||
      endpoint.username ||
      endpoint.password ||
      endpoint.hash ||
      endpoint.search
    )
      throw new Error('Backend endpoint cannot contain credentials, queries or fragments')
    if (
      endpoint.protocol !== 'wss:' &&
      !(
        development &&
        endpoint.protocol === 'ws:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
      )
    )
      throw new Error('Room backend endpoint must use WebSocket TLS')
    validateOrigin(`${endpoint.protocol}//${endpoint.host}`)
    if (!origins.includes(`${endpoint.protocol}//${endpoint.host}`))
      throw new Error('Backend origin is not declared')
  }
  // Reconstruct the public contract; arbitrary input fields never become runtime settings.
  return {
    schemaVersion: 1,
    name: value.name.trim(),
    version: value.version,
    entryPoint: value.entryPoint,
    capabilities: [...value.capabilities] as AppCapability[],
    room: {
      kind: value.room.kind as RoomKind,
      maxParticipants: Number(value.room.maxParticipants),
      spectators: value.room.spectators,
    },
    backend: {
      mode: value.backend.mode as 'managed' | 'external',
      ...(value.backend.mode === 'external' ? { endpoint: value.backend.endpoint as string } : {}),
    },
    networkOrigins: origins,
  }
}
