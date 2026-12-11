import * as Y from "yjs";
import type { RealtimeProvider } from "@admetos/sdk/realtime";
import { ablyBrowserFeed } from "@admetos/sdk/realtime";
import { fromBase64, toBase64, type ClientMessage, type PeerPresence, type Presence, type Reply, type ServerMessage } from "./protocol.js";
import { roomChannel, type Principal } from "./rooms.js";
import { CollabError, type CollabServer, type ThreadView } from "./server.js";
import type { CommentRecord, NotificationRecord, ThreadRecord, VersionRecord } from "./store.js";

/** Everything a client asks of a room besides the live channel. Mirrors `CollabServer` without the principal. */
export interface CollabApi {
  listThreads(roomId: string, filter?: { resolved?: boolean }): Promise<ThreadView[]>;
  createThread(roomId: string, input: { body: string; anchor?: string; metadata?: Record<string, string> }): Promise<ThreadView>;
  addComment(threadId: string, body: string): Promise<CommentRecord>;
  editComment(commentId: string, body: string): Promise<CommentRecord>;
  deleteComment(commentId: string): Promise<void>;
  react(commentId: string, emoji: string, on: boolean): Promise<CommentRecord>;
  setResolved(threadId: string, resolved: boolean): Promise<ThreadRecord>;
  setSubscribed(threadId: string, subscribed: boolean): Promise<ThreadRecord>;
  inbox(limit?: number): Promise<NotificationRecord[]>;
  markRead(id: string | "all"): Promise<void>;
  createVersion(roomId: string, label?: string): Promise<Omit<VersionRecord, "state">>;
  listVersions(roomId: string): Promise<Omit<VersionRecord, "state">[]>;
  restoreVersion(roomId: string, versionId: string): Promise<{ seq: number }>;
}

/** How a client reaches a room: a request path, a fan-out it listens to, and the API. */
export interface CollabConnection {
  send(roomId: string, msg: ClientMessage): Promise<Reply>;
  /** Listen to the room's fan-out. `onClosed` fires when the feed drops. */
  listen(roomId: string, onMessage: (m: ServerMessage) => void, onClosed?: () => void): Promise<() => void>;
  api: CollabApi;
}

// Adapters -----------------------------------------------------------------

export class OfflineError extends Error {
  constructor() {
    super("offline");
  }
}

/**
 * In process: the client calls the server directly and hears the fan-out
 * through the memory realtime provider. `setOnline(false)` drops requests
 * and fan-out both ways, which is how the tests simulate a lost network.
 */
export function memoryConnection(server: CollabServer, principal: Principal, realtime: RealtimeProvider & { subscribe(channel: string, fn: (m: { name: string; data: unknown }) => void): () => void }) {
  let online = true;
  const closers = new Set<() => void>();
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (!online) throw new OfflineError();
    return fn();
  };
  const conn: CollabConnection & { setOnline(on: boolean): void } = {
    setOnline(on) {
      online = on;
      if (!on) for (const c of [...closers]) c();
    },
    send: (roomId, msg) => guard(() => server.message(principal, roomId, msg)),
    async listen(roomId, onMessage, onClosed) {
      if (!online) throw new OfflineError();
      const off = realtime.subscribe(roomChannel(principal.orgId, roomId), (m) => {
        if (online && m.name === "collab") onMessage(m.data as ServerMessage);
      });
      const close = () => {
        off();
        closers.delete(close);
        onClosed?.();
      };
      closers.add(close);
      return () => {
        off();
        closers.delete(close);
      };
    },
    api: {
      listThreads: (r, f) => guard(() => server.listThreads(principal, r, f)),
      createThread: (r, i) => guard(() => server.createThread(principal, r, i)),
      addComment: (t, b) => guard(() => server.addComment(principal, t, b)),
      editComment: (c, b) => guard(() => server.editComment(principal, c, b)),
      deleteComment: (c) => guard(() => server.deleteComment(principal, c)),
      react: (c, e, on) => guard(() => server.react(principal, c, e, on)),
      setResolved: (t, r) => guard(() => server.setResolved(principal, t, r)),
      setSubscribed: (t, s) => guard(() => server.setSubscribed(principal, t, s)),
      inbox: (l) => guard(() => server.inbox(principal, l)),
      markRead: (id) => guard(() => server.markRead(principal, id)),
      createVersion: (r, l) => guard(() => server.createVersion(principal, r, l)),
      listVersions: (r) => guard(() => server.listVersions(principal, r)),
      restoreVersion: (r, v) => guard(() => server.restoreVersion(principal, r, v)),
    },
  };
  return conn;
}

