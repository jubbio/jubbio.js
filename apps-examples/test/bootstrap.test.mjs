import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { bootstrapDefaults } from '../bootstrap-defaults.mjs'
test('builtin bootstrap publishes real bundles once, resumes safely and never overwrites a changed version', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jubbio-builtins-'))
  const output = path.join(directory, '.env.builtin-games')
  const endpoints = {
    chess: 'wss://chess.example/rooms',
    okey: 'wss://okey.example/rooms',
    okey101: 'wss://101.example/rooms',
  }
  const releases = new Map()
  let creates = 0,
    uploads = 0,
    keys = 0
  const request = async (endpoint, body, method = 'POST') => {
    if (endpoint === '/api/v1/applications') {
      assert.equal(body.gui_only, true)
      assert.equal(body.is_public, true)
      return { id: String(++creates) }
    }
    const match = endpoint.match(
      /^\/api\/v1\/applications\/(\d+)\/gui\/versions(?:\/([^/]+)\/publish)?$/
    )
    if (match) {
      const id = match[1]
      if (method === 'GET') return releases.has(id) ? [releases.get(id)] : []
      if (match[2]) {
        releases.get(id).status = 'published'
        return {}
      }
      releases.set(id, {
        version: body.manifest.version,
        status: 'draft',
        bundle_hash: body.bundleHash,
        manifest: body.manifest,
      })
      return {}
    }
    if (endpoint.includes('/assets/')) {
      if (method === 'PUT') {
        uploads++
        assert.ok(Buffer.isBuffer(body))
        return {}
      }
      return { receipt: 'verified-test-receipt' }
    }
    if (endpoint.endsWith('/backend-keys')) {
      keys++
      return { token: `japp_${crypto.randomUUID()}.${Buffer.alloc(32).toString('base64url')}` }
    }
    throw new Error(`Unexpected request ${endpoint}`)
  }
  try {
    await assert.rejects(() =>
      bootstrapDefaults({
        request,
        endpoints: { ...endpoints, okey: 'http://insecure.example' },
        output,
      })
    )
    assert.equal(creates, 0)
    const first = await bootstrapDefaults({ request, endpoints, output })
    assert.equal(creates, 3)
    assert.equal(keys, 3)
    assert.ok(uploads >= 12)
    for (const slug of ['chess', 'okey', 'okey101']) {
      const bundle = path.join(directory, '.builtin-app-bundles', slug)
      for (const asset of ['okey.css', 'lobby.css', 'theme.css', 'fonts/InterVariable.woff2', 'fonts/Inter-LICENSE.txt'])
        assert.ok((await fs.stat(path.join(bundle, asset))).size > 0, `${slug}: ${asset} missing from admin publish bundle`)
    }
    const previousUploads = uploads
    assert.deepEqual(await bootstrapDefaults({ request, endpoints, output }), first)
    assert.equal(creates, 3)
    assert.equal(keys, 3)
    assert.equal(uploads, previousUploads)
    const env = await fs.readFile(output, 'utf8')
    assert.ok(env.includes('APP_BUILTIN_APPLICATIONS='))
    assert.ok(!env.includes('JUBBIO_ACCESS_TOKEN'))
    releases.get('1').bundle_hash = 'changed'
    await assert.rejects(
      () => bootstrapDefaults({ request, endpoints, output }),
      /existing version differs/
    )
    await assert.rejects(() => fs.access(`${output}.lock`), { code: 'ENOENT' })
  } finally {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()))
    await fs.rm(directory, { recursive: true, force: true })
  }
})
