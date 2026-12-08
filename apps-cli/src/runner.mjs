import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { isBridgeRequest } from '@jubbio/apps/protocol'
import { inspectBundle } from './bundle.mjs'
export async function createLocalRunner({
  directory,
  manifest,
  guildId,
  channelId,
  control,
  scoped,
  port = 5030,
}) {
  if (!/^[1-9]\d{0,19}$/.test(guildId) || !/^[1-9]\d{0,19}$/.test(channelId))
    throw new Error('An authenticated app guild/channel is required')
  const base = await fs.realpath(directory),
    bundle = await inspectBundle(base, manifest.entryPoint),
    allowed = new Set(bundle.files.map((file) => file.path)),
    nonce = crypto.randomBytes(32).toString('hex')
  const script = await build({
    entryPoints: [fileURLToPath(new URL('./runner-client.js', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    minify: true,
  })
  let launch = await control(`/api/v1/apps/channels/${guildId}/${channelId}/launch`, {
    locale: 'tr',
    theme: 'dark',
  })
  let launchAt = Date.now(),
    refreshing = null
  const refresh = async () => {
    if (Date.now() - launchAt < 30000) return launch
    if (!refreshing)
      refreshing = control(`/api/v1/apps/channels/${guildId}/${channelId}/launch`, {
        locale: 'tr',
        theme: 'dark',
      })
        .then((next) => {
          if (
            next.context.applicationId !== launch.context.applicationId ||
            next.context.applicationVersion !== launch.context.applicationVersion
          )
            throw new Error('Channel application changed')
          launch = next
          launchAt = Date.now()
          return launch
        })
        .finally(() => {
          refreshing = null
        })
    return refreshing
  }
  const routes = {
    'rooms.list': ['rooms', 'GET'],
    'rooms.create': ['rooms', 'POST'],
    'rooms.join': ['rooms/join', 'POST'],
    'rooms.leave': ['rooms/leave', 'POST'],
    'rooms.close': ['rooms/close', 'POST'],
    'rooms.delete': ['rooms/delete', 'POST'],
    'documents.get': ['documents/get', 'POST'],
    'documents.update': ['documents/update', 'POST'],
    'jobs.list': ['jobs', 'GET'],
    'jobs.create': ['jobs', 'POST'],
    'notifications.send': ['notifications', 'POST'],
  }
  const server = http.createServer(async (request, response) => {
    const origin = `http://127.0.0.1:${server.address().port}`
    const json = (status, value) => {
      response.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      })
      response.end(JSON.stringify(value))
    }
    try {
      if (request.headers.host !== new URL(origin).host) {
        json(403, { error: { code: 'PERMISSION_DENIED' } })
        return
      }
      const url = new URL(request.url, origin)
      if (request.method === 'POST' && ['/session', '/rpc'].includes(url.pathname)) {
        if (
          request.headers['x-runner-nonce'] !== nonce ||
          (request.headers.origin && request.headers.origin !== origin)
        ) {
          json(403, { error: { code: 'PERMISSION_DENIED' } })
          return
        }
        let buffer = Buffer.alloc(0)
        for await (const chunk of request) {
          if (buffer.length + chunk.length > 64 * 1024) {
            json(413, { error: { code: 'BAD_REQUEST' } })
            request.destroy()
            return
          }
          buffer = Buffer.concat([buffer, chunk])
        }
        const input = JSON.parse(buffer.toString())
        const current = await refresh()
        if (url.pathname === '/session') {
          json(200, {
            data: {
              context: current.context,
              manifest: { ...manifest, capabilities: current.context.capabilities },
              ticket: current.ticket,
              eventEndpoint: current.eventEndpoint,
            },
          })
          return
        }
        if (!isBridgeRequest(input)) {
          json(400, { error: { code: 'BAD_REQUEST' } })
          return
        }
        const capability =
          input.method.split('.')[0] === 'rooms'
            ? 'rooms'
            : input.method.split('.')[0] === 'documents'
              ? 'documents'
              : input.method.split('.')[0] === 'jobs'
                ? 'jobs'
                : 'notifications'
        if (!current.context.capabilities.includes(capability)) {
          json(403, { error: { code: 'PERMISSION_DENIED' } })
          return
        }
        let route = routes[input.method]
        if (input.method === 'jobs.delete' && /^[a-f0-9-]{36}$/.test(input.params.jobId))
          route = [`jobs/${input.params.jobId}`, 'DELETE']
        if (!route) {
          json(403, { error: { code: 'PERMISSION_DENIED' } })
          return
        }
        const data = await scoped(route[0], current.ticket, input.params, route[1])
        json(200, { data })
        return
      }
      if (request.method !== 'GET') {
        response.writeHead(405).end()
        return
      }
      if (url.pathname === '/') {
        response.setHeader('Content-Type', 'text/html')
        response.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'self'; frame-src 'self'; style-src 'unsafe-inline'; connect-src https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*; base-uri 'none'; object-src 'none'"
        )
        response.end(
          `<!doctype html><html><head><meta charset="utf-8"><title>Jubbio local runner</title><style>body{margin:0;background:#101624;color:#fff;font:14px system-ui}p{padding:0 12px}iframe{width:100%;height:calc(100vh - 50px);border:0}</style></head><body><p id="status">Local runner</p><script id="runner-config" type="application/json">${JSON.stringify({ nonce })}</script><script type="module" src="/runner.js"></script></body></html>`
        )
        return
      }
      if (url.pathname === '/runner.js') {
        response.setHeader('Content-Type', 'text/javascript')
        response.end(script.outputFiles[0].contents)
        return
      }
      const relative = decodeURIComponent(url.pathname).replace(/^\/assets\//, '')
      if (!url.pathname.startsWith('/assets/') || !allowed.has(relative))
        throw new Error('Not found')
      const filename = await fs.realpath(path.join(base, relative)),
        confined = path.relative(base, filename)
      if (confined.startsWith('..') || path.isAbsolute(confined)) throw new Error('Not found')
      response.setHeader(
        'Content-Type',
        {
          '.html': 'text/html',
          '.js': 'text/javascript',
          '.css': 'text/css',
          '.json': 'application/json',
        }[path.extname(filename)] || 'application/octet-stream'
      )
      response.setHeader('Access-Control-Allow-Origin', '*')
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader(
        'Content-Security-Policy',
        "form-action 'none'; object-src 'none'; base-uri 'none'"
      )
      response.setHeader(
        'Permissions-Policy',
        'camera=(), microphone=(), geolocation=(), payment=()'
      )
      response.end(await fs.readFile(filename))
    } catch (error) {
      json(error.code === 'PERMISSION_DENIED' ? 403 : 400, {
        error: { code: error.code || 'BAD_REQUEST' },
      })
    }
  })
  server.requestTimeout = 10000
  server.headersTimeout = 5000
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
