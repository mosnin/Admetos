// Collaboration behind a port (ADR 0051, 0064): who else is looking at a record, the discussion on it, and
// the person's inbox. Screens call `CollabPort` and nothing else. One client speaks the collab service's REST
// routes over a transport: `httpTransport` reaches them through the app's Worker (/api/collab, which holds
// the person's token and calls the collab Worker over its service binding), and the memory transport in
// `collab-memory.ts` runs the same service in process for previews and tests. When collab is not
// configured the port is absent and nothing collaborative is drawn.
import { fileIdOfRoom, fileRoomId } from "@admetos/collab/files";
import { mentionToken } from "@admetos/collab/mentions";
import type { LiveFeed, LiveHandlers, LiveMessage, LiveTarget } from "./collab-live";

/**
 * A record people and agents can gather on. `id` is the record's own id (an approval handle, a work URN, an
 * agent id, a Drive file id). A file's room is Drive's to open (ADR 0073): whoever may read the file is in it.
 */
export interface Subject {
  kind: "approval" | "work" | "agent" | "file";
  id: string;
  title: string;
  /** Where a new thread attaches: on a file, the version on screen (`fileAnchor`), so it stays with that version. */
  anchor?: string;
  threadId?: string;
}

export interface Who {
  id: string;
  kind: "person" | "agent";
  name: string;
}

export interface CollabComment {
  id: string;
  author: Who;
  body: string;
  at: string;
  edited: boolean;
  deleted: boolean;
  reactions: { emoji: string; count: number; mine: boolean }[];
}

export interface CollabThread {
  id: string;
  resolved: boolean;
  /** What the thread is attached to, when it was started on one (a file's version). */
  anchor: string | null;
  comments: CollabComment[];
}

/** One inbox item: someone mentioned or replied to the person on a record, or a product asked something of them. */
export interface Notice {
  id: string;
  kind: "mention" | "reply" | "approval" | "other";
  at: string;
  unread: boolean;
  /** Who acted last; a name comes from the comment when the service knows it. */
  by: { id: string; name: string | null } | null;
  subject: Subject | null;
  /** A product's request that no longer asks anything, and how it ended (`approved`, `denied`, `expired`, `withdrawn`). */
  settled?: string;
}

export interface CollabPort {
  /** Who the port speaks as (the signed-in person). */
  readonly me: string;
  /** Join a record's room and hear who else is there, live when the feed is up; returns leave. */
  watch(subject: Subject, onPeers: (peers: Who[]) => void): () => void;
  /**
   * Calls `onChange` whenever the record's discussion may have changed (a comment, a reaction, a resolve, by
   * anyone): from the live feed when it is up, after every reconnect, and on a timer while it is not.
   */
  follow(subject: Subject, onChange: () => void): () => void;
  /** The same for the person's inbox. */
  followInbox(onChange: () => void): () => void;
  threads(subject: Subject): Promise<CollabThread[]>;
  start(subject: Subject, body: string): Promise<void>;
  reply(threadId: string, body: string): Promise<void>;
  react(commentId: string, emoji: string, on: boolean): Promise<void>;
  resolve(threadId: string, resolved: boolean): Promise<void>;
  inbox(): Promise<{ items: Notice[]; unread: number }>;
  markRead(id: string | "all"): Promise<void>;
  /** Called after any write through this port, so open views refetch. */
  onChange(fn: () => void): () => void;
}

export class CollabUnavailable extends Error {
  constructor(readonly status: number) {
    super(`collab: ${status}`);
  }
}

