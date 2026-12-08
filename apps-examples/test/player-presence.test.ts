import { expect, it } from 'vitest'
import { playerPresenceMessage } from '../src/player-presence.js'

it('explains disconnects, intentional leaves and expired reconnection windows', () => {
  const participants = [{ id: '5', displayName: 'Mert' }]
  expect(playerPresenceMessage({ playerConnections: { 5: { reconnectUntil: 31000 } } }, participants)).toContain('Mert bağlantısı kesildi')
  expect(playerPresenceMessage({ termination: { userIds: ['5'], reason: 'player_left' } }, participants)).toContain('masadan ayrıldığı için maç sona erdi')
  expect(playerPresenceMessage({ termination: { userIds: ['5'], reason: 'disconnect_timeout' } }, participants)).toContain('bağlantıya geri dönemediği için maç sona erdi')
  expect(playerPresenceMessage({ playerConnections: {} }, participants)).toBe('')
})
