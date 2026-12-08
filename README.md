<p align="center">
  <img src="https://cdn.jubbio.com/assets/logo/jubbio-logo.png" alt="Jubbio" width="70" />
</p>

<h1 align="center">jubbio.js</h1>

<p align="center">
  Official JavaScript and TypeScript SDKs for Jubbio bots and interactive apps
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@jubbio/core"><img src="https://img.shields.io/npm/v/@jubbio/core?color=blue&label=%40jubbio%2Fcore" alt="npm @jubbio/core"></a>
  <a href="https://www.npmjs.com/package/@jubbio/voice"><img src="https://img.shields.io/npm/v/@jubbio/voice?color=blue&label=%40jubbio%2Fvoice" alt="npm @jubbio/voice"></a>
  <a href="./core/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-brightgreen" alt="Node.js 18+">
</p>

<p align="center">
  <a href="#packages">Packages</a> ·
  <a href="#bots">Bots</a> ·
  <a href="#apps">Apps</a> ·
  <a href="#development">Development</a> ·
  <a href="#documentation">Documentation</a>
</p>

---

## Packages

**Bots** run on your own server and talk to Jubbio over the gateway and REST API.

| Package | Description |
|---------|-------------|
| [@jubbio/core](./core) | Gateway client, REST API, structures, builders, collectors and sharding |
| [@jubbio/voice](./voice) | Audio playback in voice channels, backed by LiveKit |

**Apps** are GUI applications (games, tools, shared boards) that run inside app channels in a sandboxed iframe.

| Package | Description |
|---------|-------------|
| [@jubbio/apps](./apps) | Browser SDK: rooms, shared documents, scheduled jobs, notifications, voice |
| [@jubbio/apps-react](./apps-react) | React hooks such as `useAppRoom` and `useAppDocument` |
| [@jubbio/apps-server](./apps-server) | Authoritative room runtime for game and app rules |
| [@jubbio/apps-cli](./apps-cli) | `jubbio-app` command: init, build, validate, publish, install, dev |
| [@jubbio/apps-host](./apps-host) | Host bridge that embeds an app; used by Jubbio clients and the dev runner |
| [apps-examples](./apps-examples) | Reference apps: todo, alarm, chess, okey/101, cooperative game |

The bot packages are published on npm. The app packages are not published yet; use them from this workspace (see [Development](#development)).

## Bots

```bash
npm install @jubbio/core
npm install @jubbio/voice   # optional, needs FFmpeg (and yt-dlp for YouTube)
```

```typescript
import { Client, GatewayIntentBits } from '@jubbio/core'

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
})

client.on('ready', () => console.log(`${client.user?.username} is online`))

client.on('messageCreate', async (message) => {
  if (message.content === '!ping') await message.reply('Pong!')
})

client.on('interactionCreate', async (interaction) => {
  if (interaction.isCommand() && interaction.commandName === 'hello')
    await interaction.reply('Hello!')
})

client.login(process.env.BOT_TOKEN)
```

What `@jubbio/core` covers:

- **Gateway** with automatic reconnects and sharding for large bots
- **REST client** with bounded rate-limit retries
- **Builders** for embeds, buttons, select menus, modals, slash commands and [Components V2](./core/COMPONENTS_V2.md) layouts
- **Collectors** for messages, interactions and reactions
- **Utilities** such as formatters and permission bit fields, with full TypeScript types

Ready-to-run bots live in [examples](./examples): a music bot and a permission bot.

## Apps

An app is a static web bundle (DOM, React, Canvas or WebGL) plus an `app.manifest.json`. Jubbio loads it in an isolated iframe and passes it a short-lived grant; your code never sees the user's session.

```js
import { createJubbioApp } from '@jubbio/apps'

const app = createJubbioApp()
await app.connect()

const watch = app.rooms.watch(renderLobby)          // live room list
const room = await app.rooms.join(roomId)           // first snapshot
app.on('room.snapshot', render)                     // later updates
await app.rooms.command(room.roomId, 'move', { from: 'e2', to: 'e4' })
```

Rules run on the server. A room definition takes the current state and an action and returns the new state:

```js
module.exports = {
  initialize: () => ({ public: { moves: [] }, private: {} }),
  reduce(state, action, actor) {
    if (action.name !== 'move') throw Object.assign(new Error('Bad move'), { code: 'BAD_REQUEST' })
    state.public.moves.push({ by: actor.userId, ...action.data })
    return state
  },
  project: (state, actor) => ({
    publicState: state.public,
    privateState: state.private[actor.userId] ?? null,
  }),
}
```

Simple apps can skip the server and use the managed backend, which stores shared documents and room state for them. See the [apps-server README](./apps-server/README.md) for hosting, version pinning and connection limits.

A typical workflow with the CLI:

```bash
jubbio-app init my-app
jubbio-app build my-app
jubbio-app dev my-app/dist GUILD_ID APP_CHANNEL_ID   # local runner on a real app channel
jubbio-app publish APPLICATION_ID my-app/dist
```

The CLI reads `JUBBIO_GATEWAY_URL` and `JUBBIO_ACCESS_TOKEN` from the environment. Never put tokens in arguments, source code or manifests.

## Development

```bash
npm install
npm run apps:build                          # build the app packages and examples
npm test --workspace @jubbio/apps-server    # runtime tests
npm test --workspace @jubbio/apps-cli       # CLI tests
```

Bot packages are built from their own folders (`core`, `voice`). Coding conventions for the core library are in [core/CONVENTIONS.md](./core/CONVENTIONS.md).

## Documentation

- [Bot API reference](./docs/API.md): client, events, structures, builders, REST and voice
- [@jubbio/core](./core/README.md): interaction updates, select menus, DMs, REST diagnostics
- [@jubbio/voice](./voice/README.md): players, resources and connection states
- App packages: [apps](./apps/README.md), [apps-react](./apps-react/README.md), [apps-server](./apps-server/README.md), [apps-cli](./apps-cli/README.md), [apps-host](./apps-host/README.md), [examples](./apps-examples/README.md)

## Requirements

- Node.js 18 or later (22 or later for `apps-server` and `apps-cli`)
- FFmpeg for voice; yt-dlp for YouTube playback

## License

MIT © [Jubbio](https://jubbio.com)
