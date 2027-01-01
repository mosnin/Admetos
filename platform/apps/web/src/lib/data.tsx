// The one way a screen reads platform state: useResource(key, load). A small cache keyed by surface keeps the
// last good answer per key, so returning to a screen paints at once and refetches behind it; a realtime nudge
// refetches every mounted resource; a failure keeps what was shown (offline says so instead of blanking the
// screen). Nothing is written to browser storage: a signed-out or shared device keeps no workspace data.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AdmetosClient } from "../client/port";
import { ClientError } from "../client/port";
import type { RealtimeFeed } from "../client/realtime";

interface Ctx {
  client: AdmetosClient;
  cache: Map<string, unknown>;
  seed?: Map<string, unknown>;
  bus: EventTarget;
}
const DataContext = createContext<Ctx | null>(null);

/** `seed` pre-fills the cache (tests render a screen in a known state without waiting on a load). */
export function DataProvider({ client, feed, seed, children }: { client: AdmetosClient; feed?: RealtimeFeed; seed?: Map<string, unknown>; children: ReactNode }) {
  const value = useMemo<Ctx>(() => ({ client, seed, cache: seed ?? new Map(), bus: new EventTarget() }), [client, seed]);
  useEffect(() => feed?.subscribe(() => value.bus.dispatchEvent(new Event("nudge"))), [feed, value]);
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

/** Give a sensitive subtree its own resource lifetime. Mount by account and
 * workspace so late responses from another session cannot populate this cache.
 * The client and realtime bus still come from the signed-in shell. */
export function ResourceScope({ children }: { children: ReactNode }) {
  const parent = useContext(DataContext);
  const value = useMemo(() => parent && { ...parent, cache: new Map(parent.seed) }, [parent]);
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

/** "fresh" is for access-sensitive views such as a list of private file
 * comments. Keep realtime reloads, but never repopulate them from a previous
 * visit, query or session, and drop the old result on an error. */
export function useResource<T>(key: string, load: (c: AdmetosClient) => Promise<T>, mode: "cached" | "fresh" = "cached"): Resource<T> & { set: (t: T) => void } {
  const ctx = useContext(DataContext);
  if (!ctx) throw new Error("useResource outside DataProvider");
  const fresh = mode === "fresh";
  const token = useMemo(() => ({ ctx, key, mode }), [ctx, key, mode]);
  const cached = fresh ? undefined : ctx.cache.get(key) as T | undefined;
  const [state, setState] = useState<{ token: object; data: T | undefined; error: ClientError | undefined }>({ token, data: cached, error: undefined });
  if (state.token !== token) setState({token, data: cached, error: undefined});
  const loadRef = useRef(load);
  useLayoutEffect(() => { loadRef.current = load; });
  const seq = useRef(0);

  const reload = useCallback(() => {
    const n = ++seq.current;
    loadRef.current(ctx.client).then(
      (data) => {
        if (n !== seq.current) return;
        if (!fresh) ctx.cache.set(key, data);
        setState({ token, data, error: undefined });
      },
      (e: unknown) => {
        if (n !== seq.current) return;
        const error = e instanceof ClientError ? e : new ClientError("unavailable");
        setState((s) => ({ token, data: fresh ? undefined : s.data, error }));
      },
    );
  }, [ctx, key, fresh, token]);

  useEffect(() => {
    const invalidate = () => { seq.current++; };
    reload();
    const onNudge = () => reload();
    ctx.bus.addEventListener("nudge", onNudge);
    return () => {
      invalidate();
      ctx.bus.removeEventListener("nudge", onNudge);
    };
  }, [ctx, key, fresh, token, reload]);

  const set = useCallback(
    (data: T) => {
      if (!fresh) ctx.cache.set(key, data);
      setState({ token, data, error: undefined });
    },
    [ctx, key, fresh, token],
  );

  if (fresh && state.token !== token) return { status: "loading", data: undefined, error: undefined, reload, set };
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
