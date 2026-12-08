'use strict'

// A single authenticated player socket is enough: closing a second tab must
// never forfeit the user's match. Deadlines live in canonical persisted state.
function reconcilePlayerPresence(state, definition, { members, connected, now, graceMs }) {
  if (!definition.playerIds || !definition.playersLeft || state.public?.status === 'finished') return
  if (!Array.isArray(members)) return // No authoritative membership evidence.
  const next = structuredClone(state)
  const players = definition.playerIds(next).map(String)
  const membership = new Set(members.filter(p => p.role === 'player').map(p => String(p.id)))
  const previous = next.public.playerConnections || {}
  const connections = {}, left = [], timedOut = []
  for (const id of players) {
    if (!membership.has(id)) { left.push(id); continue }
    if (connected.has(id)) continue
    const reconnectUntil = previous[id]?.reconnectUntil ?? now + graceMs
    if (now >= reconnectUntil) timedOut.push(id)
    else connections[id] = { reconnectUntil }
  }
  next.public.playerConnections = connections
  if (left.length || timedOut.length) {
    definition.playersLeft(next, {
      userIds: [...left, ...timedOut],
      reason: left.length ? 'player_left' : 'disconnect_timeout',
      at: now,
    })
  }
  if (JSON.stringify(next) !== JSON.stringify(state)) return next
}
module.exports = { reconcilePlayerPresence }
