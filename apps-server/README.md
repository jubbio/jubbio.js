# @jubbio/apps-server

Authoritative game/application rooms. The backend key belongs only on your server.

Builtin chess/Okey definitions opt into player departure handling through `playerIds`
and `playersLeft`. The runtime checks authoritative membership once per second;
explicit leaves terminate a running match, while loss of the last authenticated
player socket starts a persisted 30-second reconnect window (`reconnectGraceMs`).
Spectators cannot keep a player connected. Waiting seats are released instead of
ending a match. Chess awards a forfeit to the remaining opponent; Okey/101 ends
the interrupted match without changing scores. Platform lookup failures never
count as evidence of a player leaving. Deploy the updated game runtime and publish
new game bundles together to enable the warnings and the new game definitions.

```js
const http = require('node:http')
const { PlatformClient, createAppServer } = require('@jubbio/apps-server')
const platform = new PlatformClient({
  url: process.env.JUBBIO_PLATFORM_URL,
  key: process.env.JUBBIO_BACKEND_KEY,
})
const runtime = createAppServer({
  platform,
  definitions: {
    '1.0.0': require('./game-v1.cjs'),
    '1.1.0': require('./game-v1-1.cjs'),
  },
  tickRate: 20,
})
const server = http.createServer()
runtime.attach(server, '/rooms')
server.listen(5020)
```

Each definition has `initialize(room)`, `reduce(state, action, actor, room)` and `project(state, actor, room)`. Optional `ephemeral(action)` selects expiring input; optional synchronous `tick(state, dt, room)` returns changed state, or `undefined` when unchanged. Keep reducers nonblocking and side-effect free. Default async reducer deadline is 5 seconds; synchronous infinite work requires an external process supervisor.

Projection returns `{ publicState, privateState }`. Use only `state.private[actor.userId]` for a player's private value. Spectators receive null private state. A developer backend is trusted with its own application's authoritative state; it cannot access another application's rooms.

Durable commands are serialized, committed with CAS and acknowledged after persistence; replay looks up the receipt before running the reducer. Simulation checkpoints persist about once per second and do not create a command receipt each second. A crash can lose the most recent uncheckpointed simulation input; committed turns survive. Lease/fence rejects stale workers. Clients reconstruct binary deltas and resync on the wrong base.

Keep engines for every active application version. A single `definition` accepts `applicationVersion` (default `1.0.0`) and rejects other versions. Updating server code under the same version defeats immutability; publish a new version and retain old engines or endpoints.

Examples: `examples/chess.cjs`, `okey.cjs`, `cooperative.cjs`, and `serve.cjs`. Run `APP_KIND=chess`/`okey`/`okey101`/`cooperative` with the platform URL and backend key. TLS/reverse proxy is required for production; loopback HTTP is enabled only with the explicit development flag.

Fairness limits (all options of `createAppServer`): `maxConnectionsPerIp` (32) and `maxUnauthenticatedPerIp` (8) cap sockets per client IP and answer over-limit upgrades with HTTP 429; `joinTimeoutMs` (5000) closes sockets that have not joined; `maxSocketsPerUser` (8) and `maxRoomsPerUser` (4, distinct rooms with live sockets) answer `RATE_LIMITED` and close; `maxRoomsPerGuild` (32, by `room.meta.guild_id`) refuses loads with `RATE_LIMITED`; `finishedRoomTtlMs` (60000) evicts finished rooms with no commands even while sockets stay connected: clients get an id-less `ROOM_EXPIRED` error (terminal for the SDK transport, so no reconnect loop) and close code 1000. The client IP is the socket peer unless that peer is trusted by `trustProxy` (default loopback, private, unique-local and link-local ranges; accepts `true`/`false`, IPs/CIDRs or a predicate), in which case the right-most untrusted `X-Forwarded-For` entry is used. `serve.cjs` reads `APP_TRUST_PROXY` (`true`, `false` or comma-separated IPs/CIDRs), `APP_MAX_ROOMS`, `APP_MAX_ROOMS_PER_GUILD`, `APP_MAX_CONNECTIONS_PER_IP`, `APP_MAX_UNAUTHENTICATED_PER_IP`, `APP_MAX_SOCKETS_PER_USER` and `APP_MAX_ROOMS_PER_USER`.
