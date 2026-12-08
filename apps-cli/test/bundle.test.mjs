import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { inspectBundle } from '../src/bundle.mjs'
test('bundle hashes are deterministic and unsupported artifacts cannot be published', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jubbio-bundle-'))
  try {
    await fs.writeFile(path.join(directory, 'index.html'), 'App')
    await fs.writeFile(path.join(directory, 'main.js'), 'console.log("app")')
    const first = await inspectBundle(directory, 'index.html')
    assert.deepEqual(await inspectBundle(directory, 'index.html'), first)
    await fs.writeFile(path.join(directory, 'main.js'), 'changed')
    assert.notEqual((await inspectBundle(directory, 'index.html')).bundleHash, first.bundleHash)
    await fs.writeFile(path.join(directory, 'native.exe'), 'no')
    await assert.rejects(() => inspectBundle(directory, 'index.html'), /Unsupported/)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})
