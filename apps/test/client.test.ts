import { expect, it, vi } from 'vitest'
import { MessageChannel } from 'node:worker_threads'
import { JubbioApp } from '../src/index'
it('reports a failing application listener once while continuing other snapshot listeners', async () => {
  const channel = new MessageChannel(),
    app = new JubbioApp(1000),
    report = vi.spyOn(console, 'error').mockImplementation(() => {})
  channel.port2.on('message', (data) => {
    if (data.method === 'context.get')
      channel.port2.postMessage({
        v: 1,
        type: 'response',
        id: data.id,
        result: { user: { id: '4' } },
      })
  })
  let delivered = 0,
    finish!: () => void
  const completed = new Promise<void>((resolve) => {
    finish = resolve
  })
  app.on('room.snapshot', () => {
    throw new Error('Fixture renderer failure')
  })
  app.on('room.snapshot', () => {
    if (++delivered === 2) finish()
  })
  try {
    await app.connect({ port: channel.port1 as unknown as MessagePort })
    for (let index = 1; index <= 2; index++)
      channel.port2.postMessage({
        v: 1,
        type: 'event',
        name: 'room.snapshot',
        data: { roomId: 'r', version: index },
      })
    await completed
    expect(delivered).toBe(2)
    expect(report).toHaveBeenCalledOnce()
    expect(report.mock.calls[0][1]).toBe('room.snapshot')
  } finally {
    app.dispose()
    channel.port2.close()
    report.mockRestore()
  }
})

it('shares a pending room join across React remounts and leaves only after the final subscriber', async () => {
  const channel = new MessageChannel()
  const app = new JubbioApp(1000)
  const requests: string[] = []
  let finishJoin: (() => void) | undefined
  channel.port2.on('message', (data) => {
    requests.push(data.method)
    const reply = (result: unknown) =>
      channel.port2.postMessage({ v: 1, type: 'response', id: data.id, result })
    if (data.method === 'context.get')
      reply({ applicationId: '1', channelId: '2', user: { id: '3' } })
    if (data.method === 'rooms.join')
      finishJoin = () =>
        reply({
          roomId: 'r',
          version: 1,
          serverTime: Date.now(),
          publicState: {},
          privateState: null,
        })
    if (data.method === 'rooms.leave') reply(undefined)
  })
  try {
    await app.connect({ port: channel.port1 as unknown as MessagePort })
    const initial = app.rooms.join('r')
    const unmount = app.rooms.leave('r')
    const remount = app.rooms.join('r')
    await new Promise<void>((resolve) => {
      const check = () => (finishJoin ? resolve() : setTimeout(check, 1))
      check()
    })
    finishJoin!()
    await Promise.all([initial, unmount, remount])
    expect(requests.filter((method) => method === 'rooms.join')).toHaveLength(1)
    expect(requests).not.toContain('rooms.leave')
    await expect(app.rooms.join('r', 'spectator')).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await app.rooms.leave('r')
    expect(requests.filter((method) => method === 'rooms.leave')).toHaveLength(1)
  } finally {
    app.dispose()
    channel.port2.close()
  }
})

it('shares one connection attempt and releases pending RPCs on dispose', async () => {
  const channel = new MessageChannel()
  const app = new JubbioApp(1000)
  let requests = 0
  channel.port2.on('message', (data) => {
    if (data.method === 'context.get') {
      requests++
      channel.port2.postMessage({
        v: 1,
        type: 'response',
        id: data.id,
        result: { applicationId: '1', channelId: '2', user: { id: '3' } },
      })
    }
  })
  try {
    const first = app.connect({ port: channel.port1 as unknown as MessagePort })
    const second = app.connect()
    expect(first).toBe(second)
    await first
    expect(requests).toBe(1)
    const pending = app.rooms.list()
    app.dispose()
    await expect(pending).rejects.toMatchObject({ code: 'DISPOSED' })
    await expect(app.rooms.list()).rejects.toMatchObject({ code: 'DISPOSED' })
  } finally {
    app.dispose()
    channel.port2.close()
  }
})
