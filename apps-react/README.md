# @jubbio/apps-react

React 18+ adapter for Jubbio GUI applications. Build the SDK workspace before using local packages; public npm publication has not been performed.

```tsx
import { JubbioAppProvider, useAppDocument, useAppRoom } from '@jubbio/apps-react'

function SharedTitle() {
  const doc = useAppDocument<string>('title')
  if (doc.loading) return <p>{doc.error?.message || 'Loading…'}</p>
  return <button onClick={() => doc.update('Updated').catch(console.error)}>{doc.value}</button>
}

export function App() {
  return <JubbioAppProvider fallback={<p>Connecting…</p>} onError={console.error}>
    <SharedTitle />
  </JubbioAppProvider>
}
```

`useAppDocument<T>(key, 'channel' | 'user')` provides value, version, loading, error and `update`. Updates use optimistic versions; handle `VERSION_CONFLICT` in your UI rather than discarding somebody else's changes.

`useAppRooms()` provides `rooms`, `loading`, `error` and `refresh`. It uses the browser SDK's shared room-list watch behavior, receives room changes/reconnects automatically and disposes its subscription on cleanup. Render your own lobby cards or table from the returned list.

`useAppRoom<Public, Private>(roomId, role)` provides snapshot, loading, error and `command(name, data)`. It subscribes before joining, rejects stale sequence updates, and leaves on cleanup. Shared room joins use reference counts, including React StrictMode remounts. `useJubbioApp()` exposes the complete browser SDK for voice, jobs, room selection and explicit command retry IDs. Render the appropriate loading/error states; joining can fail because permission, capacity or the developer backend changed.
