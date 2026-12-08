'use strict'
const fail = () => {
  throw Object.assign(new Error('Illegal survival action'), { code: 'BAD_REQUEST' })
}
module.exports = {
  initialize: () => ({
    public: {
      players: {},
      resources: [
        { id: 'tree-a', kind: 'wood', x: 25, y: 25, remaining: 20 },
        { id: 'berry-a', kind: 'food', x: 65, y: 55, remaining: 20 },
      ],
      time: 0,
    },
    private: {},
    internal: { inputs: {} },
  }),
  ephemeral: (action) => action.name === 'input',
  reduce(state, action, actor) {
    const id = actor.userId
    if (action.name === 'ready') {
      if (!state.public.players[id]) {
        state.public.players[id] = { x: 50, y: 50, hunger: 100, alive: true }
        state.private[id] = { wood: 0, food: 0 }
      }
      return state
    }
    const player = state.public.players[id]
    if (!player || !player.alive) fail()
    if (action.name === 'input') {
      const input = action.data
      if (
        !input ||
        !Number.isFinite(input.x) ||
        !Number.isFinite(input.y) ||
        Math.abs(input.x) > 1 ||
        Math.abs(input.y) > 1 ||
        !Number.isSafeInteger(input.sequence) ||
        input.sequence < 0
      )
        fail()
      const previous = state.internal.inputs[id]
      if (previous && input.sequence <= previous.sequence) return state
      state.internal.inputs[id] = {
        x: input.x,
        y: input.y,
        sequence: input.sequence,
        at: Date.now(),
      }
      return state
    }
    if (action.name === 'collect') {
      const resource = state.public.resources.find(
        (resource) => resource.id === action.data?.resourceId
      )
      if (
        !resource ||
        resource.remaining <= 0 ||
        Math.hypot(player.x - resource.x, player.y - resource.y) > 8
      )
        fail()
      resource.remaining--
      state.private[id][resource.kind]++
      return state
    }
    if (action.name === 'eat') {
      if (state.private[id].food < 1) fail()
      state.private[id].food--
      player.hunger = Math.min(100, player.hunger + 25)
      return state
    }
    fail()
  },
  tick(state, dt) {
    state.public.time += dt
    for (const [id, player] of Object.entries(state.public.players)) {
      if (!player.alive) continue
      const input = state.internal.inputs[id]
      if (input && Date.now() - input.at < 400) {
        const norm = Math.max(1, Math.hypot(input.x, input.y))
        player.x = Math.max(0, Math.min(100, player.x + (input.x / norm) * dt * 12))
        player.y = Math.max(0, Math.min(100, player.y + (input.y / norm) * dt * 12))
      }
      player.hunger = Math.max(0, player.hunger - dt * 0.1)
      player.alive = player.hunger > 0
    }
    return state
  },
  project: (state, actor) => ({
    publicState: state.public,
    privateState: state.private[actor.userId]
      ? {
          ...state.private[actor.userId],
          lastInputSequence: state.internal.inputs[actor.userId]?.sequence || 0,
        }
      : null,
  }),
}
