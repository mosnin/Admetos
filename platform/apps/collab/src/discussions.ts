import {
  RoomId, accessFor, atLeast, fileIdOfRoom, fileRoomId, type FileRoomAuthority,
  type Principal, type RoomRecord,
} from "@admetos/collab";
import { d1Store } from "@admetos/collab/cloudflare";
import type { McpPrincipal } from "@admetos/sdk/mcp";
import { z } from "zod";

const timestamp = z.number().int().nonnegative();
const recordId = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/);
const position = z.strictObject({ createdAt: timestamp, id: recordId });
export const page = {
  room: z.union([RoomId, z.string().regex(/^drive:fil_[A-Za-z0-9]{16,40}$/)]),
  before: position.optional(),
  limit: z.number().int().min(1).max(25).optional(),
};
const threadId = z.string().regex(/^th_[A-Za-z0-9_-]{1,90}$/);
export const commentsInput = z.strictObject({ ...page, thread: threadId });
export const threadsInput = z.strictObject(page);
const thread = position.extend({ updatedAt: timestamp, resolved: z.boolean() });
const comment = position.extend({
  authorKind: z.enum(["person", "agent"]), text: z.string().max(8192), clipped: z.boolean(), editedAt: timestamp.nullable(),
});
export const threadsOutput = z.strictObject({ room: RoomId, threads: z.array(thread).max(25), next: position.optional() });
export const commentsOutput = z.strictObject({ room: RoomId, thread: threadId, comments: z.array(comment).max(25), next: position.optional() });
export const activityOutput = z.strictObject({ notifications: z.array(z.strictObject({
  room: RoomId, thread: threadId, updatedAt: timestamp, unread: z.boolean(), mentioned: z.boolean(),
})).max(12) });

type Position = z.infer<typeof position>;
function roomId(ref: string) {
  return ref.startsWith("drive:") ? fileRoomId(ref.slice(6))! : ref;
}

function actor(p: McpPrincipal): Principal {
  const { id: orgId, role, teams } = p.org;
  if (p.kind === "agent") return { orgId, kind: p.kind, id: p.id };
  if (role !== "member" && role !== "admin" && role !== "owner") throw new Error("Unknown role");
  return { orgId, kind: p.kind, id: p.id, role, teams };
}

// Both indexes have an equality prefix and stable descending order, with
// the record id breaking ties. No SQL fragment comes from a client value.
function range(before: Position | undefined, limit = 10) {
  const clause = before ? "and (created_at, id) < (?, ?)" : "";
  return {
    tail: clause + " order by created_at desc, id desc limit ?",
    args: before ? [before.createdAt, before.id, limit + 1] : [limit + 1],
    finish<T extends Position>(rows: T[]) {
      if (rows.length <= limit) return {};
      rows.pop();
      const { createdAt, id } = rows[rows.length - 1]!;
      return { next: { createdAt, id } };
    },
  };
}

/** A projection over the same D1 records as the room actor. The HTTP room
 * join path can create a file room and grant realtime access, so an MCP
 * read never uses it. Get a fresh Drive decision on every file discussion.
 * Never materialize document state, permission lists or whole threads. */
export function discussions(db: D1Database, files?: FileRoomAuthority) {
  const store = d1Store(db);
  async function mayRead(p: Principal, id: string, room: RoomRecord | null): Promise<boolean> {
    if (!room || room.orgId !== p.orgId || room.id !== id || !RoomId.safeParse(id).success) return false;
    const file = fileIdOfRoom(id);
    if (file) return !!(await files?.access(p, file));
    return atLeast(accessFor(p, room), "read");
  }
  async function requireRoom(principal: McpPrincipal, ref: string) {
    const p = actor(principal);
    const id = roomId(ref);
    if (!(await mayRead(p, id, await store.getRoom(p.orgId, id)))) throw new Error("Room unavailable");
    return id;
  }
  return {
    async threads(principal: McpPrincipal, args: z.infer<typeof threadsInput>) {
      const room = await requireRoom(principal, args.room);
      const r = range(args.before, args.limit);
      const { results } = await db.prepare(`select id, created_at as createdAt,
          json_extract(body, '$.updatedAt') as updatedAt, json_extract(body, '$.resolved') as resolved
        from collab_threads where org = ? and room = ? ${r.tail}`)
        .bind(principal.org.id, room, ...r.args).all<Position & { updatedAt: number; resolved: number }>();
      const next = r.finish(results);
      return { room, threads: results.map(t => ({ ...t, resolved: t.resolved === 1 })), ...next };
    },
    async comments(principal: McpPrincipal, args: z.infer<typeof commentsInput>) {
      const room = await requireRoom(principal, args.room);
      const r = range(args.before, args.limit);
      const { results } = await db.prepare(`select id, created_at as createdAt,
          json_extract(body, '$.authorKind') as authorKind, json_extract(body, '$.editedAt') as editedAt,
          substr(json_extract(body, '$.body'), 1, 4096) as text, length(json_extract(body, '$.body')) > 4096 as clipped
        from collab_comments where org = ? and thread = ? and room = ?
          and json_extract(body, '$.deletedAt') is null ${r.tail}`)
        .bind(principal.org.id, args.thread, room, ...r.args)
        .all<Position & { authorKind: "person" | "agent"; editedAt: number | null; text: string; clipped: number }>();
      const next = r.finish(results);
      return { room, thread: args.thread, comments: results.map(c => ({ ...c, clipped: c.clipped === 1 })), ...next };
    },
    async activity(principal: McpPrincipal) {
      const p = actor(principal);
      // Ignore custom product messages (including approvals), private
      // actor lists and notification payloads. Filter before the limit.
      const { results } = await db.prepare(`select n.room, n.updated_at as updatedAt, r.body as record,
          json_extract(n.body, '$.threadId') as thread, json_extract(n.body, '$.readAt') is null as unread,
          json_extract(n.body, '$.activity[#-1].reason') = 'mention' as mentioned
        from collab_notifications n join collab_rooms r on r.org = n.org and r.id = n.room
        where n.org = ? and n.recipient = ? and n.room is not null and json_extract(n.body, '$.kind') = 'thread'
        order by n.updated_at desc, n.id desc limit 12`)
        .bind(p.orgId, p.id).all<{ room: string; thread: string; updatedAt: number; unread: number; mentioned: number; record: string }>();
      const notifications: z.infer<typeof activityOutput>["notifications"] = [];
      const visible = new Map<string, Promise<boolean>>();
      for (let i = 0; i < results.length; i += 4) {
        const slice = results.slice(i, i + 4);
        const allowed = await Promise.all(slice.map(n => {
          if (!visible.has(n.room)) visible.set(n.room, mayRead(p, n.room, JSON.parse(n.record) as RoomRecord));
          return visible.get(n.room)!;
        }));
        slice.forEach(({ room, thread, updatedAt, unread, mentioned }, j) => {
          if (allowed[j]) notifications.push({ room, thread, updatedAt, unread: unread === 1, mentioned: mentioned === 1 });
        });
      }
      return { notifications };
    },
  };
}
