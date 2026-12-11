// Collaboration behind a port (ADR 0051, 0064): who else is looking at a record, the discussion on it, and
// the person's inbox. Screens call `CollabPort` and nothing else. One client speaks the collab service's REST
// routes over a transport: `httpTransport` reaches them through the app's Worker (/api/collab, which holds
// the person's token and calls the collab Worker over its service binding), and the memory transport in
// `collab-memory.ts` runs the same service in process for previews and tests. When collab is not
// configured the port is absent and nothing collaborative is drawn.
import { mentionToken } from "@admetos/collab/mentions";

/** A record people and agents can gather on. `id` is the record's own id (an approval handle, a work URN, an agent id). */
export interface Subject {
  kind: "approval" | "work" | "agent";
  id: string;
  title: string;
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
}

export interface CollabPort {
  /** Who the port speaks as (the signed-in person). */
  readonly me: string;
  /** Join a record's room and hear who else is there; returns leave. */
  watch(subject: Subject, onPeers: (peers: Who[]) => void): () => void;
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
export async function probeCollab(t: CollabTransport, me: string): Promise<CollabPort | null> {
  try {
    const r = await t.request("GET", "/v1/inbox?limit=1");
    return r.status === 200 ? collabClient(t, me) : null;
  } catch {
    return null;
  }
}

/** A room id from a record: readable when the record's id already is one, otherwise a stable hash of it. */
export function roomIdFor(s: Pick<Subject, "kind" | "id">): string {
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

export const PRESENCE_EVERY_MS = 15_000;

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

const KINDS = new Set<Subject["kind"]>(["approval", "work", "agent"]);
function subjectOf(meta: Record<string, string> | undefined): Subject | null {
  if (!meta || !KINDS.has(meta.kind as Subject["kind"]) || !meta.ref) return null;
  return { kind: meta.kind as Subject["kind"], id: meta.ref, title: meta.title ?? "" };
}

export function toNotices(raw: RawNotification[], rooms: Map<string, RawRoom>): Notice[] {
  return raw.map((n) => {
    const last = n.activity.at(-1);
    const custom = n.kind.startsWith("$");
    const kind: Notice["kind"] = custom ? (n.kind === "$approval.requested" ? "approval" : "other") : n.activity.some((a) => a.reason === "mention") ? "mention" : "reply";
    const subject = custom && n.data?.kind ? subjectOf(n.data) : subjectOf(n.roomId ? rooms.get(n.roomId)?.metadata : undefined);
    return { id: n.id, kind, at: iso(n.updatedAt), unread: n.readAt === undefined, by: last && last.by !== "system" ? { id: last.by, name: null } : null, subject };
  });
}

/** The one client, over any transport. */
export function collabClient(t: CollabTransport, me: string): CollabPort {
  const listeners = new Set<() => void>();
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
      const beat = async () => {
        try {
          room ??= await ensure(subject);
          const r = await ok<{ t: string; others?: RawPeer[] }>("POST", `/v1/rooms/${room}/messages`, { t: "join", connectionId: conn, presence: {} });
          if (left) return;
          const seen = new Map<string, Who>();
          for (const p of r.others ?? []) if (p.principalId !== me && p.connectionId !== conn) seen.set(p.principalId, { id: p.principalId, kind: p.kind, name: p.name ?? "Someone" });
          onPeers([...seen.values()]);
        } catch {
          // Presence is a courtesy: a failed beat shows nobody rather than an error.
          if (!left) onPeers([]);
        }
      };
      void beat();
      const timer = setInterval(() => void beat(), PRESENCE_EVERY_MS);
      return () => {
        left = true;
        clearInterval(timer);
        if (room) void t.request("POST", `/v1/rooms/${room}/messages`, { t: "leave", connectionId: conn }).catch(() => undefined);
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
      await ok("POST", `/v1/rooms/${room}/threads`, { body });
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
