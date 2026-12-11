// The collab live feed, behind a port (ADR 0064, specs/collab.md "Live path"). A room's channel tells an open
// sheet who arrived, who left and that its discussion changed; the person's inbox channel tells the bell to
// refetch. Messages are nudges and presence hints: the store stays the truth, so every (re)connect is followed
// by a full resync through the REST routes, and nothing is ever rendered from a partial stream alone.
//
// One reconnecting feed sits over a connector: `sseConnector` opens the SSE URL the app's Worker mints
// (subscribe-only, one channel), `memoryConnector` subscribes to the memory realtime provider the in-page
// collab service fans out on (previews and tests). When a connector says live updates are not available the
// feed reports it once and the port polls instead.
import type { FeedTimers } from "./realtime";

/** What a live stream is about: one room, or the signed-in person's inbox. */
export type LiveTarget = { room: string } | { inbox: true };

/** The messages the dashboard acts on; anything else on the channel (document updates, broadcasts) is ignored. */
export type LiveMessage =
  | { t: "presence"; connectionId: string; principalId: string; kind: "person" | "agent"; name?: string }
  | { t: "left"; connectionId: string }
  | { t: "threads"; threadId: string }
  | { t: "inbox" };

export interface LiveStream {
  close(): void;
}

export interface LiveConnector {
  /**
   * Open one stream. Resolves null when live updates are not available for the target (realtime is not
   * configured): the caller polls and does not retry. Rejects, or calls `error` later, when it dropped.
   */
  connect(target: LiveTarget, on: { open(): void; message(m: unknown): void; error(): void }): Promise<LiveStream | null>;
}

export interface LiveHandlers {
  message(m: LiveMessage): void;
  /** true on every (re)open: resync everything. false when the stream is down or unavailable: poll. */
  live(up: boolean): void;
}

export interface LiveFeed {
  open(target: LiveTarget, on: LiveHandlers): () => void;
}

/** Reconnect delays: 1 s doubling to 30 s, starting again after a stream that opened. */
export const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;

const realTimers: FeedTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as number),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (id) => globalThis.clearInterval(id as number),
};

/** Reads one channel message into what the dashboard acts on, or null. Ably's SSE wraps it; the memory feed does not. */
export function readLiveMessage(raw: unknown): LiveMessage | null {
  let m: unknown = raw;
  if (typeof m === "string") m = parseJson(m);
  if (m && typeof m === "object" && "data" in m && !("t" in m)) {
    const d = (m as { data: unknown }).data;
    m = typeof d === "string" ? parseJson(d) : d;
  }
  if (!m || typeof m !== "object") return null;
  const x = m as Record<string, unknown>;
  switch (x.t) {
    case "presence":
      return typeof x.connectionId === "string" && typeof x.principalId === "string" && (x.kind === "person" || x.kind === "agent")
        ? { t: "presence", connectionId: x.connectionId, principalId: x.principalId, kind: x.kind, ...(typeof x.name === "string" ? { name: x.name } : {}) }
        : null;
    case "left":
      return typeof x.connectionId === "string" ? { t: "left", connectionId: x.connectionId } : null;
    case "threads":
      return typeof x.threadId === "string" ? { t: "threads", threadId: x.threadId } : null;
    case "inbox":
      return { t: "inbox" };
    default:
      return null;
  }
}

function parseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** The reconnecting feed: backoff on a drop, a resync signal on every open, polling when unavailable. */
export function liveFeed(connector: LiveConnector, opts: { timers?: FeedTimers } = {}): LiveFeed {
  const timers = opts.timers ?? realTimers;
  return {
    open(target, on) {
      let closed = false;
      let stream: LiveStream | null = null;
      let retry: unknown = null;
      let attempt = 0;
      let up = false;
      // Every connect gets a generation, so a late answer or error from an abandoned stream changes nothing.
      let gen = 0;
      const setUp = (v: boolean) => {
        if (closed || up === v) return;
        up = v;
        on.live(v);
      };
      const drop = (g: number) => {
        if (closed || g !== gen) return;
        stream?.close();
        stream = null;
        setUp(false);
        const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
        attempt++;
        retry = timers.setTimeout(() => {
          retry = null;
          connect();
        }, delay);
      };
      const connect = () => {
        if (closed) return;
        const g = ++gen;
        connector
          .connect(target, {
            open: () => {
              if (closed || g !== gen) return;
              attempt = 0;
              // Up again after a drop, or for the first time: either way, resync from the store.
              up = false;
              setUp(true);
            },
            message: (raw) => {
              if (closed || g !== gen) return;
              const m = readLiveMessage(raw);
              if (m) on.message(m);
            },
            error: () => drop(g),
          })
          .then(
            (s) => {
              if (g !== gen || closed) return s?.close();
              if (s === null) {
                // Not available: say so once and stop; the caller polls.
                up = true;
                setUp(false);
                return;
              }
              stream = s;
            },
            () => drop(g),
          );
      };
      connect();
      return () => {
        closed = true;
        gen++;
        stream?.close();
        if (retry !== null) timers.clearTimeout(retry);
      };
    },
  };
}

interface Source {
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  close(): void;
}

/**
 * Production: the app's Worker mints a subscribe-only SSE URL for one channel (`POST /api/collab/live`), and
 * the page opens it with a plain EventSource. `{url: null}` means realtime is not configured. EventSource's own
 * reconnect is not used: an error closes the stream and the feed reconnects with a fresh token after backoff.
 */
export function sseConnector(opts: { streamUrl: (target: LiveTarget) => Promise<string | null>; open?: (url: string) => Source }): LiveConnector {
  const open = opts.open ?? ((url: string) => new EventSource(url) as unknown as Source);
  return {
    async connect(target, on) {
      const url = await opts.streamUrl(target);
      if (url === null) return null;
      const s = open(url);
      s.onopen = on.open;
      s.onmessage = (e) => on.message(e.data);
      s.onerror = on.error;
      return { close: () => s.close() };
    },
  };
}

/** The Worker's answer for a stream: a URL, null when realtime is off; a failure rejects so the feed retries. */
export function workerStreamUrl(fetcher: typeof fetch) {
  return async (target: LiveTarget): Promise<string | null> => {
    const res = await fetcher("/api/collab/live", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify("room" in target ? { room: target.room } : { inbox: true }),
    });
    if (res.status === 501) return null;
    if (!res.ok) throw new Error(`collab live: ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as { url?: unknown };
    return typeof body.url === "string" ? body.url : null;
  };
}
