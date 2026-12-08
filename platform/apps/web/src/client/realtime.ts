// Realtime in the browser, behind a port (ADR 0007, 0050). A message is only a nudge: "something in your
// workspace changed". The app then refetches through the client, so no payload, token or vendor SDK reaches
// the browser and every read is authorized again. Adapters: an EventSource stream on a URL the Worker mints
// (today Ably's SSE endpoint for org:<id>:events, the same URL Accounts' activity page opens), polling when
// the stream cannot be had or drops, and a memory feed for tests.
export interface RealtimeFeed {
  /** Calls `onNudge` (debounced) whenever the workspace may have changed. Returns the unsubscribe. */
  subscribe(onNudge: () => void): () => void;
}

export interface FeedTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

const realTimers: FeedTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as number),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (id) => globalThis.clearInterval(id as number),
};

export const NUDGE_DEBOUNCE_MS = 250;
export const POLL_MS = 15_000;

interface Source {
  onopen: (() => void) | null;
  onmessage: (() => void) | null;
  onerror: (() => void) | null;
  close(): void;
}

/**
 * The stream when the Worker can mint one, polling otherwise. `streamUrl` resolves to null when realtime
 * is not configured; a closed or failed stream falls back to polling for the rest of the subscription
 * (an expired subscribe token closes it), as Accounts' activity script does.
 */
export function streamFeed(opts: {
  streamUrl: () => Promise<string | null>;
  open?: (url: string) => Source;
  timers?: FeedTimers;
}): RealtimeFeed {
  const timers = opts.timers ?? realTimers;
  const open = opts.open ?? ((url: string) => new EventSource(url) as unknown as Source);
  return {
    subscribe(onNudge) {
      let closed = false;
      let source: Source | null = null;
      let poll: unknown = null;
      let debounce: unknown = null;
      const nudge = () => {
        if (closed) return;
        if (debounce !== null) timers.clearTimeout(debounce);
        debounce = timers.setTimeout(() => {
          debounce = null;
          if (!closed) onNudge();
        }, NUDGE_DEBOUNCE_MS);
      };
      const fallback = () => {
        source?.close();
        source = null;
        if (poll === null && !closed) poll = timers.setInterval(nudge, POLL_MS);
      };
      opts
        .streamUrl()
        .then((url) => {
          if (closed) return;
          if (!url) return fallback();
          source = open(url);
          source.onopen = nudge; // catch up on what changed while connecting
          source.onmessage = nudge;
          source.onerror = fallback;
        })
        .catch(fallback);
      return () => {
        closed = true;
        source?.close();
        if (poll !== null) timers.clearInterval(poll);
        if (debounce !== null) timers.clearTimeout(debounce);
      };
    },
  };
}

/** Tests and previews: `emit()` nudges every subscriber at once. */
export function memoryFeed(): RealtimeFeed & { emit(): void; subscribers(): number } {
  const subs = new Set<() => void>();
  return {
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    emit: () => subs.forEach((fn) => fn()),
    subscribers: () => subs.size,
  };
}
