export function playerPresenceMessage(state, participants = []) {
  const names = ids => ids.map(id => {
    const player = participants.find(p => String(p.id) === String(id))
    return player?.displayName || player?.username || 'Oyuncu'
  }).join(', ')
  if (state.termination) {
    const who = names(state.termination.userIds)
    return state.termination.reason === 'disconnect_timeout'
      ? `${who} bağlantıya geri dönemediği için maç sona erdi.`
      : `${who} masadan ayrıldığı için maç sona erdi.`
  }
  const disconnected = Object.keys(state.playerConnections || {})
  if (disconnected.length)
    return `${names(disconnected)} bağlantısı kesildi. Yeniden bağlanması için 30 saniyelik dönüş süresi tanınıyor.`
  if (state.status === 'waiting' && state.lastDeparture)
    return `${names(state.lastDeparture.userIds)} masadan ayrıldı. Yeni oyuncu bekleniyor.`
  return ''
}
