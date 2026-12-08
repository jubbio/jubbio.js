# @jubbio/apps

Browser GUI SDK for Jubbio application channels. Use DOM, React, Canvas or WebGL; room rules run on an authoritative backend.

```js
import { createJubbioApp } from '@jubbio/apps'
const app = createJubbioApp()
await app.connect()
console.log(app.context.user.displayName, app.context.permissions.canUse)
const rooms = await app.rooms.list()
const snapshot = await app.rooms.join(rooms[0].id)
const off = app.on('room.snapshot', render)
await app.rooms.command(snapshot.roomId, 'move', { from: 'e2', to: 'e4' })
// Dispose subscriptions/resources when your GUI ends.
off()
app.dispose()
```

`join` completes after the first authenticated snapshot, and reconnect obtains a fresh grant. A room grant reaches the iframe; the Jubbio session and channel/document grant stay in the host. Grants never go in URLs.

Methods: `rooms.list/create/join/leave/close/delete/command`, `documents.get/update`, `jobs.list/create/delete`, `notifications.send`, `voice.join/leave`. Approved capabilities and current channel permissions still apply. `documents.update` requires the current version; resolve conflicts instead of silently overwriting. For retried durable commands, reuse `requestId` and the original content. Ephemeral game input is explicitly acknowledged with `durable: false` and is not an exactly-once transaction.

Events: `room.snapshot`, `room.status`, `rooms.changed`, `document.changed`, `context.changed`, `lifecycle.changed`, `clock.updated`. `rooms.changed` invalidates the channel lobby after create/join/leave/close/delete or an external room status transition; call `rooms.list()` to obtain the latest authorized list. Keep your listener active while showing the lobby and resync after a channel connection returns. `app.clock.now(roomId)` estimates backend time using heartbeat RTT; `synchronized(roomId)` reports whether a sample exists. Compare epoch plus version/sequence; a new worker epoch resets transport sequence. Delta messages are reconstructed into full snapshots by the SDK.

For an automatically synchronized room list, `const watch = app.rooms.watch(renderRooms, showError)` performs the first read, coalesces change notifications, resyncs on reconnect and serializes reads. `await watch.refresh()` is optional; `watch.dispose()` removes subscriptions and ignores late responses. No room-list polling timer is needed. Your renderer controls the cards/table/layout; use `documents` for custom channel/user JSON and authoritative room snapshots for custom game state. The SDK does not automatically synchronize arbitrary local DOM variables or offer a generic named `broadcast` API.

Snapshots arrive without user interaction. Update your view from `room.snapshot`; do not rely on clicks or focus to fetch game state. A failing synchronous event callback is isolated and reported once in the app's console; other listeners continue. Binary buffers are validated by their native ArrayBuffer slot rather than a realm-specific `instanceof` check.

Voice uses a first-party confirmation and an already existing authorized voice channel. Media tokens/native APIs never reach the app. Local runner cannot act as the native Jubbio voice host.

Develop locally from the SDK repository with `npm install` then `npm run apps:build`. Packages are currently source/workspace packages; public npm publication has not been performed.

## Participant names

Room snapshots can include a public participants array with id, displayName, optional username/avatarUrl and role. The transport preserves it across full snapshots and deltas. Resolve engine IDs with snapshot.participants.find(p => p.id === userId) and participantDisplayName(profile, 'Player'); keep IDs for commands and state keys. Profiles come from authenticated memberships; private hands and other account fields are excluded. Older servers may omit the array, so use a human fallback.