/** A minimal EventSource, so tests and non-browser runtimes can supply one. */
export interface FeedSource {
  onmessage: ((e: { data: string }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  close(): void;
}

/**
 * Over HTTP, against the collab routes (`./http`): requests go to
 * `baseUrl`, the fan-out arrives through the realtime provider's browser
 * feed (Ably's SSE by default) with a subscribe-only token the room mints.
 */
export function httpConnection(opts: {
  baseUrl: string;
  token: () => Promise<string>;
  fetch?: typeof fetch;
  openFeed?: (url: string) => FeedSource;
  feedUrl?: (token: string, channel: string) => string;
  clientId?: string;
}): CollabConnection {
  const doFetch = opts.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const feedUrl = opts.feedUrl ?? ((token: string, channel: string) => ablyBrowserFeed().url(token, [channel]));
  const openFeed = opts.openFeed ?? ((url: string) => new (globalThis as unknown as { EventSource: new (u: string) => FeedSource }).EventSource(url));
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await doFetch(`${opts.baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${await opts.token()}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    if (!res.ok) throw new CollabError((json.error?.code as CollabError["code"]) ?? "invalid", json.error?.message ?? `request failed: ${res.status}`);
    return json as T;
  }
  const r = (id: string) => `/v1/rooms/${encodeURIComponent(id)}`;
  return {
    send: (roomId, msg) => call("POST", `${r(roomId)}/messages`, msg),
    async listen(roomId, onMessage, onClosed) {
      const t = await call<{ token: string; channel: string }>("POST", `${r(roomId)}/token`, { clientId: opts.clientId ?? "collab" });
      const src = openFeed(feedUrl(t.token, t.channel));
      src.onmessage = (e) => {
        try {
          // Ably SSE frames carry the message; its `data` is the ServerMessage, sometimes as a JSON string.
          const frame = JSON.parse(e.data) as { name?: string; data?: unknown };
          if (frame.name !== undefined && frame.name !== "collab") return;
          const data = typeof frame.data === "string" ? JSON.parse(frame.data) : (frame.data ?? frame);
          onMessage(data as ServerMessage);
        } catch {
          // A frame we cannot read is skipped; the sequence check resyncs if it held an update.
        }
      };
      src.onerror = () => {
        src.close();
        onClosed?.();
      };
      return () => src.close();
    },
    api: {
      listThreads: (roomId, f) => call<{ threads: ThreadView[] }>("GET", `${r(roomId)}/threads${f?.resolved === undefined ? "" : `?resolved=${f.resolved}`}`).then((x) => x.threads),
      createThread: (roomId, i) => call("POST", `${r(roomId)}/threads`, i),
      addComment: (t, body) => call("POST", `/v1/threads/${encodeURIComponent(t)}/comments`, { body }),
      editComment: (c, body) => call("PATCH", `/v1/comments/${encodeURIComponent(c)}`, { body }),
      deleteComment: (c) => call<unknown>("DELETE", `/v1/comments/${encodeURIComponent(c)}`).then(() => undefined),
      react: (c, emoji, on) => call("POST", `/v1/comments/${encodeURIComponent(c)}/reactions`, { emoji, on }),
      setResolved: (t, resolved) => call("PATCH", `/v1/threads/${encodeURIComponent(t)}`, { resolved }),
      setSubscribed: (t, subscribed) => call("PATCH", `/v1/threads/${encodeURIComponent(t)}`, { subscribed }),
      inbox: (limit) => call<{ notifications: NotificationRecord[] }>("GET", `/v1/inbox${limit ? `?limit=${limit}` : ""}`).then((x) => x.notifications),
      markRead: (id) => call<unknown>("POST", `/v1/inbox/read`, { id }).then(() => undefined),
      createVersion: (roomId, label) => call("POST", `${r(roomId)}/versions`, { label }),
      listVersions: (roomId) => call<{ versions: Omit<VersionRecord, "state">[] }>("GET", `${r(roomId)}/versions`).then((x) => x.versions),
      restoreVersion: (roomId, v) => call("POST", `${r(roomId)}/versions/${encodeURIComponent(v)}/restore`),
    },
  };
}

// The room client ------------------------------------------------------------

export type Status = "idle" | "connecting" | "connected" | "offline";

const REMOTE = Symbol("collab-remote");

function connectionId(): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export interface RoomClientOptions {
  initialPresence?: Presence;
  connectionId?: string;
  /** Re-send presence this often so the server keeps it. Default 20 s; 0 turns it off. */
  heartbeatMs?: number;
  /** Bring your own document, e.g. one an editor binding already owns. */
  doc?: Y.Doc;
}

/**
 * One person's or agent's view of one room: the shared Y.Doc, everyone's
 * presence, broadcast events and the room's threads. Edits made while
 * offline stay in the local document and reach the room on reconnect: the
 * client resyncs by state vector both ways, which is what Yjs guarantees to
 * converge.
 */
export class RoomClient {
  readonly doc: Y.Doc;
  readonly connectionId: string;
  status: Status = "idle";
  myPresence: Presence;
  readonly others = new Map<string, PeerPresence>();
  threads: ThreadView[] = [];
  /** Bumps on every change a view might render. */
  version = 0;

  private lastSeq = 0;
  private unlisten: (() => void) | null = null;
  private sending: Promise<unknown> = Promise.resolve();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly eventListeners = new Set<(event: unknown, from: { connectionId: string; principalId: string }) => void>();
  private readonly onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE) return;
    if (this.status !== "connected") return; // carried by the next sync
    const b64 = toBase64(update);
    this.sending = this.sending.then(async () => {
      try {
        const reply = await this.conn.send(this.roomId, { t: "update", connectionId: this.connectionId, update: b64 });
        if (reply.t === "ack") this.lastSeq = Math.max(this.lastSeq, reply.seq);
      } catch (err) {
        this.lost(err);
      }
    });
  };

  constructor(
    private readonly conn: CollabConnection,
    readonly roomId: string,
    private readonly opts: RoomClientOptions = {},
  ) {
    this.doc = opts.doc ?? new Y.Doc();
    this.connectionId = opts.connectionId ?? connectionId();
    this.myPresence = opts.initialPresence ?? {};
    this.doc.on("update", this.onDocUpdate);
  }

  get api(): CollabApi {
    return this.conn.api;
  }

  /** Join (or rejoin): listen, announce presence, sync the document both ways, load threads. */
  async connect(): Promise<void> {
    this.set("connecting");
    try {
      this.unlisten?.();
      this.unlisten = await this.conn.listen(this.roomId, (m) => this.receive(m), () => this.lost(new OfflineError()));
      const joined = await this.conn.send(this.roomId, { t: "join", connectionId: this.connectionId, presence: this.myPresence });
      this.others.clear();
      if (joined.t === "joined") for (const peer of joined.others) this.others.set(peer.connectionId, peer);
      await this.sync();
      this.set("connected");
      await this.refreshThreads().catch(() => undefined);
      const every = this.opts.heartbeatMs ?? 20_000;
      if (every > 0 && !this.heartbeat) this.heartbeat = setInterval(() => void this.updatePresence({}), every);
    } catch (err) {
      this.lost(err);
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.unlisten?.();
    this.unlisten = null;
    if (this.status === "connected") await this.conn.send(this.roomId, { t: "leave", connectionId: this.connectionId }).catch(() => undefined);
    this.set("idle");
  }

  destroy(): void {
    void this.disconnect();
    this.doc.off("update", this.onDocUpdate);
  }

  /** Wait until every local update sent so far has been answered. */
  flush(): Promise<unknown> {
    return this.sending;
  }

  async updatePresence(patch: Presence): Promise<void> {
    this.myPresence = { ...this.myPresence, ...patch };
    this.bump();
    if (this.status !== "connected") return;
    await this.conn.send(this.roomId, { t: "presence", connectionId: this.connectionId, presence: this.myPresence }).catch((err) => this.lost(err));
  }

  async broadcast(event: unknown): Promise<void> {
    if (this.status !== "connected") return;
    await this.conn.send(this.roomId, { t: "broadcast", connectionId: this.connectionId, event }).catch((err) => this.lost(err));
  }

  onEvent(fn: (event: unknown, from: { connectionId: string; principalId: string }) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  /** For `useSyncExternalStore`: called on every change. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async refreshThreads(): Promise<void> {
    this.threads = await this.conn.api.listThreads(this.roomId);
    this.bump();
  }

  /** An undo manager over the named top-level types; it undoes only this client's edits. */
  undoManager(types: Y.AbstractType<any>[]): Y.UndoManager {
    return new Y.UndoManager(types, { trackedOrigins: new Set([null]) });
  }

  private async sync(): Promise<void> {
    const reply = await this.conn.send(this.roomId, { t: "sync", stateVector: toBase64(Y.encodeStateVector(this.doc)) });
    if (reply.t !== "sync") return;
    Y.applyUpdate(this.doc, fromBase64(reply.update), REMOTE);
    this.lastSeq = Math.max(this.lastSeq, reply.seq);
    // Whatever we have that the room lacks (edits made offline) goes back as one update.
    const mine = Y.encodeStateAsUpdate(this.doc, fromBase64(reply.stateVector));
    if (!isEmptyUpdate(mine)) {
      const ack = await this.conn.send(this.roomId, { t: "update", connectionId: this.connectionId, update: toBase64(mine) });
      if (ack.t === "ack") this.lastSeq = Math.max(this.lastSeq, ack.seq);
    }
    this.bump();
  }

  private receive(m: ServerMessage) {
    switch (m.t) {
      case "presence":
        if (m.connectionId !== this.connectionId) this.others.set(m.connectionId, m);
        break;
      case "left":
        this.others.delete(m.connectionId);
        break;
      case "broadcast":
        if (m.connectionId !== this.connectionId) for (const fn of this.eventListeners) fn(m.event, { connectionId: m.connectionId, principalId: m.principalId });
        return;
      case "update":
        if (m.seq <= this.lastSeq && m.origin === this.connectionId) return;
        if (m.update !== undefined) Y.applyUpdate(this.doc, fromBase64(m.update), REMOTE);
        if (m.update === undefined || m.seq > this.lastSeq + 1) {
          // A gap (or an update too large to inline): ask the room for what we miss.
          void this.sync().catch((err) => this.lost(err));
        } else this.lastSeq = Math.max(this.lastSeq, m.seq);
        break;
      case "threads":
        void this.refreshThreads().catch(() => undefined);
        return;
      case "version":
        break;
    }
    this.bump();
  }

  private lost(_err: unknown) {
    if (this.status === "idle") return;
    this.unlisten?.();
    this.unlisten = null;
    this.set("offline");
  }

  private set(s: Status) {
    if (this.status === s) return;
    this.status = s;
    this.bump();
  }

  private bump() {
    this.version += 1;
    for (const fn of this.listeners) fn();
  }
}

/** An update that changes nothing: no structs and an empty delete set. */
function isEmptyUpdate(u: Uint8Array): boolean {
  return u.length <= 2 && u.every((b) => b === 0);
}
