import type { Server } from 'node:http'
export interface Actor {
  userId: string
  applicationId: string
  roomId: string
  role: 'player' | 'spectator'
  exp: number
  user: { id: string; displayName: string; username?: string; avatarUrl?: string }
}
export interface Room {
  id: string
  application_id: string
  application_version: string
  created_by: string
  members: { user_id: string; role: string; profile: unknown }[]
  participants?: {
    id: string
    displayName: string
    username?: string
    avatarUrl?: string
    role: 'player' | 'spectator'
  }[]
  state: unknown
  revision: number | string
}
export interface Lease {
  holder: string
  fence: number
  expiresAt: string
}
export class PlatformClient {
  constructor(options: { url: string; key: string; development?: boolean; fetch?: typeof fetch })
  introspect(ticket: string): Promise<Actor>
  room(id: string): Promise<Room>
  lease(id: string, holder: string): Promise<Lease>
  release(id: string, lease: Lease): Promise<void>
  commit(
    id: string,
    input: Record<string, unknown>
  ): Promise<{ requestId: string; accepted: boolean; version: number }>
  receipt(id: string, input: Record<string, unknown>): Promise<unknown>
}
export interface AppDefinition<State> {
  autoReady?: boolean
  initialize(room: Room): State | Promise<State>
  reduce(
    state: State,
    action: { name: string; data: unknown },
    actor: Actor,
    room: Room
  ): State | Promise<State>
  project(state: State, actor: Actor, room: Room): { publicState: unknown; privateState?: unknown }
  ephemeral?(action: { name: string; data: unknown }): boolean
  playerIds?(state: State): string[]
  playersLeft?(state: State, departure: { userIds: string[]; reason: 'player_left' | 'disconnect_timeout'; at: number }): void
  tick?(state: State, deltaSeconds: number, room: Room): State | void
}
export function createAppServer<State>(options: {
  platform: PlatformClient
  definition?: AppDefinition<State>
  definitions?: Record<string, AppDefinition<State>>
  applicationVersion?: string
  tickRate?: number
  maxRooms?: number
  maxConnections?: number
  commandTimeoutMs?: number
  reconnectGraceMs?: number
  /** Milliseconds an accepted socket may stay without a valid join. Default 5000. */
  joinTimeoutMs?: number
  /** Concurrent sockets per client IP. Default 32. */
  maxConnectionsPerIp?: number
  /** Concurrent not-yet-joined sockets per client IP. Default 8. */
  maxUnauthenticatedPerIp?: number
  /** Concurrent sockets per authenticated user. Default 8. */
  maxSocketsPerUser?: number
  /** Distinct rooms one user may hold live sockets in. Default 4. */
  maxRoomsPerUser?: number
  /** Loaded rooms per guild (room.meta.guild_id). Default 32. */
  maxRoomsPerGuild?: number
  /** Finished rooms idle this long are closed even with sockets attached. Default 60000. */
  finishedRoomTtlMs?: number
  /**
   * Which peers may set X-Forwarded-For: a predicate, true/false, or IPs/CIDRs.
   * Default: loopback, private, unique-local and link-local ranges.
   */
  trustProxy?: boolean | string | string[] | ((address: string, index: number) => boolean)
}): {
  attach(server: Server, path?: string): void
  close(): Promise<void>
  readonly roomCount: number
}
