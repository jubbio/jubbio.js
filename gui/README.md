# @jubbio/gui

One package for Jubbio GUI applications: browser SDK, React bindings, host bridge,
authoritative room server and command-line tools.

```sh
npm install @jubbio/gui
npx jubbio-app init my-app
```

| Entry | Purpose |
| --- | --- |
| `@jubbio/gui` | Browser SDK (`createJubbioApp`) |
| `@jubbio/gui/protocol` | Manifest validation and protocol types |
| `@jubbio/gui/transport` | Room transport |
| `@jubbio/gui/react` | React provider and hooks; requires React >=18 |
| `@jubbio/gui/host` | iframe host bridge |
| `@jubbio/gui/server` | Node.js authoritative room runtime |

```js
import { createJubbioApp } from '@jubbio/gui'
import { JubbioAppProvider, useAppRoom } from '@jubbio/gui/react'
```

```js
const { PlatformClient, createAppServer } = require('@jubbio/gui/server')
```

Browser entries do not import the server or CLI. React is an optional peer dependency
and is required only when using `/react`. Node.js >=22 is required for the CLI/server.

The source directories `apps`, `apps-host`, `apps-react`, `apps-server` and
`apps-cli` are private development workspaces. Only this package is published;
examples remain private.

From the `jubbio.js` directory:

```sh
npm install
npm run apps:build
npm pack --workspace @jubbio/gui --dry-run
npm publish --workspace @jubbio/gui --access public
```

Packing/publishing automatically rebuilds the distribution. The package contains
the compiled browser/React/host code, TypeScript declarations, server and CLI.
See the sibling source READMEs for the individual APIs.
