import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createLocalRunner } from '../src/runner.mjs'
test('local runner confines assets, requires a host nonce and rejects opaque-frame RPC', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jubbio-runner-'))
  await fs.writeFile(path.join(directory, 'index.html'), '<main>App</main>')
  const context = {
    applicationId: '1',
    applicationVersion: '1.0.0',
    guildId: '2',
    channelId: '3',
    installationId: 'i',
    user: { id: '4', displayName: 'Test' },
    capabilities: ['documents'],
    locale: 'tr',
    theme: 'dark',
  }
  let calls = 0
  const runner = await createLocalRunner({
    directory,
    manifest: { entryPoint: 'index.html', name: 'Test' },
    guildId: '2',
    channelId: '3',
    port: 0,
    control: async () => ({
      context,
      ticket: 'scoped-not-root',
      eventEndpoint: 'ws://127.0.0.1:1/events',
    }),
    scoped: async () => {
      calls++
      return { value: null, version: 0 }
    },
  })
  try {
    const html = await (await fetch(runner.url)).text(),
      nonce = JSON.parse(
        html.match(/<script id="runner-config" type="application\/json">([^<]+)<\/script>/)[1]
      ).nonce
    assert.ok(!html.includes('scoped-not-root'))
    const input = {
      v: 1,
      type: 'request',
      id: '1',
      method: 'documents.get',
      params: { key: 'notes', scope: 'channel' },
    }
    const post = (headers) =>
      fetch(`${runner.url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(input),
      })
    assert.equal((await post({})).status, 403)
    assert.equal((await post({ 'X-Runner-Nonce': nonce, Origin: 'null' })).status, 403)
    assert.equal((await post({ 'X-Runner-Nonce': nonce, Origin: runner.url })).status, 200)
    assert.equal(calls, 1)
    assert.equal((await fetch(`${runner.url}/assets/index.html`)).status, 200)
    assert.equal((await fetch(`${runner.url}/assets/.env`)).status, 400)
    assert.equal((await fetch(`${runner.url}/assets/%2e%2e%2foutside.html`)).status, 400)
  } finally {
    await runner.close()
    await fs.rm(directory, { recursive: true, force: true })
  }
})