/** Runs one collab REST route (`/v1/...`) and answers its status and JSON. */
export interface CollabTransport {
  request(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
}

/** Through the app's Worker: same origin, the session cookie, no token in the browser. */
export function httpTransport(fetcher: typeof fetch): CollabTransport {
  return {
    async request(method, path, body) {
      const res = await fetcher(`/api/collab${path}`, {
        method,
        credentials: "same-origin",
        headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
  };
}

/**
 * Whether the Worker serves collab for this session: absent binding or no workspace answers 501 and the port
 * stays off. Any other failure also keeps it off; nothing collaborative is better than a broken control.
 */
export async function probeCollab(t: CollabTransport, me: string, opts: { live?: LiveFeed } = {}): Promise<CollabPort | null> {
  try {
    const r = await t.request("GET", "/v1/inbox?limit=1");
    return r.status === 200 ? collabClient(t, me, opts) : null;
  } catch {
    return null;
  }
}

/** A room id from a record: readable when the record's id already is one, otherwise a stable hash of it. */
export function roomIdFor(s: Pick<Subject, "kind" | "id">): string {
  if (s.kind === "file") {
    const room = fileRoomId(s.id);
    if (room) return room;
  }
  const clean = s.id.toLowerCase();
  const id = `${s.kind}-${clean}`;
  if (clean === s.id && /^[a-z0-9_-]+$/.test(clean) && id.length <= 64) return id;
  return `${s.kind}-${fnv(s.id)}${fnv(`${s.kind}:${s.id}`)}`;
}

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Presence is refreshed this often, live or not (the room forgets it after 60 s). */
export const PRESENCE_EVERY_MS = 15_000;
/** Without the live feed, a discussion is refetched this often while it is open. */
export const THREADS_POLL_MS = 15_000;
/** Without the live feed, the inbox is refetched this often. */
export const INBOX_POLL_MS = 30_000;

// Wire shapes, as `@admetos/collab` answers them (server.ts, store.ts).
interface RawComment {
  id: string;
  authorId: string;
  authorKind: "person" | "agent";
  authorName?: string;
  body: string;
  reactions: { emoji: string; by: string[] }[];
  createdAt: number;
  editedAt?: number;
  deletedAt?: number;
}
interface RawThread {
  id: string;
  resolved: boolean;
  anchor?: string;
  comments: RawComment[];
}
interface RawNotification {
  id: string;
  kind: string;
  roomId?: string;
  threadId?: string;
  activity: { commentId?: string; by: string; at: number; reason: "mention" | "reply" | "custom" }[];
  data?: Record<string, string>;
  updatedAt: number;
  readAt?: number;
}
interface RawRoom {
  id: string;
  metadata: Record<string, string>;
}
interface RawPeer {
  connectionId: string;
  principalId: string;
  kind: "person" | "agent";
  name?: string;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function toThreads(raw: RawThread[], me: string): CollabThread[] {
  return raw.map((t) => ({
    id: t.id,
    resolved: t.resolved,
    anchor: t.anchor ?? null,
    comments: t.comments.map((c) => ({
      id: c.id,
      author: { id: c.authorId, kind: c.authorKind, name: c.authorName ?? "Someone" },
      body: c.body,
      at: iso(c.createdAt),
      edited: c.editedAt !== undefined,
      deleted: c.deletedAt !== undefined,
      reactions: c.reactions.map((r) => ({ emoji: r.emoji, count: r.by.length, mine: r.by.includes(me) })),
    })),
  }));
}

const KINDS = new Set<Subject["kind"]>(["approval", "work", "agent", "file"]);
function subjectOf(meta: Record<string, string> | undefined): Subject | null {
  if (!meta || !KINDS.has(meta.kind as Subject["kind"]) || !meta.ref) return null;
  return { kind: meta.kind as Subject["kind"], id: meta.ref, title: meta.title ?? "" };
}

export function toNotices(raw: RawNotification[], rooms: Map<string, RawRoom>): Notice[] {
  return raw.map((n) => {
    const last = n.activity.at(-1);
    const custom = n.kind.startsWith("$");
    const kind: Notice["kind"] = custom ? (n.kind === "$approval.requested" ? "approval" : "other") : n.activity.some((a) => a.reason === "mention") ? "mention" : "reply";
    const meta = custom && n.data?.kind ? subjectOf(n.data) : subjectOf(n.roomId ? rooms.get(n.roomId)?.metadata : undefined);
    // File activity comes only from the reserved room for that file. A
    // product-supplied title, reference or custom card is never authoritative.
    const file = !custom && n.roomId ? fileIdOfRoom(n.roomId) : null;
    const subject:Subject|null = file
      ? {kind:"file",id:file,title:"",...(n.threadId?{threadId:n.threadId}:{})}
      : meta?.kind==="file"? null : meta;
    const settled = custom ? n.data?.state : undefined;
    return { id: n.id, kind, at: iso(n.updatedAt), unread: n.readAt === undefined, by: last && last.by !== "system" ? { id: last.by, name: null } : null, subject, ...(settled ? { settled } : {}) };
  });
}

/**
 * One subscriber's view of a stream: it polls `tick` every `everyMs` while the stream is down or absent,
 * stops while it is up, and resyncs (`tick`) on every open. `always` keeps the timer running even while live
 * (presence must be refreshed either way).
 */
function pollUnlessLive(tick: () => void, everyMs: number, always = false) {
  let timer: ReturnType<typeof setInterval> | null = setInterval(tick, everyMs);
  return {
    live(up: boolean) {
      if (up) {
        if (!always && timer !== null) {
          clearInterval(timer);
          timer = null;
        }
        tick();
      } else if (timer === null) timer = setInterval(tick, everyMs);
    },
    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  };
}

/** The one client, over any transport. With `live`, open sheets and the inbox update without a reload. */
export function collabClient(t: CollabTransport, me: string, opts: { live?: LiveFeed } = {}): CollabPort {
  const listeners = new Set<() => void>();
  // One stream per room or inbox, shared by everything open on it; closed when the last subscriber leaves.
  const streams = new Map<string, { subs: Set<LiveHandlers>; up: boolean; close: () => void }>();
  const share = (target: LiveTarget, sub: LiveHandlers): (() => void) => {
    const live = opts.live;
    if (!live) return () => undefined;
    const k = "room" in target ? `room:${target.room}` : "inbox";
    let s = streams.get(k);
    if (!s) {
      const fresh: { subs: Set<LiveHandlers>; up: boolean; close: () => void } = { subs: new Set(), up: false, close: () => undefined };
      streams.set(k, fresh);
      fresh.close = live.open(target, {
        message: (m) => fresh.subs.forEach((x) => x.message(m)),
        live: (up) => {
          fresh.up = up;
          fresh.subs.forEach((x) => x.live(up));
        },
      });
      s = fresh;
    }
    const mine = s;
    mine.subs.add(sub);
    if (mine.up) sub.live(true);
    return () => {
      mine.subs.delete(sub);
      if (mine.subs.size === 0) {
        mine.close();
        if (streams.get(k) === mine) streams.delete(k);
      }
    };
  };
  const changed = () => listeners.forEach((fn) => fn());
  const ok = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await t.request(method, path, body);
    if (r.status >= 400) throw new CollabUnavailable(r.status);
    return r.body as T;
  };
  const known = new Set<string>();
  /** The room for a record, made by the first person to open its discussion. */
  const ensure = async (s: Subject): Promise<string> => {
    const room = roomIdFor(s);
    if (known.has(room)) return room;
    const got = await t.request("GET", `/v1/rooms/${room}`);
    if (got.status === 404) {
      const made = await t.request("POST", "/v1/rooms", { id: room, metadata: { kind: s.kind, ref: s.id.slice(0, 512), title: s.title.slice(0, 512) } });
      if (made.status >= 400 && made.status !== 409) throw new CollabUnavailable(made.status);
    } else if (got.status >= 400) throw new CollabUnavailable(got.status);
    known.add(room);
    return room;
  };
  const connection = () => `web${[...crypto.getRandomValues(new Uint8Array(9))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

  return {
    me,
    watch(subject, onPeers) {
      let left = false;
      const conn = connection();
      let room: string | null = null;
      let unshare: (() => void) | null = null;
      // Who is here, by connection: the join reply is the whole truth; live messages amend it until the next beat.
      let peers = new Map<string, Who>();
      const emit = () => {
        if (left) return;
        const seen = new Map<string, Who>();
        for (const w of peers.values()) seen.set(w.id, w);
        onPeers([...seen.values()]);
      };
      const beat = async () => {
        try {
          room ??= await ensure(subject);
          const r = await ok<{ t: string; others?: RawPeer[] }>("POST", `/v1/rooms/${room}/messages`, { t: "join", connectionId: conn, presence: {} });
          if (left) return;
          peers = new Map();
          for (const p of r.others ?? []) if (p.principalId !== me && p.connectionId !== conn) peers.set(p.connectionId, { id: p.principalId, kind: p.kind, name: p.name ?? "Someone" });
          emit();
          if (!unshare) unshare = share({ room }, { message: onMessage, live: poll.live });
        } catch {
          // Presence is a courtesy: a failed beat shows nobody rather than an error.
          if (!left) {
            peers = new Map();
            emit();
          }
        }
      };
      const onMessage = (m: LiveMessage) => {
        if (m.t === "presence") {
          if (m.principalId === me || m.connectionId === conn) return;
          peers.set(m.connectionId, { id: m.principalId, kind: m.kind, name: m.name ?? "Someone" });
          emit();
        } else if (m.t === "left" && peers.delete(m.connectionId)) emit();
      };
      // The beat keeps this person present whether or not the feed is up; a (re)connect beats at once.
      const poll = pollUnlessLive(() => void beat(), PRESENCE_EVERY_MS, true);
      void beat();
      return () => {
        left = true;
        poll.stop();
        unshare?.();
        if (room) void t.request("POST", `/v1/rooms/${room}/messages`, { t: "leave", connectionId: conn }).catch(() => undefined);
      };
    },
    follow(subject, onChange) {
      let done = false;
      let unshare: (() => void) | null = null;
      const poll = pollUnlessLive(() => !done && onChange(), THREADS_POLL_MS);
      ensure(subject).then(
        (room) => {
          if (!done) unshare = share({ room }, { message: (m) => m.t === "threads" && !done && onChange(), live: poll.live });
        },
        () => undefined,
      );
      return () => {
        done = true;
        poll.stop();
        unshare?.();
      };
    },
    followInbox(onChange) {
      let done = false;
      const poll = pollUnlessLive(() => !done && onChange(), INBOX_POLL_MS);
      const unshare = share({ inbox: true }, { message: (m) => m.t === "inbox" && !done && onChange(), live: poll.live });
      return () => {
        done = true;
        poll.stop();
        unshare();
      };
    },
    async threads(subject) {
      const room = roomIdFor(subject);
      const r = await t.request("GET", `/v1/rooms/${room}/threads`);
      if (r.status === 404) return [];
      if (r.status >= 400) throw new CollabUnavailable(r.status);
      return toThreads((r.body as { threads: RawThread[] }).threads, me);
    },
    async start(subject, body) {
      const room = await ensure(subject);
      await ok("POST", `/v1/rooms/${room}/threads`, subject.anchor ? { body, anchor: subject.anchor } : { body });
      changed();
    },
    async reply(threadId, body) {
      await ok("POST", `/v1/threads/${encodeURIComponent(threadId)}/comments`, { body });
      changed();
    },
    async react(commentId, emoji, on) {
      await ok("POST", `/v1/comments/${encodeURIComponent(commentId)}/reactions`, { emoji, on });
      changed();
    },
    async resolve(threadId, resolved) {
      await ok("PATCH", `/v1/threads/${encodeURIComponent(threadId)}`, { resolved });
      changed();
    },
    async inbox() {
      const [n, r] = await Promise.all([ok<{ notifications: RawNotification[]; unread: number }>("GET", "/v1/inbox?limit=50"), ok<{ rooms: RawRoom[] }>("GET", "/v1/rooms")]);
      return { items: toNotices(n.notifications, new Map(r.rooms.map((x) => [x.id, x]))), unread: n.unread };
    },
    async markRead(id) {
      await ok("POST", "/v1/inbox/read", { id });
      changed();
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** A draft's `@Name` runs become mention tokens for the names picked from the list; anything typed by hand stays text. */
export function withMentions(draft: string, picked: Who[]): string {
  let out = draft;
  for (const w of [...picked].sort((a, b) => b.name.length - a.name.length)) {
    const at = `@${w.name}`;
    out = out.split(at).join(mentionToken(w.name, w.id));
  }
  return out;
}
