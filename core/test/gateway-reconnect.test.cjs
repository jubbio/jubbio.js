const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { Client } = require('../dist/Client');

async function openGateway(t) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const client = new Client({ intents: 0, gatewayUrl: `ws://127.0.0.1:${server.address().port}` });
  server.on('connection', socket => {
    socket.send(JSON.stringify({ op: 0, t: 'READY', d: { user: { id: '1', username: 'bot' } } }));
  });
  t.after(() => {
    client.destroy();
    for (const socket of server.clients) socket.close(1000);
    server.close();
  });
  await client.login('test');
  const [socket] = server.clients;
  t.mock.timers.enable();
  const connect = t.mock.method(client, 'connect');
  return { client, socket, connect };
}

for (const { name, payload, code, retries } of [
  { name: 'OP 7 opens exactly one replacement socket', payload: '{"op":7}', retries: 1 },
  { name: 'repeated OP 7 followed by a normal close reconnects once', payload: '{"op":7}\n{"op":7}', code: 1000, retries: 1 },
  { name: 'a retryable gateway close still reconnects', code: 4000, retries: 1 },
  { name: 'a normal close without OP 7 does not reconnect', code: 1000, retries: 0 },
  { name: 'a fatal close overrides OP 7', payload: '{"op":7}', code: 4004, retries: 0 },
]) {
  test(name, { timeout: 5000 }, async t => {
    const { client, socket, connect } = await openGateway(t);
    const closed = once(client, 'gatewayClose');
    if (payload) socket.send(payload);
    if (code) socket.close(code);
    const [closeCode] = await closed;
    if (code) assert.equal(closeCode, code);

    t.mock.timers.tick(1000);
    assert.equal(connect.mock.callCount(), retries);
    if (retries) await once(client, 'ready');
  });
}

test('destroy cancels a pending gateway reconnect', async t => {
  const { client, socket, connect } = await openGateway(t);
  const closed = once(client, 'gatewayClose');
  socket.send('{"op":7}');
  await closed;
  client.destroy();
  t.mock.timers.tick(1000);
  assert.equal(connect.mock.callCount(), 0);
});

test('a new login cancels a pending gateway reconnect', { timeout: 5000 }, async t => {
  const { client, socket, connect } = await openGateway(t);
  const closed = once(client, 'gatewayClose');
  socket.send('{"op":7}');
  await closed;
  await client.login('test');
  t.mock.timers.tick(1000);
  assert.equal(connect.mock.callCount(), 1);
});
