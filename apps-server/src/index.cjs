'use strict'
const crypto = require('node:crypto')
const net = require('node:net')
const { performance } = require('node:perf_hooks')
const { WebSocketServer } = require('ws')
const { encode } = require('@msgpack/msgpack')
const { reconcilePlayerPresence } = require('./player-presence.cjs')
const error = (code) => Object.assign(new Error(code), { code })
class PlatformClient {
  constructor({ url, key, development = false, fetch: fetcher = fetch }) {
    this.url = new URL(url)
    if (this.url.username || this.url.password || (!development && this.url.protocol !== 'https:'))
      throw new Error('A trusted HTTPS platform URL is required')
    if (!/^japp_[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(key))
      throw new Error('Backend key is required')
    this.key = key
    this.fetch = fetcher
  }
  async request(path, body, method = 'POST') {
    const response = await this.fetch(new URL(`/api/v1/apps/backend/${path}`, this.url), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    })
    const length = Number(response.headers.get('content-length'))
    if (length > 3 * 1024 * 1024) throw error('BAD_REQUEST')
    const text = await response.text()
    if (text.length > 3 * 1024 * 1024) throw error('BAD_REQUEST')
    const result = JSON.parse(text)
    if (!response.ok || result.success === false) throw error(result.code || 'SERVICE_UNAVAILABLE')
    return result.data
  }
  introspect(ticket) {
    return this.request('grants/introspect', { ticket }).then((result) => result.claims)
  }
  room(id) {
    return this.request(`rooms/${id}`, null, 'GET')
  }
  lease(id, holder) {
    return this.request(`rooms/${id}/lease`, { holder })
  }
  release(id, lease) {
    return this.request(`rooms/${id}/lease`, lease, 'DELETE')
  }
  commit(id, input) {
    return this.request(`rooms/${id}/state`, input)
  }
  receipt(id, input) {
    return this.request(`rooms/${id}/commands/lookup`, input)
  }
}

