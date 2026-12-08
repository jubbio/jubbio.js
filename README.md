<p align="center">
  <img src="https://cdn.jubbio.com/assets/logo/jubbio-logo.png" alt="Jubbio" width="70" />
</p>

<h1 align="center">jubbio.js</h1>

<p align="center">
  Official JavaScript and TypeScript SDKs for Jubbio bots, voice, and GUI applications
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

Build bots, add voice playback, or create GUI applications that run inside Jubbio.

| Package | Description |
|---------|-------------|
| [@jubbio/core](./core) | Gateway client, REST API, structures, builders, collectors and sharding |
| [@jubbio/voice](./voice) | Audio playback in voice channels, backed by LiveKit |
| [@jubbio/gui](./gui) | GUI SDK with React bindings, a host bridge, a room server and CLI tools |

Each package can be installed independently. All GUI tools ship together in **one npm package**, `@jubbio/gui`; its subpath exports do not require separate installations.

### GUI entry points

| Entry point | Description |
|---------|-------------|
| [@jubbio/gui](./gui) | Browser SDK: rooms, shared documents, scheduled jobs, notifications, voice |
| [@jubbio/gui/react](./apps-react) | React hooks such as `useAppRoom` and `useAppDocument` |
| [@jubbio/gui/server](./apps-server) | Authoritative room runtime for game and app rules |
| [`jubbio-app` CLI](./apps-cli) | init, build, validate, publish, install, dev |
| [@jubbio/gui/host](./apps-host) | Host bridge that embeds an app; used by Jubbio clients and the dev runner |
| [@jubbio/gui/protocol](./apps) | Manifest validation and shared protocol types |
| [@jubbio/gui/transport](./apps) | Room WebSocket transport |

The source workspaces and [GUI examples](./apps-examples) are private and are not published individually. See [GUI packaging and publishing](./gui/README.md). Registry installation commands below apply once `@jubbio/gui` has been published; until then, build from source as described under [Development](#development).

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

```bash
npm install @jubbio/gui
```

Use the browser entry in your app. This example assumes your UI supplies `renderLobby`, `render` and a room ID:

```js
import { createJubbioApp } from '@jubbio/gui'

const app = createJubbioApp()
await app.connect()

const watch = app.rooms.watch(renderLobby)          // live room list
const room = await app.rooms.join(roomId)           // first snapshot
app.on('room.snapshot', render)                     // later updates
await app.rooms.command(room.roomId, 'move', { from: 'e2', to: 'e4' })
```

React applications use the same installation, with bindings imported from `@jubbio/gui/react`. React >=18 is required only for that entry. Platform clients use `@jubbio/gui/host` to embed applications; app authors normally do not need it.

For an external backend, import `PlatformClient` and `createAppServer` from `@jubbio/gui/server` on your Node.js server. Browser entries do not import the server or CLI code.

A server room definition takes the current state and an action and returns the new state:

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
npx jubbio-app init my-app
npx jubbio-app build my-app
npx jubbio-app dev my-app/dist GUILD_ID APP_CHANNEL_ID   # local runner on a real app channel
npx jubbio-app publish APPLICATION_ID my-app/dist
```

The CLI reads `JUBBIO_GATEWAY_URL` and `JUBBIO_ACCESS_TOKEN` from the environment. Never put tokens in arguments, source code or manifests.

## Development

```bash
npm install
npm run apps:build                         # build @jubbio/gui and the examples
npm test --workspace @jubbio/gui            # packed package, imports, types and CLI
npm test --workspace @jubbio/apps-server    # internal runtime tests
npm test --workspace @jubbio/apps-cli       # internal CLI tests
```

Run these commands from the `jubbio.js` directory. GUI source remains organized in `apps`, `apps-react`, `apps-host`, `apps-server` and `apps-cli`. These private workspaces feed the distribution in `gui/dist`; their names are internal development identifiers.

### Publish the GUI package

From the `jubbio.js` directory, with an npm account authorized to publish under `@jubbio`:

```bash
npm login
npm pack --workspace @jubbio/gui --dry-run
npm publish --workspace @jubbio/gui --access public
```

Packing and publishing automatically build the GUI distribution. Only `@jubbio/gui` is published by this command; examples and private source workspaces remain local. Increase its version before publishing a new release.

Bot packages are built from their own folders (`core`, `voice`). Coding conventions for the core library are in [core/CONVENTIONS.md](./core/CONVENTIONS.md).

## Documentation

- [Bot API reference](./docs/API.md): client, events, structures, builders, REST and voice
- [@jubbio/core](./core/README.md): interaction updates, select menus, DMs, REST diagnostics
- [@jubbio/voice](./voice/README.md): players, resources and connection states
- [GUI package](./gui/README.md): installation, entry points and publishing
- GUI APIs: [browser](./apps/README.md), [React](./apps-react/README.md), [server](./apps-server/README.md), [CLI](./apps-cli/README.md), [host](./apps-host/README.md)
- [GUI examples](./apps-examples/README.md): todo, alarm, chess, okey/101 and a cooperative game

## Requirements

- Node.js 22 or later for `@jubbio/gui` and GUI workspace development
- For bot-only projects, see the requirements in the core and voice package READMEs
- FFmpeg for voice; yt-dlp for YouTube playback

## License

MIT © [Jubbio](https://jubbio.com)
