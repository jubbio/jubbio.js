# @jubbio/apps-cli

`jubbio-app init`, `build`, `validate`, `publish`, `install`, `bind`, `backend-key`, `dev`.

Set `JUBBIO_GATEWAY_URL` and `JUBBIO_ACCESS_TOKEN` from your developer session in the process environment. Do not put tokens in command arguments, source code or manifests. `backend-key` intentionally prints a newly created one-time server credential; protect its output.

```text
jubbio-app init my-app
jubbio-app build my-app
jubbio-app validate my-app/dist
jubbio-app publish APPLICATION_ID my-app/dist
jubbio-app install APPLICATION_ID 1.0.0 GUILD_ID
jubbio-app dev my-app/dist GUILD_ID APP_CHANNEL_ID
jubbio-app bind GUILD_ID APP_CHANNEL_ID INSTALLATION_ID 1.1.0
```

The runner binds only to loopback, uses the real installed app channel and current permissions, and hosts the GUI in an opaque sandbox. Root credentials stay in the Node process. The host nonce and origin check block iframe requests to its privileged proxy. It supports edit/reload of existing bundle files; rebuilding adds new files. It is not a mock of successful auth, voice or persistence.

Publish verifies paths, byte limits and deterministic hashes. A draft with the same immutable bundle can be resumed; a sealed draft skips uploads and obtains a fresh receipt. Changed content requires a new version. The generated template uses release dependencies; until npm publication, use the SDK workspace or local tarballs.