const DEFAULT_TRUSTED = [
  ['127.0.0.0', 8, 'ipv4'], ['10.0.0.0', 8, 'ipv4'], ['172.16.0.0', 12, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'], ['169.254.0.0', 16, 'ipv4'],
  ['::1', 128, 'ipv6'], ['fc00::', 7, 'ipv6'], ['fe80::', 10, 'ipv6'],
]
const normalizeIp = (value) => {
  const text = String(value || '').trim().toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  return mapped ? mapped[1] : text
}
// trustProxy: undefined (loopback/private/link-local), true, false, an array of
// IPs/CIDRs, or a function (address, index) => boolean.
function createTrust(option) {
  if (typeof option === 'function') return (address, index) => !!option(address, index)
  if (option === true) return () => true
  if (option === false) return () => false
  const list = new net.BlockList()
  if (option === undefined) for (const [base, bits, family] of DEFAULT_TRUSTED) list.addSubnet(base, bits, family)
  else
    for (const entry of [].concat(option)) {
      const [base, bits] = normalizeIp(entry).split('/')
      const family = net.isIPv6(base) ? 'ipv6' : 'ipv4'
      if (!net.isIP(base)) throw new Error('Invalid trustProxy entry')
      if (bits === undefined) list.addAddress(base, family)
      else list.addSubnet(base, Number(bits), family)
    }
  return (address) => {
    const ip = normalizeIp(address)
    return net.isIP(ip) ? list.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4') : false
  }
}
// Right-most untrusted X-Forwarded-For entry, honoured only through trusted peers.
// Returns null when a trusted peer supplied no usable forwarded address.
function clientIp(request, isTrusted) {
  const peer = normalizeIp(request.socket?.remoteAddress) || 'unknown'
  if (!isTrusted(peer, 0)) return peer
  const header = request.headers?.['x-forwarded-for']
  const chain = (Array.isArray(header) ? header.join(',') : header || '')
    .split(',').map((part) => normalizeIp(part)).filter(Boolean)
  for (let i = chain.length - 1; i >= 0; i--) {
    if (!net.isIP(chain[i])) return null
    if (i === 0 || !isTrusted(chain[i], chain.length - i)) return chain[i]
  }
  return null
}
let warnedNoForwarded = false

function createAppServer({
  platform,
  definition,
  definitions,
  applicationVersion = '1.0.0',
  tickRate = 20,
  maxRooms = 128,
  maxConnections = 1024,
  commandTimeoutMs = 5000,
  reconnectGraceMs = 30000,
  joinTimeoutMs = 5000,
  maxConnectionsPerIp = 32,
  maxUnauthenticatedPerIp = 8,
  maxSocketsPerUser = 8,
  maxRoomsPerUser = 4,
  maxRoomsPerGuild = 32,
  finishedRoomTtlMs = 60000,
  trustProxy,
}) {
  if (
    !platform ||
    (!definition && !definitions) ||
    !Number.isInteger(tickRate) ||
    tickRate < 1 ||
    tickRate > 60 || !Number.isSafeInteger(reconnectGraceMs) || reconnectGraceMs < 1
  )
    throw new Error('App server definition and tick rate are required')
  const holder = crypto.randomUUID(),
    rooms = new Map(),
    loading = new Map(),
    ipTotal = new Map(),
    ipUnauth = new Map(),
    userSockets = new Map(),
    guildRooms = new Map()
  const isTrusted = createTrust(trustProxy)
  const bump = (map, key, delta) => {
    const next = (map.get(key) || 0) + delta
    if (next > 0) map.set(key, next)
    else map.delete(key)
  }
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  let stopping = false
  const deadline = (operation) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(error('TIMEOUT')), commandTimeoutMs)
      Promise.resolve(operation).then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (failure) => {
          clearTimeout(timer)
          reject(failure)
        }
      )
    })
  const send = (socket, message) => {
    if (socket.readyState !== 1) return
    if (socket.bufferedAmount > 256 * 1024) {
      socket.close(1013, 'App transport overloaded')
      return
    }
    if (['snapshot', 'delta'].includes(message.type) && socket.bufferedAmount > 64 * 1024)
      return false
    const encoded =
      socket.encoding === 'msgpack' && ['snapshot', 'delta'].includes(message.type)
        ? encode(message)
        : JSON.stringify(message)
    if (
      (typeof encoded === 'string' ? Buffer.byteLength(encoded) : encoded.byteLength) >
      64 * 1024
    ) {
      socket.close(1009, 'App projection exceeds 64 KB')
      return false
    }
    socket.send(encoded)
    return true
  }
  async function load(id) {
    if (rooms.has(id)) return rooms.get(id)
    if (loading.has(id)) return loading.get(id)
    if (rooms.size + loading.size >= maxRooms) throw error('RATE_LIMITED')
    const promise = (async () => {
      const lease = await platform.lease(id, holder)
      let guildKey
      try {
        const meta = await platform.room(id)
        if (meta.guild_id != null) {
          // Check and reserve synchronously so concurrent loads cannot overshoot the cap.
          const key = String(meta.guild_id)
          if ((guildRooms.get(key) || 0) >= maxRoomsPerGuild) throw error('RATE_LIMITED')
          bump(guildRooms, key, 1)
          guildKey = key
        }
        let state = meta.state,
          version = Number(meta.revision)
        const engine =
          definitions?.[meta.application_version] ||
          (meta.application_version === applicationVersion ? definition : null)
        if (!engine?.initialize || !engine?.reduce || !engine?.project)
          throw error('VERSION_CONFLICT')
        if (!state.runtime?.initialized) {
          state = { ...(await deadline(engine.initialize(meta))), runtime: { initialized: true } }
          const result = await platform.commit(id, {
            userId: String(meta.created_by),
            requestId: `initialize:${id}`,
            expectedVersion: version,
            state,
            lease,
          })
          version = result.version
        }
        const room = {
          id,
          guildKey,
          meta,
          state,
          version,
          lease,
          definition: engine,
          sockets: new Set(),
          chain: Promise.resolve(),
          busy: false,
          lastTick: Date.now(),
          lastCheckpoint: Date.now(),
          lastUsed: Date.now(),
          lastCommand: Date.now(),
          finishedAt: 0,
          lastLease: Date.now(),
          sequence: 0,
          lastPresence: 0,
        }
        if (stopping) {
          await platform.release(id, lease)
          throw error('DISPOSED')
        }
        rooms.set(id, room)
        return room
      } catch (failure) {
        if (guildKey !== undefined && !rooms.has(id)) bump(guildRooms, guildKey, -1)
        await platform.release(id, lease).catch(() => {})
        throw failure
      }
    })().finally(() => loading.delete(id))
    loading.set(id, promise)
    return promise
  }
  const project = (socket, room, forceFull = false) => {
    if (!socket.claims || socket.claims.exp * 1000 <= Date.now()) {
      socket.close(4003, 'App grant expired')
      return
    }
    const value = room.definition.project(room.state, socket.claims, room.meta)
    if (!value || !Object.hasOwn(value, 'publicState')) throw error('BAD_REQUEST')
    // Spectators cannot receive any private projection, regardless of game code.
    const next = {
      roomId: room.id,
      version: room.version,
      sequence: room.sequence,
      epoch: `${holder}:${room.lease.fence}`,
      serverTime: Date.now(),
      publicState: value.publicState,
      privateState: socket.claims.role === 'player' ? (value.privateState ?? null) : null,
      participants: room.meta.participants || [],
    }
    const previous = socket.snapshot
    if (
      !forceFull &&
      previous &&
      Date.now() - (socket.lastFullAt || 0) < 1000 &&
      next.publicState &&
      previous.publicState &&
      typeof next.publicState === 'object' &&
      !Array.isArray(next.publicState) &&
      typeof previous.publicState === 'object' &&
      !Array.isArray(previous.publicState)
    ) {
      const publicChanges = {},
        removedPublicKeys = []
      for (const [key, current] of Object.entries(next.publicState))
        if (JSON.stringify(current) !== JSON.stringify(previous.publicState[key]))
          Object.defineProperty(publicChanges, key, { value: current, enumerable: true })
      for (const key of Object.keys(previous.publicState))
        if (!Object.hasOwn(next.publicState, key)) removedPublicKeys.push(key)
      const changedPrivate =
        JSON.stringify(next.privateState) !== JSON.stringify(previous.privateState)
      if (
        send(socket, {
          v: 1,
          type: 'delta',
          data: {
            roomId: room.id,
            version: room.version,
            sequence: room.sequence,
            epoch: next.epoch,
            baseSequence: previous.sequence,
            serverTime: next.serverTime,
            publicChanges,
            removedPublicKeys,
            ...(changedPrivate ? { privateState: next.privateState } : {}),
            ...(JSON.stringify(next.participants) !== JSON.stringify(previous.participants)
              ? { participants: next.participants }
              : {}),
          },
        })
      )
        socket.snapshot = structuredClone(next)
    } else if (send(socket, { v: 1, type: 'snapshot', data: next })) {
      socket.snapshot = structuredClone(next)
      socket.lastFullAt = Date.now()
    }
  }
  const broadcast = (room) => {
    for (const socket of room.sockets)
      try {
        project(socket, room)
      } catch {
        socket.close(1011, 'Application projection failed')
      }
  }
  const closeRoom = async (room, reason, code = 1012) => {
    if (!rooms.has(room.id)) return
    rooms.delete(room.id)
    if (room.guildKey !== undefined) bump(guildRooms, room.guildKey, -1)
    for (const socket of room.sockets) socket.close(code, reason)
    await platform.release(room.id, room.lease).catch(() => {})
  }
  async function processCommand(socket, data) {
    const room = socket.room
    if (socket.claims.role !== 'player') throw error('PERMISSION_DENIED')
    if (
      typeof data.requestId !== 'string' ||
      !data.requestId ||
      data.requestId.length > 128 ||
      typeof data.command !== 'string'
    )
      throw error('BAD_REQUEST')
    const action = { name: data.command, data: data.data }
    room.lastUsed = room.lastCommand = Date.now()
    room.busy = true
    try {
      const ephemeral = room.definition.ephemeral?.(action) === true
      const commandHash = crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            command: action.name,
            data: action.data ?? null,
            expectedVersion: data.expectedVersion ?? null,
          })
        )
        .digest('hex')
      if (!ephemeral) {
        const previous = await platform.receipt(room.id, {
          userId: socket.claims.userId,
          requestId: data.requestId,
          commandHash,
        })
        if (previous) {
          const canonical = await platform.room(room.id)
          room.state = canonical.state
          room.version = Number(canonical.revision)
          send(socket, { v: 1, type: 'command_result', data: previous })
          project(socket, room)
          return
        }
      }
      const next = await deadline(
        room.definition.reduce(structuredClone(room.state), action, socket.claims, room.meta)
      )
      if (!next || typeof next !== 'object') throw error('BAD_REQUEST')
      if (ephemeral) {
        room.state = next
        send(socket, {
          v: 1,
          type: 'command_result',
          data: {
            requestId: data.requestId,
            accepted: true,
            version: room.version,
            durable: false,
          },
        })
        return
      }
      if (data.expectedVersion !== undefined && data.expectedVersion !== room.version)
        throw error('VERSION_CONFLICT')
      const result = await platform.commit(room.id, {
        userId: socket.claims.userId,
        requestId: data.requestId,
        commandHash,
        expectedVersion: room.version,
        state: next,
        lease: room.lease,
      })
      // Load canonical committed state; a replayed receipt must never apply reduce twice.
      const canonical = await platform.room(room.id)
      room.state = canonical.state
      room.version = Number(canonical.revision)
      room.meta = canonical
      room.sequence++
      send(socket, { v: 1, type: 'command_result', data: result })
      broadcast(room)
    } catch (failure) {
      if (failure.code === 'LEASE_EXPIRED') await closeRoom(room, 'Room authority moved')
      if (failure.code === 'VERSION_CONFLICT') {
        const saved = await platform.room(room.id)
        room.state = saved.state
        room.version = Number(saved.revision)
      }
      throw failure
    } finally {
      room.busy = false
    }
  }
  wss.on('connection', (socket) => {
    let queued = 0,
      chain = Promise.resolve(),
      lastPong = Date.now()
    socket.lastAuth = 0
    const timeout = setTimeout(() => socket.close(4003, 'Join required'), joinTimeoutMs)
    socket.on('pong', () => {
      lastPong = Date.now()
    })
    const reauthorize = async () => {
      const claims = await platform.introspect(socket.ticket)
      if (
        claims.purpose !== 'room' ||
        claims.roomId !== socket.claims.roomId ||
        claims.userId !== socket.claims.userId ||
        claims.applicationId !== socket.claims.applicationId ||
        claims.role !== socket.claims.role
      )
        throw error('PERMISSION_DENIED')
      socket.claims = claims
      socket.lastAuth = Date.now()
    }
    socket.on('message', (bytes) => {
      if (++queued > 32) {
        socket.close(1013, 'Command backlog exceeded')
        return
      }
      let requestId
      chain = chain
        .then(async () => {
          const data = JSON.parse(bytes.toString())
          requestId = data.requestId
          if (data.v !== 1) throw error('BAD_REQUEST')
          if (!socket.room) {
            if (data.type !== 'join') throw error('UNAUTHENTICATED')
            const claims = await platform.introspect(data.ticket)
            if (claims.purpose !== 'room') throw error('PERMISSION_DENIED')
            const userKey = String(claims.userId),
              peers = userSockets.get(userKey) || new Set()
            const liveRooms = new Set()
            for (const peer of peers) if (peer !== socket) liveRooms.add(peer.reservedRoom)
            if (
              peers.size - (peers.has(socket) ? 1 : 0) >= maxSocketsPerUser ||
              (!liveRooms.has(claims.roomId) && liveRooms.size >= maxRoomsPerUser)
            )
              throw error('RATE_LIMITED')
            peers.add(socket)
            userSockets.set(userKey, peers)
            socket.userKey = userKey
            socket.reservedRoom = claims.roomId
            const room = await load(claims.roomId)
            if (
              String(room.meta.application_id) !== claims.applicationId ||
              room.meta.application_version !== claims.version
            )
              throw error('PERMISSION_DENIED')
            room.meta = await platform.room(room.id)
            if (claims.role === 'player' && room.definition.autoReady) {
              const pending = room.chain.then(async () => {
                if (room.state.public?.status !== 'waiting') return
                const next = await deadline(room.definition.reduce(
                  structuredClone(room.state), { name: 'ready', data: {} }, claims, room.meta
                ))
                if (JSON.stringify(next) === JSON.stringify(room.state)) return
                const result = await platform.commit(room.id, {
                  userId: claims.userId, requestId: `join:${crypto.randomUUID()}`,
                  checkpoint: true, expectedVersion: room.version, state: next, lease: room.lease,
                })
                room.state = next
                room.version = result.version
              })
              room.chain = pending.catch(() => {})
              await pending
            }
            socket.room = room
            socket.claims = claims
            socket.ticket = data.ticket
            socket.lastAuth = Date.now()
            socket.encoding = data.encoding === 'msgpack' ? 'msgpack' : 'json'
            room.sockets.add(socket)
            room.lastUsed = Date.now()
            socket.authenticated?.()
            clearTimeout(timeout)
            room.sequence++
            broadcast(room)
            return
          }
          if (data.type === 'renew') {
            const old = socket.ticket
            socket.ticket = data.ticket
            try {
              await reauthorize()
              const fresh = await platform.room(socket.room.id)
              if (
                JSON.stringify(fresh.participants) !== JSON.stringify(socket.room.meta.participants)
              ) {
                socket.room.meta = fresh
                socket.room.sequence++
                broadcast(socket.room)
              }
            } catch (failure) {
              socket.ticket = old
              throw failure
            }
            return
          }
          if (Date.now() - socket.lastAuth > 2000) await reauthorize()
          if (data.type === 'heartbeat') {
            send(socket, {
              v: 1,
              type: 'heartbeat_ack',
              data: { clientSentAt: data.clientSentAt, serverTime: Date.now() },
            })
            return
          }
          if (data.type === 'resync') {
            project(socket, socket.room, true)
            return
          }
          if (data.type !== 'command') throw error('BAD_REQUEST')
          const room = socket.room
          const pending = room.chain.then(() => processCommand(socket, data))
          room.chain = pending.catch(() => {})
          await pending
        })
        .catch((failure) => {
          send(socket, { v: 1, type: 'error', requestId, code: failure.code || 'BAD_REQUEST' })
          if (!socket.room || ['PERMISSION_DENIED', 'UNAUTHENTICATED'].includes(failure.code))
            socket.close(4003, 'App authorization failed')
        })
        .finally(() => {
          queued--
        })
    })
    const heartbeat = setInterval(() => {
      if (Date.now() - lastPong > 45000) {
        socket.terminate()
        return
      }
      socket.ping()
      if (socket.room) reauthorize().catch(() => socket.close(4003, 'App authorization failed'))
    }, 5000)
    socket.on('close', () => {
      clearTimeout(timeout)
      clearInterval(heartbeat)
      socket.room?.sockets.delete(socket)
      if (socket.userKey !== undefined) {
        const peers = userSockets.get(socket.userKey)
        peers?.delete(socket)
        if (peers && !peers.size) userSockets.delete(socket.userKey)
      }
      socket.ticket = null
      socket.claims = null
      socket.room = null
    })
  })
  let ticking = false
  const tickPeriod = 1000 / tickRate
  let nextTick = performance.now() + tickPeriod
  const timer = setInterval(
    async () => {
      if (ticking || stopping) return
      const frameTime = performance.now()
      if (frameTime < nextTick) return
      nextTick += tickPeriod
      if (frameTime - nextTick > tickPeriod * 4) nextTick = frameTime + tickPeriod
      ticking = true
      try {
        for (const room of rooms.values()) {
          const now = Date.now()
          const trackingPlayers = !!room.definition.playerIds && room.state.public?.status !== 'finished' && room.definition.playerIds(room.state).length > 0
          if (!trackingPlayers && !room.sockets.size && now - room.lastUsed > 30000 && !room.busy) {
            await closeRoom(room, 'Inactive room')
            continue
          }
          if (room.state.public?.status !== 'finished') room.finishedAt = 0
          else if (!room.finishedAt) room.finishedAt = now
          // Only commands (or the finish itself) keep a finished room alive, not joins.
          if (
            room.finishedAt &&
            now - Math.max(room.lastCommand, room.finishedAt) > finishedRoomTtlMs &&
            !room.busy
          ) {
            // ROOM_EXPIRED without a requestId is terminal for the SDK transport, so
            // clients do not reconnect-loop into a room that would be evicted again.
            for (const socket of room.sockets)
              send(socket, { v: 1, type: 'error', code: 'ROOM_EXPIRED' })
            await closeRoom(room, 'Room finished', 1000)
            continue
          }
          if (now - room.lastLease > 5000 && !room.renewing) {
            room.renewing = true
            room.lastLease = now
            void platform
              .lease(room.id, holder)
              .then((lease) => {
                room.lease = lease
              })
              .catch(() => closeRoom(room, 'Room authority unavailable'))
              .finally(() => {
                room.renewing = false
              })
          }
          if (new Date(room.lease.expiresAt).getTime() <= now) {
            await closeRoom(room, 'Room authority expired')
            continue
          }
          if (room.definition.playerIds && !room.busy && now - room.lastPresence >= 1000) {
            room.lastPresence = now
            room.busy = true
            const pending = room.chain.then(async () => {
              try {
                // Read membership before deciding whether a disconnect was an
                // explicit leave. An unavailable platform never causes a loss.
                const meta = await platform.room(room.id)
                const membershipChanged = JSON.stringify(meta.participants) !== JSON.stringify(room.meta.participants)
                if (Number(meta.revision) > room.version) {
                  room.state = meta.state
                  room.version = Number(meta.revision)
                  room.sequence++
                  room.meta = meta
                  broadcast(room)
                }
                const connected = new Set([...room.sockets].filter(s => s.readyState === 1 && s.claims?.role === 'player').map(s => String(s.claims.userId)))
                const next = reconcilePlayerPresence(room.state, room.definition, {
                  members: meta.participants, connected, now: Date.now(), graceMs: reconnectGraceMs,
                })
                room.meta = meta
                if (!next) {
                  if (membershipChanged) { room.sequence++; broadcast(room) }
                  return
                }
                const result = await platform.commit(room.id, {
                  userId: String(meta.created_by), requestId: `presence:${holder}:${crypto.randomUUID()}`,
                  checkpoint: true, expectedVersion: room.version, state: next, lease: room.lease,
                })
                room.state = next
                room.version = result.version
                room.sequence++
                broadcast(room)
              } finally { room.busy = false }
            })
            room.chain = pending.catch(async failure => {
              if (['NOT_FOUND', 'LEASE_EXPIRED', 'VERSION_CONFLICT'].includes(failure.code)) await closeRoom(room, 'Room authority changed')
            })
            continue
          }
          if (!room.definition.tick || room.busy) continue
          const dt = Math.min((now - room.lastTick) / 1000, 0.1)
          room.lastTick = now
          try {
            const next = room.definition.tick(room.state, dt, room.meta)
            if (next === undefined) continue
            room.state = next
            room.sequence++
            broadcast(room)
            if (now - room.lastCheckpoint > 1000) {
              room.busy = true
              const pending = room.chain.then(async () => {
                try {
                  const saved = await platform.commit(room.id, {
                    userId: String(room.meta.created_by),
                    requestId: `checkpoint:${holder}:${room.sequence}`,
                    checkpoint: true,
                    expectedVersion: room.version,
                    state: room.state,
                    lease: room.lease,
                  })
                  room.version = saved.version
                  room.lastCheckpoint = Date.now()
                  room.sequence++
                  broadcast(room)
                } finally {
                  room.busy = false
                }
              })
              room.chain = pending.catch(() => closeRoom(room, 'Application checkpoint failed'))
            }
          } catch {
            await closeRoom(room, 'Application simulation failed')
          }
        }
      } finally {
        ticking = false
      }
    },
    Math.min(10, tickPeriod)
  )
  const attachments = new Map()
  return {
    attach(server, path = '/rooms') {
      if (stopping) throw new Error('App server is closed')
      if (attachments.has(server)) throw new Error('App server is already attached')
      const onUpgrade = (request, socket, head) => {
        if (request.url !== path || stopping || wss.clients.size >= maxConnections) {
          socket.destroy()
          return
        }
        const ip = clientIp(request, isTrusted)
        if (ip === null && !warnedNoForwarded) {
          warnedNoForwarded = true
          console.warn('@jubbio/apps-server: trusted proxy sent no usable X-Forwarded-For; per-IP connection limits are disabled for such requests')
        }
        if (
          ip !== null &&
          ((ipTotal.get(ip) || 0) >= maxConnectionsPerIp ||
            (ipUnauth.get(ip) || 0) >= maxUnauthenticatedPerIp)
        ) {
          try {
            socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          } catch {}
          socket.destroy()
          return
        }
        // Counted on the raw socket so handshake failures are released too.
        let unauthenticated = true,
          released = false
        if (ip !== null) {
          bump(ipTotal, ip, 1)
          bump(ipUnauth, ip, 1)
        }
        const markAuthenticated = () => {
          if (!unauthenticated) return
          unauthenticated = false
          if (ip !== null) bump(ipUnauth, ip, -1)
        }
        socket.once('close', () => {
          if (released) return
          released = true
          markAuthenticated()
          if (ip !== null) bump(ipTotal, ip, -1)
        })
        wss.handleUpgrade(request, socket, head, (ws) => {
          ws.authenticated = markAuthenticated
          wss.emit('connection', ws)
        })
      }
      attachments.set(server, onUpgrade)
      server.on('upgrade', onUpgrade)
    },
    async close() {
      stopping = true
      for (const [server, onUpgrade] of attachments) server.off('upgrade', onUpgrade)
      attachments.clear()
      clearInterval(timer)
      await Promise.allSettled([...loading.values()])
      await Promise.allSettled(
        [...rooms.values()].map((room) =>
          room.chain.then(() => closeRoom(room, 'App server stopping'))
        )
      )
      for (const socket of wss.clients) socket.terminate()
      await new Promise((resolve) => wss.close(resolve))
    },
    get roomCount() {
      return rooms.size
    },
  }
}
module.exports = { PlatformClient, createAppServer }
