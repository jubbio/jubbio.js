import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
  type ReactNode,
} from 'react'
import { createJubbioApp, type JubbioApp, type RoomSnapshot, type RoomSummary } from '@jubbio/apps'
const AppClientContext = createContext<JubbioApp | null>(null)
export function JubbioAppProvider({
  children,
  fallback = null,
  onError,
}: {
  children: ReactNode
  fallback?: ReactNode
  onError?: (error: Error) => void
}) {
  const [app, setApp] = useState<JubbioApp | null>(null)
  const errors = useRef(onError)
  errors.current = onError
  useEffect(() => {
    const client = createJubbioApp()
    let disposed = false
    void client
      .connect()
      .then(() => {
        if (!disposed) setApp(client)
      })
      .catch((error) => {
        if (!disposed) errors.current?.(error)
      })
    return () => {
      disposed = true
      client.dispose()
      setApp(null)
    }
  }, [])
  return (
    <AppClientContext.Provider value={app}>{app ? children : fallback}</AppClientContext.Provider>
  )
}
export function useJubbioApp() {
  const app = useContext(AppClientContext)
  if (!app) throw new Error('Use inside a connected JubbioAppProvider')
  return app
}
export function useAppRooms() {
  const app=useJubbioApp()
  const [rooms,setRooms]=useState<RoomSummary[]|null>(null)
  const [error,setError]=useState<unknown>(null)
  const watcher=useRef<ReturnType<JubbioApp['rooms']['watch']>|null>(null)
  useEffect(()=>{
    setRooms(null);setError(null)
    const current=app.rooms.watch(rows=>{setRooms(rows);setError(null)},setError)
    watcher.current=current
    return()=>{current.dispose();if(watcher.current===current)watcher.current=null}
  },[app])
  const refresh=useCallback(()=>watcher.current?.refresh()||Promise.resolve(),[])
  return {rooms:rooms||[],loading:rooms===null,error,refresh}
}
export function useAppDocument<T>(key: string, scope: 'channel' | 'user' = 'channel') {
  const app = useJubbioApp()
  const [document, setDocument] = useState<{ value: T; version: number } | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const generation = useRef(0)
  useEffect(() => {
    const current = ++generation.current
    let active = true
    setDocument(null)
    setError(null)
    const load = () =>
      app.documents
        .get<T>(key, scope)
        .then((value) => {
          if (active && generation.current === current)
            setDocument((previous) =>
              !previous || value.version >= previous.version ? value : previous
            )
        })
        .catch((error) => {
          if (active) setError(error)
        })
    void load()
    const off = app.on<{ key: string; scope: string }>('document.changed', (event) => {
      if (event.key === key && event.scope === scope) void load()
    })
    return () => {
      active = false
      off()
    }
  }, [app, key, scope])
  const update = useCallback(
    async (value: T) => {
      if (!document) throw new Error('Document is loading')
      const current = generation.current
      const result = await app.documents.update(key, value, document.version, scope)
      if (current === generation.current)
        setDocument((previous) =>
          !previous || result.version >= previous.version ? result : previous
        )
      return result
    },
    [app, key, scope, document]
  )
  return { ...document, loading: document === null, error, update }
}
export function useAppRoom<Public, Private>(
  roomId: string,
  role: 'player' | 'spectator' = 'player'
) {
  const app = useJubbioApp()
  const [snapshot, setSnapshot] = useState<RoomSnapshot<Public, Private> | null>(null)
  const [error, setError] = useState<Error | null>(null)
  useEffect(() => {
    let active = true
    setSnapshot(null)
    setError(null)
    const receive = (value: RoomSnapshot<Public, Private>) => {
      if (active && value.roomId === roomId)
        setSnapshot((previous) =>
          !previous ||
          value.epoch !== previous.epoch ||
          value.version > previous.version ||
          (value.version === previous.version && (value.sequence || 0) >= (previous.sequence || 0))
            ? value
            : previous
        )
    }
    const off = app.on<RoomSnapshot<Public, Private>>('room.snapshot', receive)
    void app.rooms
      .join<Public, Private>(roomId, role)
      .then(receive)
      .catch((error) => {
        if (active) setError(error)
      })
    return () => {
      active = false
      off()
      void app.rooms.leave(roomId).catch(() => {})
    }
  }, [app, roomId, role])
  const command = useCallback(
    (name: string, data: unknown) => app.rooms.command(roomId, name, data),
    [app, roomId]
  )
  return { snapshot, loading: snapshot === null, error, command }
}
