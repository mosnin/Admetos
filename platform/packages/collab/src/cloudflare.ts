import { ablyProvider } from "@admetos/sdk/realtime";
import { eventsClient } from "@admetos/sdk/events";
import { driveFileRooms, type DriveRoomBinding } from "./files.js";
import { collabHandler } from "./http.js";
import { ROOM_ID_PATTERN, type Principal, type RoomRecord } from "./rooms.js";
import { CollabServer, type EventSink } from "./server.js";
import type { CollabStore, CommentRecord, NotificationRecord, ThreadRecord, VersionRecord } from "./store.js";

/**
 * The Cloudflare adapters.
 *
 * - `d1Store`: the `CollabStore` port on D1 (schema in
 *   `migrations/0001_collab.sql`). Records are JSON in a `body` column with
 *   the keys they are looked up by beside it; document updates and
 *   versions are BLOBs.
 * - `CollabRoom`: a Durable Object per (org, room) that hosts one
 *   `CollabServer`, so a room's writes run one at a time and its live
 *   document stays in memory between requests.
 * - `collabWorker`: the public Worker. It verifies the caller, then forwards
 *   to the room's object with the principal in an internal header the
 *   object trusts (the object has no public route).
 */

export function d1Store(db: D1Database): CollabStore {
  const one = async <T>(sql: string, ...args: unknown[]): Promise<T | null> => {
    const row = await db.prepare(sql).bind(...args).first<{ body: string }>();
    return row ? (JSON.parse(row.body) as T) : null;
  };
  const many = async <T>(sql: string, ...args: unknown[]): Promise<T[]> => {
    const { results } = await db.prepare(sql).bind(...args).all<{ body: string }>();
    return results.map((r) => JSON.parse(r.body) as T);
  };
  const bytes = (v: unknown): Uint8Array => (v instanceof Uint8Array ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v as number[]));
  return {
    getRoom: (o, r) => one<RoomRecord>("SELECT body FROM collab_rooms WHERE org = ? AND id = ?", o, r),
    getRooms: (o, ids) => many<RoomRecord>(
      "SELECT r.body FROM json_each(?2) j CROSS JOIN collab_rooms r WHERE r.org=?1 AND r.id=j.value", o, JSON.stringify(ids)
    ),
    async putRoom(room) {
      await db.prepare("INSERT INTO collab_rooms (org, id, body) VALUES (?, ?, ?) ON CONFLICT (org, id) DO UPDATE SET body = excluded.body").bind(room.orgId, room.id, JSON.stringify(room)).run();
    },
    listRooms: (o) => many<RoomRecord>("SELECT body FROM collab_rooms WHERE org = ? ORDER BY id", o),
    async deleteRoom(o, r) {
      await db.batch([
        db.prepare("DELETE FROM collab_rooms WHERE org = ? AND id = ?").bind(o, r),
        db.prepare("DELETE FROM collab_updates WHERE org = ? AND room = ?").bind(o, r),
        db.prepare("DELETE FROM collab_comments WHERE org = ? AND room = ?").bind(o, r),
        db.prepare("DELETE FROM collab_threads WHERE org = ? AND room = ?").bind(o, r),
        db.prepare("DELETE FROM collab_versions WHERE org = ? AND room = ?").bind(o, r),
        db.prepare("DELETE FROM collab_notifications WHERE org = ? AND room = ?").bind(o, r),
      ]);
    },
    async loadUpdates(o, r) {
      const { results } = await db.prepare("SELECT data FROM collab_updates WHERE org = ? AND room = ? ORDER BY n").bind(o, r).all<{ data: unknown }>();
      return results.map((x) => bytes(x.data));
    },
    async appendUpdate(o, r, u) {
      await db.prepare("INSERT INTO collab_updates (org, room, data) VALUES (?, ?, ?)").bind(o, r, u).run();
    },
    async replaceUpdates(o, r, merged) {
      await db.batch([db.prepare("DELETE FROM collab_updates WHERE org = ? AND room = ?").bind(o, r), db.prepare("INSERT INTO collab_updates (org, room, data) VALUES (?, ?, ?)").bind(o, r, merged)]);
    },
    getThread: (o, id) => one<ThreadRecord>("SELECT body FROM collab_threads WHERE org = ? AND id = ?", o, id),
    async putThread(t) {
      await db
        .prepare("INSERT INTO collab_threads (org, id, room, created_at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT (org, id) DO UPDATE SET body = excluded.body")
        .bind(t.orgId, t.id, t.roomId, t.createdAt, JSON.stringify(t))
        .run();
    },
    listThreads: (o, r) => many<ThreadRecord>("SELECT body FROM collab_threads WHERE org = ? AND room = ? ORDER BY created_at, id", o, r),
    async deleteThread(o, id) {
      await db.batch([db.prepare("DELETE FROM collab_comments WHERE org = ? AND thread = ?").bind(o, id), db.prepare("DELETE FROM collab_threads WHERE org = ? AND id = ?").bind(o, id)]);
    },
    getComment: (o, id) => one<CommentRecord>("SELECT body FROM collab_comments WHERE org = ? AND id = ?", o, id),
    async putComment(c) {
      await db
        .prepare("INSERT INTO collab_comments (org, id, room, thread, created_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (org, id) DO UPDATE SET body = excluded.body")
        .bind(c.orgId, c.id, c.roomId, c.threadId, c.createdAt, JSON.stringify(c))
        .run();
    },
    listComments: (o, t) => many<CommentRecord>("SELECT body FROM collab_comments WHERE org = ? AND thread = ? ORDER BY created_at, id", o, t),
    getNotification: (o, id) => one<NotificationRecord>("SELECT body FROM collab_notifications WHERE org = ? AND id = ?", o, id),
    async putNotification(n) {
      await db
        .prepare(
          "INSERT INTO collab_notifications (org, id, recipient, room, updated_at, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (org, id) DO UPDATE SET updated_at = excluded.updated_at, body = excluded.body",
        )
        .bind(n.orgId, n.id, n.recipientId, n.roomId ?? null, n.updatedAt, JSON.stringify(n))
        .run();
    },
    listNotifications: (o, recipient, limit) => many<NotificationRecord>("SELECT body FROM collab_notifications WHERE org = ? AND recipient = ? ORDER BY updated_at DESC, id DESC LIMIT ?", o, recipient, limit),
    async putVersion(v) {
      const { state, ...meta } = v;
      await db.prepare("INSERT INTO collab_versions (org, room, id, created_at, body, state) VALUES (?, ?, ?, ?, ?, ?)").bind(v.orgId, v.roomId, v.id, v.createdAt, JSON.stringify(meta), state).run();
    },
    async getVersion(o, r, id) {
      const row = await db.prepare("SELECT body, state FROM collab_versions WHERE org = ? AND room = ? AND id = ?").bind(o, r, id).first<{ body: string; state: unknown }>();
      return row ? { ...(JSON.parse(row.body) as Omit<VersionRecord, "state">), state: bytes(row.state) } : null;
    },
    async listVersions(o, r) {
      const { results } = await db.prepare("SELECT body FROM collab_versions WHERE org = ? AND room = ? ORDER BY created_at DESC, id DESC").bind(o, r).all<{ body: string }>();
      return results.map((x) => ({ ...(JSON.parse(x.body) as Omit<VersionRecord, "state">), state: new Uint8Array() }));
    },
  };
}

