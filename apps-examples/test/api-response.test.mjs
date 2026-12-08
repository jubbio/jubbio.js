import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readAPIResponse } from '../api-response.mjs'
test('empty and HTML responses identify the failing endpoint and HTTP status without exposing response content', async () => {
  await assert.rejects(() => readAPIResponse(new Response('', { status: 500 }), 'GET', '/api/v1/apps/catalog'), /GET \/api\/v1\/apps\/catalog: boş servis yanıtı \(HTTP 500\)/)
  await assert.rejects(() => readAPIResponse(new Response('<!DOCTYPE html>private detail', { status: 502 }), 'POST', '/api/v1/apps/assets/1'), error => error.message.includes('HTTP 502') && !error.message.includes('private detail'))
  assert.deepEqual(await readAPIResponse(new Response(JSON.stringify({ success: true, data: { id: '1' } })), 'GET', '/test'), { id: '1' })
  await assert.rejects(() => readAPIResponse(new Response(JSON.stringify({ success: false, code: 'UNAUTHENTICATED' }), { status: 401 }), 'GET', '/test'), /UNAUTHENTICATED \(HTTP 401\)/)
})
