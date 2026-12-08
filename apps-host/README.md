# @jubbio/apps-host

Host bridge for Jubbio GUI iframes and the local developer runner. This package is for platform hosts; GUI developers normally use `@jubbio/apps` or `@jubbio/apps-react`.

`AppBridgeHost` validates the iframe source, expected origin and handshake nonce, enforces approved RPC capabilities and bounded requests, and discards replies from replaced sessions. Dispose it when the frame is replaced or its channel is left. The parent retains first-party session credentials and channel grants; only a short-lived room grant is passed into the iframe for its direct room WebSocket.

`AppTransport` is exported from the browser SDK's canonical transport. It handles authenticated join, binary full/delta snapshots, resync, heartbeat, clock sampling, credential renewal and reconnect. Call `whenReady()` before treating a room as joined and `dispose()` during cleanup.

Production frames need per-application isolated origins, sandbox and a manifest-derived CSP. A bridge is not a replacement for server-side authorization. Public npm publication has not been performed; build and consume the SDK workspace locally.