export interface CollabEnv {
  COLLAB_DB: D1Database;
  COLLAB_ROOM: DurableObjectNamespace;
  /** Optional: fan-out through Ably. Unset, rooms work by request and refetch only. */
  ABLY_API_KEY?: string;
  /** Optional: room webhooks on the bus. Both unset: no events. */
  EVENTS_URL?: string;
  EVENTS_TOKEN?: string;
  /** Optional: Drive's `DriveStore` (a service binding), for file rooms (ADR 0073). Unbound, file rooms answer as missing. */
  DRIVE?: DriveRoomBinding;
}

/**
 * One `CollabServer` on the environment's D1, realtime and bus. The room's object uses it; so does a bound
 * Worker's RPC for what no room serializes (a product's own notifications, which are one D1 row each).
 */
export function collabServerFor(env: CollabEnv): CollabServer {
  const realtime = env.ABLY_API_KEY ? ablyProvider({ apiKey: env.ABLY_API_KEY }) : undefined;
  const events: EventSink | undefined = env.EVENTS_URL && env.EVENTS_TOKEN ? eventsClient({ baseUrl: env.EVENTS_URL, token: env.EVENTS_TOKEN }) : undefined;
  return new CollabServer({
    store: d1Store(env.COLLAB_DB),
    realtime,
    tokens: realtime,
    events,
    files: env.DRIVE ? driveFileRooms(env.DRIVE) : undefined,
    onError: (what, err) => console.warn(`collab: ${what} failed`, err instanceof Error ? err.message : "unknown"),
  });
}

/** Internal header carrying the verified principal from the Worker to the room's object. */
export const PRINCIPAL_HEADER = "x-admetos-collab-principal";

/** The Durable Object: one per room. Bind it as `COLLAB_ROOM`. */
export class CollabRoom implements DurableObject {
  private readonly handle: (req: Request) => Promise<Response>;

  constructor(_state: DurableObjectState, env: CollabEnv) {
    const server = collabServerFor(env);
    this.handle = collabHandler(server, async (req) => {
      const raw = req.headers.get(PRINCIPAL_HEADER);
      return raw ? (JSON.parse(raw) as Principal) : null;
    });
  }

  fetch(req: Request): Promise<Response> {
    return this.handle(req);
  }
}

/**
 * Send a request, already verified as `principal`, to the object that serves it. Routes that name a room
 * go to that room's object; everything else (listing rooms, threads by id, the inbox) is served by an
 * object keyed by the org, which only reads D1. The client's own copy of the principal header is always
 * replaced. The public Worker and a bound Worker's RPC (a BFF that verified the person itself) both use it.
 */
export async function forwardToRoom(env: CollabEnv, principal: Principal, req: Request): Promise<Response> {
  const url = new URL(req.url);
  const seg = url.pathname.split("/").filter(Boolean);
  const room = seg[1] === "rooms" && seg[2] && ROOM_ID_PATTERN.test(seg[2]) ? seg[2] : null;
  const name = room ? `${principal.orgId}/${room}` : `${principal.orgId}/_org`;
  const headers = new Headers(req.headers);
  headers.delete(PRINCIPAL_HEADER);
  headers.set(PRINCIPAL_HEADER, JSON.stringify(principal));
  const stub = env.COLLAB_ROOM.get(env.COLLAB_ROOM.idFromName(name));
  return stub.fetch(new Request(req.url, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? null : await req.arrayBuffer() }));
}

/** The public Worker: verifies the caller, then forwards to the room's object (`forwardToRoom`). */
export function collabWorker(opts: { verify: (req: Request, env: CollabEnv) => Promise<Principal | null> }) {
  return {
    async fetch(req: Request, env: CollabEnv): Promise<Response> {
      const principal = await opts.verify(req, env);
      if (!principal) return new Response(JSON.stringify({ error: { code: "unauthorized", message: "sign in" } }), { status: 401, headers: { "content-type": "application/json" } });
      return forwardToRoom(env, principal, req);
    },
  };
}
