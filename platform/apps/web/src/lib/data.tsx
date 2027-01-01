// The one way a screen reads platform state: useResource(key, load). A small cache keyed by surface keeps the
// last good answer per key, so returning to a screen paints at once and refetches behind it; a realtime nudge
// refetches every mounted resource; a failure keeps what was shown (offline says so instead of blanking the
// screen). Nothing is written to browser storage: a signed-out or shared device keeps no workspace data.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AdmetosClient } from "../client/port";
import { ClientError } from "../client/port";
import type { RealtimeFeed } from "../client/realtime";

interface Ctx {
  client: AdmetosClient;
  cache: Map<string, unknown>;
  bus: EventTarget;
}
const DataContext = createContext<Ctx | null>(null);

/** `seed` pre-fills the cache (tests render a screen in a known state without waiting on a load). */
export function DataProvider({ client, feed, seed, children }: { client: AdmetosClient; feed?: RealtimeFeed; seed?: Map<string, unknown>; children: ReactNode }) {
  const value = useMemo<Ctx>(() => ({ client, cache: seed ?? new Map(), bus: new EventTarget() }), [client, seed]);
  useEffect(() => feed?.subscribe(() => value.bus.dispatchEvent(new Event("nudge"))), [feed, value]);
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useClient(): AdmetosClient {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error("useClient outside DataProvider");
  return ctx.client;
}

export type Resource<T> =
  | { status: "loading"; data: undefined; error: undefined; reload: () => void }
  | { status: "ready"; data: T; error: ClientError | undefined; reload: () => void }
  | { status: "error"; data: undefined; error: ClientError; reload: () => void };

export function useResource<T>(key: string, load: (c: AdmetosClient) => Promise<T>): Resource<T> & { set: (t: T) => void } {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error("useResource outside DataProvider");
  const cached = ctx.cache.get(key) as T | undefined;
  const [result, setState] = useState<{key:string;ctx:Ctx; data: T | undefined; error: ClientError | undefined }>({key,ctx,data: cached, error: undefined });
  const state=result.key===key && result.ctx===ctx?result:{data:cached,error:undefined};
  const loadRef = useRef(load);
  useEffect(()=>{loadRef.current=load},[load]);
  const seq = useRef(0);

  const reload = useCallback(() => {
    const n = ++seq.current;
    loadRef.current(ctx.client).then(
      (data) => {
        if (n !== seq.current) return;
        ctx.cache.set(key, data);
        setState({ key,ctx,data,error:undefined });
      },
      (e: unknown) => {
        if (n !== seq.current) return;
        const error = e instanceof ClientError ? e : new ClientError("unavailable");
        setState({key,ctx,data:ctx.cache.get(key) as T | undefined,error});
      },
    );
  }, [ctx, key]);

  const invalidate=useCallback(()=>{++seq.current},[]);
  useEffect(() => {
    reload();
    const onNudge = () => reload();
    ctx.bus.addEventListener("nudge", onNudge);
    return () => {invalidate();ctx.bus.removeEventListener("nudge", onNudge)};
  }, [ctx, key, reload,invalidate]);

  const set = useCallback(
    (data: T) => {
      ctx.cache.set(key, data);
      setState({ key,ctx,data,error:undefined });
    },
    [ctx, key],
  );

  if (state.data !== undefined) return { status: "ready", data: state.data, error: state.error, reload, set };
  if (state.error) return { status: "error", data: undefined, error: state.error, reload, set };
  return { status: "loading", data: undefined, error: undefined, reload, set };
}

/** Refetch every mounted resource, as a realtime nudge does: after a write that other screens draw (an agent's colour). */
export function useRefresh(): () => void {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error("useRefresh outside DataProvider");
  return useCallback(() => void ctx.bus.dispatchEvent(new Event("nudge")), [ctx]);
}

/** Online state, for the header word and for disabling writes. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (fn) => {
      window.addEventListener("online", fn);
      window.addEventListener("offline", fn);
      return () => {
        window.removeEventListener("online", fn);
        window.removeEventListener("offline", fn);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

/** A fresh idempotency key per intent (one click), reused if the same intent is retried. */
export function intentKey(): string {
  return crypto.randomUUID();
}
