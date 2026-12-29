import * as Y from "yjs";
import type { EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import type { RealtimePublisher, RealtimeTokenIssuer } from "@admetos/sdk/realtime";
import { ClientMessage, CommentBody, Emoji, INLINE_UPDATE_LIMIT, fromBase64, parseMentions, toBase64, type PeerPresence, type Reply, type ServerMessage } from "./protocol.js";
import { RoomId, RoomMetadata, RoomPermissions, accessFor, atLeast, inboxChannel, principalUrn, roomChannel, roomUrn, type Access, type Principal, type RoomRecord } from "./rooms.js";
import { docJSON, restoreInto } from "./doc.js";
import { fileIdOfRoom, fileUrnOf, parseFileAnchor, type FileGrant, type FileRoomAuthority } from "./files.js";
import type { CollabStore, CommentRecord, NotificationRecord, ThreadRecord, VersionRecord } from "./store.js";

export class CollabError extends Error {
  constructor(
    readonly code: "not_found" | "forbidden" | "invalid" | "conflict",
    message: string,
  ) {
    super(message);
  }
  get status(): number {
    return { not_found: 404, forbidden: 403, invalid: 400, conflict: 409 }[this.code];
  }
}

/** Where room webhooks go: the Admetos event bus (`eventsClient(...).publish` fits). */
export interface EventSink {
  publish(events: EventEnvelope[]): Promise<unknown>;
}

export interface CollabServerOptions {
  store: CollabStore;
  /** Fan-out to clients. Absent: nothing is fanned out (a server-only room, or a test). */
  realtime?: RealtimePublisher | undefined;
  /** Mints subscribe-only tokens for a room's channel. */
  tokens?: RealtimeTokenIssuer | undefined;
  /** Room webhooks on the bus. Absent: no events. */
  events?: EventSink | undefined;
  now?: () => number;
  newId?: (prefix: string) => string;
  /** Presence older than this is dropped. Default 60 s; clients heartbeat every 20 s. */
  presenceTtlMs?: number;
  /** Merge stored updates into one after this many. Default 200. */
  compactEvery?: number;
  /** A failed fan-out or webhook never fails the write; it is reported here. */
  onError?: (what: string, err: unknown) => void;
  /**
   * Drive, for file rooms (ADR 0073): who may read and post in the room for a file is whoever Drive lets read
   * it. Absent: file rooms answer as missing.
   */
  files?: FileRoomAuthority | undefined;
  /** Optional bounded reuse for file reads. Production checks every read. Joins and writes always ask again. */
  fileGrantTtlMs?: number;
}

interface LiveRoom {
  doc: Y.Doc;
  seq: number;
  stored: number;
  presence: Map<string, PeerPresence>;
}

export interface ThreadView extends ThreadRecord {
  comments: CommentRecord[];
}

function defaultId(prefix: string): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return `${prefix}_${[...b].map((x) => x.toString(36).padStart(2, "0")).join("").slice(0, 20)}`;
}

/**
 * One room authority. On Cloudflare one Durable Object per room hosts it
 * (`./cloudflare`), so requests for a room run one at a time; in process
 * (tests, local dev) one instance serves every room.
 *
 * Every method takes the verified principal and checks access first. What
 * the room publishes to the bus carries ids only, never document content,
 * comment text or presence.
 */
export class CollabServer {
  private readonly live = new Map<string, Promise<LiveRoom>>();
  private readonly now: () => number;
  private readonly newId: (prefix: string) => string;
  private readonly ttl: number;
  private readonly compactEvery: number;
  private readonly grantTtl: number;
  private readonly grants = new Map<string, { at: number; grant: FileGrant | null }>();

  constructor(private readonly opts: CollabServerOptions) {
    this.now = opts.now ?? Date.now;
    this.newId = opts.newId ?? defaultId;
    this.ttl = opts.presenceTtlMs ?? 60_000;
    this.compactEvery = opts.compactEvery ?? 200;
    this.grantTtl = Math.max(0, Math.min(opts.fileGrantTtlMs ?? 0, 10_000));
  }

  // Rooms ------------------------------------------------------------------

  async createRoom(p: Principal, input: { id: string; permissions?: unknown; metadata?: unknown }): Promise<RoomRecord> {
    const id = parse(RoomId, input.id);
    // A file's room opens itself for whoever may read the file; nobody makes one by hand.
    if (fileIdOfRoom(id)) {
      await this.require(p, id, "read", true);
      throw new CollabError("conflict", "room exists");
    }
    if (p.kind !== "person") throw new CollabError("forbidden", "only a person creates a room");
    if (await this.opts.store.getRoom(p.orgId, id)) throw new CollabError("conflict", "room exists");
    const room: RoomRecord = {
      orgId: p.orgId,
      id,
      permissions: parse(RoomPermissions, input.permissions ?? {}),
      metadata: parse(RoomMetadata, input.metadata ?? {}),
      createdAt: this.now(),
      createdBy: p.id,
    };
    await this.opts.store.putRoom(room);
    await this.emit(p, "room", "created", this.about(p.orgId, id), { room: id });
    return room;
  }

  async getRoom(p: Principal, roomId: string): Promise<RoomRecord & { access: Access }> {
    const { room, access } = await this.require(p, roomId, "read");
    return { ...room, access };
  }

  async listRooms(p: Principal): Promise<(RoomRecord & { access: Access })[]> {
    const rooms = await this.opts.store.listRooms(p.orgId);
    const access = await this.roomVisibility(p, rooms);
    const out = rooms.map(r => ({...r, access: access.get(r.id) ?? "none" as const}));
    return out.filter((r) => r.access !== "none");
  }

  /** Settings belong to the room's creator and the workspace's owners and admins. */
  async updateRoom(p: Principal, roomId: string, patch: { permissions?: unknown; metadata?: unknown }): Promise<RoomRecord> {
    const room = await this.requireManager(p, roomId);
    if (patch.permissions !== undefined) room.permissions = parse(RoomPermissions, patch.permissions);
    if (patch.metadata !== undefined) room.metadata = parse(RoomMetadata, patch.metadata);
    await this.opts.store.putRoom(room);
    await this.emit(p, "room", "updated", roomUrn(p.orgId, roomId), { room: roomId });
    return room;
  }

  async deleteRoom(p: Principal, roomId: string): Promise<void> {
    await this.requireManager(p, roomId);
    await this.opts.store.deleteRoom(p.orgId, roomId);
    this.live.delete(key(p.orgId, roomId));
    await this.emit(p, "room", "deleted", roomUrn(p.orgId, roomId), { room: roomId });
  }

  /** A subscribe-only token for the room's channel (ADR 0007). */
  async issueToken(p: Principal, roomId: string, clientId: string): Promise<{ token: string; expiresAt: number; channel: string }> {
    await this.require(p, roomId, "read", true);
    if (!this.opts.tokens) throw new CollabError("not_found", "realtime is not configured");
    const channel = roomChannel(p.orgId, roomId);
    // A file's room follows Drive's sharing, so its feed is renewed (and asked about again) every two minutes.
    const ttlSeconds = fileIdOfRoom(roomId) ? 120 : 3600;
    const t = await this.opts.tokens.issueSubscribeToken({ orgId: p.orgId, clientId, channels: [channel], ttlSeconds });
    return { ...t, channel };
  }

  /** A subscribe-only token for the caller's own inbox channel: it only ever says "your inbox changed". */
  async issueInboxToken(p: Principal, clientId: string): Promise<{ token: string; expiresAt: number; channel: string }> {
    if (!this.opts.tokens) throw new CollabError("not_found", "realtime is not configured");
    const channel = inboxChannel(p.orgId, p.id);
    const t = await this.opts.tokens.issueSubscribeToken({ orgId: p.orgId, clientId, channels: [channel], ttlSeconds: 3600 });
    return { ...t, channel };
  }

  // Live: presence, broadcast, the document -------------------------------

  async message(p: Principal, roomId: string, raw: unknown): Promise<Reply> {
    const msg = parse(ClientMessage, raw);
    const need: Access = msg.t === "update" ? "write" : "read";
    await this.require(p, roomId, need, msg.t === "join");
    const live = await this.load(p.orgId, roomId);
    this.prune(live);
    const channel = roomChannel(p.orgId, roomId);
    switch (msg.t) {
      case "join":
      case "presence": {
        const peer: PeerPresence = { connectionId: msg.connectionId, principalId: p.id, kind: p.kind, name: p.name, presence: msg.presence, at: this.now() };
        const prior = live.presence.get(msg.connectionId);
        if (prior && prior.principalId !== p.id) throw new CollabError("forbidden", "connection belongs to someone else");
        live.presence.set(msg.connectionId, peer);
        await this.fanout(channel, { t: "presence", ...peer });
        if (msg.t === "join") {
          if (!prior) await this.emit(p, "room", "entered", this.about(p.orgId, roomId), { room: roomId });
          return { t: "joined", others: [...live.presence.values()].filter((x) => x.connectionId !== msg.connectionId), seq: live.seq };
        }
        return { t: "ok" };
      }
      case "leave": {
        const prior = live.presence.get(msg.connectionId);
        if (prior && prior.principalId === p.id) {
          live.presence.delete(msg.connectionId);
          await this.fanout(channel, { t: "left", connectionId: msg.connectionId });
          await this.emit(p, "room", "left", this.about(p.orgId, roomId), { room: roomId });
        }
        return { t: "ok" };
      }
      case "broadcast":
        await this.fanout(channel, { t: "broadcast", connectionId: msg.connectionId, principalId: p.id, event: msg.event });
        return { t: "ok" };
      case "sync": {
        let sv: Uint8Array;
        try {
          sv = fromBase64(msg.stateVector);
        } catch {
          throw new CollabError("invalid", "state vector is not base64");
        }
        let diff: Uint8Array;
        try {
          diff = Y.encodeStateAsUpdate(live.doc, sv);
        } catch {
          throw new CollabError("invalid", "malformed state vector");
        }
        return { t: "sync", update: toBase64(diff), stateVector: toBase64(Y.encodeStateVector(live.doc)), seq: live.seq };
      }
      case "update": {
        let update: Uint8Array;
        try {
          update = fromBase64(msg.update);
          Y.applyUpdate(live.doc, update, msg.connectionId);
        } catch {
          throw new CollabError("invalid", "malformed update");
        }
        await this.opts.store.appendUpdate(p.orgId, roomId, update);
        live.stored += 1;
        live.seq += 1;
        const seq = live.seq;
        await this.fanout(channel, msg.update.length <= INLINE_UPDATE_LIMIT ? { t: "update", seq, origin: msg.connectionId, update: msg.update } : { t: "update", seq, origin: msg.connectionId });
        if (live.stored >= this.compactEvery) await this.compact(p.orgId, roomId, live);
        await this.emit(p, "storage", "updated", roomUrn(p.orgId, roomId), { room: roomId, seq }, `storage:${roomId}:${Math.floor(this.now() / 60_000)}`);
        return { t: "ack", seq };
      }
    }
  }

  /** The document as JSON, for a product's server (search indexing, export) and the inspector. */
  async documentJSON(p: Principal, roomId: string): Promise<Record<string, unknown>> {
    await this.require(p, roomId, "read");
    return docJSON((await this.load(p.orgId, roomId)).doc);
  }

  /** What DevTools shows: who is here, the sequence, how much is stored, the document. */
  async inspect(p: Principal, roomId: string) {
    const { room } = await this.require(p, roomId, "read");
    const live = await this.load(p.orgId, roomId);
    this.prune(live);
    return { room, seq: live.seq, storedUpdates: live.stored, presence: [...live.presence.values()], document: docJSON(live.doc) };
  }

  // Comments and threads ---------------------------------------------------

  async createThread(p: Principal, roomId: string, input: { body: string; anchor?: string; metadata?: unknown }): Promise<ThreadView> {
    const { file } = await this.require(p, roomId, "comment");
    // On a file, a thread anchors to one of its versions (and a page of it), so it stays with that version.
    if (file && input.anchor !== undefined) {
      const a = parseFileAnchor(String(input.anchor));
      if (!a || !file.versionIds.includes(a.versionId)) throw new CollabError("invalid", "anchor a file's thread to one of its versions");
    }
    const at = this.now();
    const thread: ThreadRecord = {
      orgId: p.orgId,
      roomId,
      id: this.newId("th"),
      anchor: input.anchor === undefined ? undefined : String(input.anchor).slice(0, 256),
      metadata: parse(RoomMetadata, input.metadata ?? {}),
      resolved: false,
      subscribers: [p.id],
      unsubscribed: [],
      createdAt: at,
      createdBy: p.id,
      updatedAt: at,
    };
    await this.opts.store.putThread(thread);
    await this.emit(p, "thread", "created", this.about(p.orgId, roomId, threadUrn(p.orgId, thread.id)), { room: roomId, thread: thread.id });
    const comment = await this.writeComment(p, thread, input.body);
    return { ...thread, subscribers: (await this.opts.store.getThread(p.orgId, thread.id))!.subscribers, comments: [comment] };
  }

  async listThreads(p: Principal, roomId: string, filter: { resolved?: boolean } = {}): Promise<ThreadView[]> {
    await this.require(p, roomId, "read");
    const threads = await this.opts.store.listThreads(p.orgId, roomId);
    const out: ThreadView[] = [];
    for (const t of threads) {
      if (filter.resolved !== undefined && t.resolved !== filter.resolved) continue;
      out.push({ ...t, comments: await this.opts.store.listComments(p.orgId, t.id) });
    }
    return out;
  }

  async getThread(p: Principal, threadId: string): Promise<ThreadView> {
    const t = await this.threadFor(p, threadId, "read");
    return { ...t, comments: await this.opts.store.listComments(p.orgId, t.id) };
  }

  async addComment(p: Principal, threadId: string, body: string): Promise<CommentRecord> {
    const t = await this.threadFor(p, threadId, "comment");
    return this.writeComment(p, t, body);
  }

  async editComment(p: Principal, commentId: string, body: string): Promise<CommentRecord> {
    const c = await this.commentFor(p, commentId, "comment");
    if (c.authorId !== p.id) throw new CollabError("forbidden", "only the author edits a comment");
    if (c.deletedAt) throw new CollabError("conflict", "comment is deleted");
    const text = parse(CommentBody, body);
    const before = new Set(c.mentions);
    c.body = text;
    c.mentions = parseMentions(text);
    c.editedAt = this.now();
    await this.opts.store.putComment(c);
    const thread = (await this.opts.store.getThread(p.orgId, c.threadId))!;
    // Only people newly mentioned by the edit hear about it.
    const reached = await this.notifyThread(p, thread, c, c.mentions.filter((m) => !before.has(m)), false);
    await this.touch(p, thread, "edited", c.id, mentionLinks(reached));
    return c;
  }

  /** The author, or an owner or admin, deletes; the comment stays as a tombstone so the thread reads in order. */
  async deleteComment(p: Principal, commentId: string): Promise<void> {
    const c = await this.commentFor(p, commentId, "comment");
    const admin = p.kind === "person" && (p.role === "owner" || p.role === "admin");
    if (c.authorId !== p.id && !admin) throw new CollabError("forbidden", "only the author or an admin deletes a comment");
    if (c.deletedAt) return;
    c.body = "";
    c.mentions = [];
    c.reactions = [];
    c.deletedAt = this.now();
    await this.opts.store.putComment(c);
    await this.touch(p, (await this.opts.store.getThread(p.orgId, c.threadId))!, "deleted", c.id);
  }

  async react(p: Principal, commentId: string, emoji: string, on: boolean): Promise<CommentRecord> {
    const c = await this.commentFor(p, commentId, "comment");
    if (c.deletedAt) throw new CollabError("conflict", "comment is deleted");
    const e = parse(Emoji, emoji);
    let r = c.reactions.find((x) => x.emoji === e);
    if (on) {
      if (!r) c.reactions.push((r = { emoji: e, by: [] }));
      if (!r.by.includes(p.id)) r.by.push(p.id);
    } else if (r) {
      r.by = r.by.filter((x) => x !== p.id);
      if (r.by.length === 0) c.reactions = c.reactions.filter((x) => x !== r);
    }
    await this.opts.store.putComment(c);
    await this.fanout(roomChannel(p.orgId, c.roomId), { t: "threads", threadId: c.threadId });
    return c;
  }

  async setResolved(p: Principal, threadId: string, resolved: boolean): Promise<ThreadRecord> {
    const t = await this.threadFor(p, threadId, "comment");
    if (t.resolved === resolved) return t;
    t.resolved = resolved;
    await this.touch(p, t, resolved ? "resolved" : "reopened");
    return t;
  }

  async setSubscribed(p: Principal, threadId: string, subscribed: boolean): Promise<ThreadRecord> {
    const t = await this.threadFor(p, threadId, "read");
    t.subscribers = t.subscribers.filter((x) => x !== p.id);
    t.unsubscribed = t.unsubscribed.filter((x) => x !== p.id);
    (subscribed ? t.subscribers : t.unsubscribed).push(p.id);
    await this.opts.store.putThread(t);
    return t;
  }

  async deleteThread(p: Principal, threadId: string): Promise<void> {
    const t = await this.threadFor(p, threadId, "comment");
    const admin = p.kind === "person" && (p.role === "owner" || p.role === "admin");
    if (t.createdBy !== p.id && !admin) throw new CollabError("forbidden", "only the thread's author or an admin deletes it");
    await this.opts.store.deleteThread(p.orgId, threadId);
    await this.fanout(roomChannel(p.orgId, t.roomId), { t: "threads", threadId });
    await this.emit(p, "thread", "deleted", this.about(p.orgId, t.roomId, threadUrn(p.orgId, threadId)), { room: t.roomId, thread: threadId });
  }

  // Notifications inbox ----------------------------------------------------

  /** The principal's inbox, minus anything in a room they can no longer read. */
  async inbox(p: Principal, limit = 50): Promise<NotificationRecord[]> {
    const list = await this.opts.store.listNotifications(p.orgId, p.id, Math.min(Math.max(limit, 1), 200));
    const ids = [...new Set(list.flatMap(n=>n.roomId?[n.roomId]:[]))];
    if (!ids.length) return list;
    const store = this.opts.store;
    const rooms = store.getRooms
      ? await store.getRooms(p.orgId, ids)
      : (await Promise.all(ids.map(id=>store.getRoom(p.orgId,id)))).filter((r):r is RoomRecord=>!!r);
    const access = await this.roomVisibility(p, rooms);
    return list.filter(n=>!n.roomId || atLeast(access.get(n.roomId) ?? "none", "read"));
  }

  async unreadCount(p: Principal): Promise<number> {
    return (await this.inbox(p, 200)).filter((n) => n.readAt === undefined).length;
  }

  async markRead(p: Principal, id: string | "all"): Promise<void> {
    const at = this.now();
    const list = id === "all" ? await this.opts.store.listNotifications(p.orgId, p.id, 200) : [await this.opts.store.getNotification(p.orgId, id)];
    let changed = false;
    for (const n of list) {
      if (!n || n.recipientId !== p.id || n.readAt !== undefined) continue;
      n.readAt = at;
      await this.opts.store.putNotification(n);
      changed = true;
    }
    // The reader's other tabs and devices update their count too.
    if (changed) await this.fanout(inboxChannel(p.orgId, p.id), { t: "inbox" });
  }

  /**
   * A product's own notification (a review requested, an export ready).
   * Called by the product's server, not by a client: the caller vouches for
   * the recipient. `kind` must start with `$` so it never collides with
   * comment notifications.
   */
  async triggerNotification(input: { orgId: string; recipientId: string; kind: string; roomId?: string; data?: Record<string, string>; by?: string; id?: string }): Promise<NotificationRecord> {
    if (!/^\$[a-z][a-z0-9_.-]{0,63}$/.test(input.kind)) throw new CollabError("invalid", "custom kinds look like $review.requested");
    if (input.id !== undefined && !/^nt_[A-Za-z0-9_.-]{1,125}$/.test(input.id)) throw new CollabError("invalid", "notification ids look like nt_...");
    const data = input.data === undefined ? undefined : parse(RoomMetadata, input.data);
    // With an id the call is idempotent: asking twice for the same thing notifies once, and never marks it unread again.
    if (input.id !== undefined) {
      const prior = await this.opts.store.getNotification(input.orgId, input.id);
      if (prior) return prior;
    }
    const at = this.now();
    const n: NotificationRecord = {
      orgId: input.orgId,
      id: input.id ?? this.newId("nt"),
      recipientId: input.recipientId,
      kind: input.kind,
      roomId: input.roomId,
      activity: [{ by: input.by ?? "system", at, reason: "custom" }],
      data,
      createdAt: at,
      updatedAt: at,
    };
    await this.opts.store.putNotification(n);
    await this.fanout(inboxChannel(input.orgId, input.recipientId), { t: "inbox" });
    return n;
  }

  /**
   * A product's notification no longer asks anything (the approval was decided, lapsed, or went to someone
   * else): it is marked read and records how it ended in `data.state`. Unknown ids and ids already settled
   * are left alone, so settling is idempotent. Answers whether anything changed.
   */
  async settleNotification(input: { orgId: string; id: string; state: string }): Promise<boolean> {
    if (!/^[a-z][a-z_]{0,31}$/.test(input.state)) throw new CollabError("invalid", "a state is a short lowercase word");
    const n = await this.opts.store.getNotification(input.orgId, input.id);
    if (!n || !n.kind.startsWith("$") || n.data?.state !== undefined) return false;
    n.data = { ...(n.data ?? {}), state: input.state };
    n.readAt ??= this.now();
    await this.opts.store.putNotification(n);
    await this.fanout(inboxChannel(input.orgId, n.recipientId), { t: "inbox" });
    return true;
  }

  // Version history --------------------------------------------------------

  async createVersion(p: Principal, roomId: string, label?: string): Promise<Omit<VersionRecord, "state">> {
    await this.require(p, roomId, "write");
    const live = await this.load(p.orgId, roomId);
    const v: VersionRecord = {
      orgId: p.orgId,
      roomId,
      id: this.newId("vr"),
      createdAt: this.now(),
      createdBy: p.id,
      label: label === undefined ? undefined : label.slice(0, 120),
      state: Y.encodeStateAsUpdate(live.doc),
    };
    await this.opts.store.putVersion(v);
    await this.fanout(roomChannel(p.orgId, roomId), { t: "version", versionId: v.id });
    await this.emit(p, "version", "created", roomUrn(p.orgId, roomId), { room: roomId, version: v.id });
    const { state: _state, ...rest } = v;
    return rest;
  }

  async listVersions(p: Principal, roomId: string): Promise<Omit<VersionRecord, "state">[]> {
    await this.require(p, roomId, "read");
    return (await this.opts.store.listVersions(p.orgId, roomId)).map(({ state: _s, ...rest }) => rest);
  }

  async versionJSON(p: Principal, roomId: string, versionId: string): Promise<Record<string, unknown>> {
    await this.require(p, roomId, "read");
    const v = await this.opts.store.getVersion(p.orgId, roomId, versionId);
    if (!v) throw new CollabError("not_found", "no such version");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, v.state);
    return docJSON(doc);
  }

  /**
   * Restore is a new edit, never a rewind: the current document is changed
   * to match the version in one transaction, and that change is stored and
   * fanned out like any other, so history keeps both and restoring is undone
   * by restoring again. Top-level texts, arrays and maps are restored.
   */
  async restoreVersion(p: Principal, roomId: string, versionId: string): Promise<{ seq: number }> {
    await this.require(p, roomId, "write");
    const v = await this.opts.store.getVersion(p.orgId, roomId, versionId);
    if (!v) throw new CollabError("not_found", "no such version");
    const live = await this.load(p.orgId, roomId);
    const old = new Y.Doc();
    Y.applyUpdate(old, v.state);
    const before = Y.encodeStateVector(live.doc);
    restoreInto(live.doc, old, "restore");
    const update = Y.encodeStateAsUpdate(live.doc, before);
    await this.opts.store.appendUpdate(p.orgId, roomId, update);
    live.stored += 1;
    live.seq += 1;
    const b64 = toBase64(update);
    await this.fanout(roomChannel(p.orgId, roomId), b64.length <= INLINE_UPDATE_LIMIT ? { t: "update", seq: live.seq, origin: "restore", update: b64 } : { t: "update", seq: live.seq, origin: "restore" });
    await this.emit(p, "version", "restored", roomUrn(p.orgId, roomId), { room: roomId, version: versionId });
    return { seq: live.seq };
  }

  // Internals --------------------------------------------------------------

  private async require(p: Principal, roomId: string, need: Access, fresh = false): Promise<{ room: RoomRecord; access: Access; file?: FileGrant }> {
    if (!RoomId.safeParse(roomId).success) throw new CollabError("not_found", "no such room");
    const fileId = fileIdOfRoom(roomId);
    if (fileId) return this.requireFile(p, roomId, fileId, need, fresh);
    const room = await this.opts.store.getRoom(p.orgId, roomId);
    // A room the caller cannot read answers as missing: existence is information.
    const access = room ? accessFor(p, room) : "none";
    if (!room || access === "none") throw new CollabError("not_found", "no such room");
    if (!atLeast(access, need)) throw new CollabError("forbidden", `needs ${need} access`);
    return { room, access };
  }

  /**
   * A file's room (ADR 0073): access is Drive's, asked again on every join and every write, and reused for
   * reads only while fresh. A file the caller cannot read is a missing room; a trashed one is read only. The
   * room is made the first time someone who may read the file opens it, and its stored permissions are never
   * read: they say nobody, so nothing that reads them alone can open it either.
   */
  private async requireFile(p: Principal, roomId: string, fileId: string, need: Access, fresh: boolean): Promise<{ room: RoomRecord; access: Access; file: FileGrant }> {
    const grant = await this.fileGrant(p, fileId, fresh || need !== "read");
    if (!grant) throw new CollabError("not_found", "no such room");
    const access = fileAccess(grant);
    if (!atLeast(access, need)) throw new CollabError("forbidden", grant.trashed && need === "comment" ? "the file is in the trash" : `needs ${need} access`);
    let room = await this.opts.store.getRoom(p.orgId, roomId);
    if (!room) {
      room = {
        orgId: p.orgId,
        id: roomId,
        permissions: RoomPermissions.parse({ defaultAccess: "none", agentCeiling: "none" }),
        metadata: { kind: "file", ref: fileId },
        createdAt: this.now(),
        createdBy: p.id,
      };
      await this.opts.store.putRoom(room);
      await this.emit(p, "room", "created", fileUrnOf(fileId), { room: roomId });
    }
    return { room, access, file: grant };
  }

  /** Drive's answer for one principal and file, reused for reads for a few seconds. */
  private async fileGrant(p: Principal, fileId: string, fresh: boolean): Promise<FileGrant | null> {
    if (!this.opts.files) return null;
    if (!this.grantTtl) return this.opts.files.access({ orgId: p.orgId, id: p.id, kind: p.kind, role: p.role }, fileId);
    const k = `${p.orgId}\u0000${p.kind}\u0000${p.id}\u0000${p.role ?? ""}\u0000${fileId}`;
    const hit = this.grants.get(k);
    if (!fresh && hit && this.now() - hit.at < this.grantTtl) return hit.grant;
    const grant = await this.opts.files.access({ orgId: p.orgId, id: p.id, kind: p.kind, role: p.role }, fileId);
    if (this.grants.size > 1000) this.grants.clear();
    this.grants.set(k, { at: this.now(), grant });
    return grant;
  }

  /** Read current Files authority for this response only. A summary never
   * fills the single-file grant cache used by a later join or comment. */
  private async roomVisibility(p:Principal, rooms: RoomRecord[]) {
    const access = new Map<string, Access>();
    const ids = new Map<string,string>();
    const fallback: RoomRecord[] = [];
    const files = this.opts.files;
    for (const room of rooms) {
      if (p.orgId !== room.orgId) continue;
      const id = fileIdOfRoom(room.id);
      if (!id) access.set(room.id,accessFor(p,room));
      else if (p.kind === "person" && files?.accessPage) ids.set(id,room.id);
      else fallback.push(room);
    }
    for (let start=0;start<fallback.length;start+=6) {
      await Promise.all(fallback.slice(start,start+6).map(async room => {
        access.set(room.id, await this.accessOn(p,room));
      }));
    }
    if (ids.size && files?.accessPage) {
      const all = [...ids.keys()];
      for (let start = 0; start < all.length; start += 200) {
        const page = all.slice(start,start+200);
        const requested = new Set(page);
        const summaries = await files.accessPage(p,page).catch(()=>[]);
        for (const grant of summaries) {
          const room = ids.get(grant.id);
          if (room && requested.has(grant.id)) access.set(room,fileAccess(grant));
        }
      }
    }
    return access;
  }

  /** The caller's access on a room it already has: Drive's for a file room, the room's own otherwise. */
  private async accessOn(p: Principal, room: RoomRecord): Promise<Access> {
    const fileId = fileIdOfRoom(room.id);
    if (!fileId) return accessFor(p, room);
    if (p.orgId !== room.orgId) return "none";
    const grant = await this.fileGrant(p, fileId, false).catch(() => null);
    return grant ? fileAccess(grant) : "none";
  }

  /** What a room's events are about: a file room's are about the file, so the Graph puts the discussion on it. */
  private about(orgId: string, roomId: string, otherwise = roomUrn(orgId, roomId)): string {
    const fileId = fileIdOfRoom(roomId);
    return fileId ? fileUrnOf(fileId) : otherwise;
  }

  private async requireManager(p: Principal, roomId: string): Promise<RoomRecord> {
    if (fileIdOfRoom(roomId)) {
      await this.require(p, roomId, "read");
      throw new CollabError("forbidden", "a file's room follows the file's sharing");
    }
    const { room } = await this.require(p, roomId, "read");
    const admin = p.kind === "person" && (p.role === "owner" || p.role === "admin");
    if (!admin && !(p.kind === "person" && room.createdBy === p.id)) throw new CollabError("forbidden", "only the room's creator or an admin changes it");
    return room;
  }

  private async threadFor(p: Principal, threadId: string, need: Access): Promise<ThreadRecord> {
    const t = await this.opts.store.getThread(p.orgId, threadId);
    if (!t) throw new CollabError("not_found", "no such thread");
    try {
      await this.require(p, t.roomId, need);
    } catch (e) {
      if (e instanceof CollabError && e.code === "not_found") throw new CollabError("not_found", "no such thread");
      throw e;
    }
    return t;
  }

  private async commentFor(p: Principal, commentId: string, need: Access): Promise<CommentRecord> {
    const c = await this.opts.store.getComment(p.orgId, commentId);
    if (!c) throw new CollabError("not_found", "no such comment");
    await this.threadFor(p, c.threadId, need);
    return c;
  }

  private async writeComment(p: Principal, thread: ThreadRecord, body: string): Promise<CommentRecord> {
    const text = parse(CommentBody, body);
    const c: CommentRecord = {
      orgId: p.orgId,
      roomId: thread.roomId,
      threadId: thread.id,
      id: this.newId("cm"),
      authorId: p.id,
      authorKind: p.kind,
      authorName: p.name,
      body: text,
      mentions: parseMentions(text),
      reactions: [],
      createdAt: this.now(),
    };
    await this.opts.store.putComment(c);
    const reached = await this.notifyThread(p, thread, c, c.mentions, true);
    const links = mentionLinks(reached);
    await this.emit(p, "comment", "created", this.about(p.orgId, thread.roomId, threadUrn(p.orgId, thread.id)), { room: thread.roomId, thread: thread.id, comment: c.id, mentions: c.mentions.length, ...(links.length ? { links } : {}) });
    await this.fanout(roomChannel(p.orgId, thread.roomId), { t: "threads", threadId: thread.id });
    return c;
  }

  /**
   * Who hears about a comment: everyone it mentions who can read the room,
   * then (for a new comment) every subscriber. The author never; anyone who
   * unsubscribed never. One notification per (recipient, thread), updated
   * with each activity and marked unread again.
   */
  private async notifyThread(p: Principal, thread: ThreadRecord, c: CommentRecord, mentioned: string[], replies: boolean): Promise<string[]> {
    const room = await this.opts.store.getRoom(p.orgId, thread.roomId);
    if (!room) return [];
    const reasons = new Map<string, "mention" | "reply">();
    for (const id of mentioned) {
      if (id === p.id || thread.unsubscribed.includes(id)) continue;
      // Mentions name a principal of the same workspace; kind is unknown here, so check as a person and as an agent.
      const reach = await this.mayRead(p.orgId, id, room);
      if (reach) reasons.set(id, "mention");
    }
    if (replies) for (const id of thread.subscribers) if (id !== p.id && !reasons.has(id)) reasons.set(id, "reply");
    const at = this.now();
    for (const [recipient, reason] of reasons) {
      const nid = `nt_${thread.id}_${recipient}`.slice(0, 128);
      const prior = await this.opts.store.getNotification(p.orgId, nid);
      const n: NotificationRecord = prior ?? { orgId: p.orgId, id: nid, recipientId: recipient, kind: "thread", roomId: thread.roomId, threadId: thread.id, activity: [], createdAt: at, updatedAt: at };
      n.activity = [...n.activity, { commentId: c.id, by: p.id, at, reason }].slice(-20);
      n.updatedAt = at;
      n.readAt = undefined;
      await this.opts.store.putNotification(n);
      await this.fanout(inboxChannel(p.orgId, recipient), { t: "inbox" });
      await this.emit(p, "notification", "created", this.about(p.orgId, thread.roomId, threadUrn(p.orgId, thread.id)), { room: thread.roomId, thread: thread.id, recipient, reason }, `notification:${nid}:${c.id}`);
    }
    // Writing in a thread, or being mentioned in it, subscribes you (unless you opted out).
    const join = [p.id, ...[...reasons.entries()].filter(([, r]) => r === "mention").map(([id]) => id)];
    let changed = false;
    for (const id of join) {
      if (!thread.subscribers.includes(id) && !thread.unsubscribed.includes(id)) {
        thread.subscribers.push(id);
        changed = true;
      }
    }
    thread.updatedAt = at;
    if (changed || replies) await this.opts.store.putThread(thread);
    return [...reasons.entries()].filter(([, r]) => r === "mention").map(([id]) => id);
  }

  private async touch(p: Principal, t: ThreadRecord, verb: string, commentId?: string, links: MentionLink[] = []) {
    t.updatedAt = this.now();
    await this.opts.store.putThread(t);
    await this.fanout(roomChannel(p.orgId, t.roomId), { t: "threads", threadId: t.id });
    const entity = commentId ? "comment" : "thread";
    await this.emit(p, entity, verb, this.about(p.orgId, t.roomId, threadUrn(p.orgId, t.id)), { room: t.roomId, thread: t.id, ...(commentId ? { comment: commentId } : {}), ...(links.length ? { links } : {}) });
  }

  /**
   * Whether a mentioned id reads the room. On a file, Drive answers for the id as a member or an agent: a
   * resident (`res_`) is not a Drive principal, so a file's mention reaches it only through its agent.
   */
  private async mayRead(orgId: string, id: string, room: RoomRecord): Promise<boolean> {
    const kind = id.startsWith("agt_") ? "agent" : "person";
    if (!fileIdOfRoom(room.id)) return atLeast(accessFor({ orgId, id, kind }, room), "read");
    if (id.startsWith("res_")) return false;
    return atLeast(await this.accessOn({ orgId, id, kind, ...(kind === "person" ? { role: "member" as const } : {}) }, room), "read");
  }

  private load(orgId: string, roomId: string): Promise<LiveRoom> {
    const k = key(orgId, roomId);
    let live = this.live.get(k);
    if (!live) {
      live = (async () => {
        const doc = new Y.Doc();
        const updates = await this.opts.store.loadUpdates(orgId, roomId);
        doc.transact(() => {
          for (const u of updates) Y.applyUpdate(doc, u);
        });
        return { doc, seq: 0, stored: updates.length, presence: new Map() };
      })();
      this.live.set(k, live);
      live.catch(() => this.live.delete(k));
    }
    return live;
  }

  private async compact(orgId: string, roomId: string, live: LiveRoom) {
    await this.opts.store.replaceUpdates(orgId, roomId, Y.encodeStateAsUpdate(live.doc));
    live.stored = 1;
  }

  private prune(live: LiveRoom) {
    const cutoff = this.now() - this.ttl;
    for (const [id, peer] of live.presence) if (peer.at < cutoff) live.presence.delete(id);
  }

  private async fanout(channel: string, msg: ServerMessage) {
    if (!this.opts.realtime) return;
    try {
      await this.opts.realtime.publish(channel, "collab", msg);
    } catch (err) {
      this.opts.onError?.("fanout", err);
    }
  }

  private async emit(p: Principal, entity: string, verb: string, subject: string, data: Record<string, unknown>, idempotencykey?: string) {
    if (!this.opts.events) return;
    try {
      const e = createEvent({
        source: "adm://collab",
        type: `com.admetos.collab.${entity}.${verb}`,
        orgid: p.orgId,
        actortype: p.kind === "agent" ? "agent" : "user",
        actorid: p.id,
        subject,
        data,
        ...(idempotencykey ? { idempotencykey } : {}),
      });
      await this.opts.events.publish([e]);
    } catch (err) {
      this.opts.onError?.("event", err);
    }
  }
}

interface MentionLink {
  rel: "mentions";
  urn: string;
  is: "agent";
}

/**
 * How a comment addresses an agent: the event links `mentions` to the agent's URN (ADR 0054 decision 5),
 * which is what wakes an always-on agent. Only principals the comment actually reached (they can read the
 * room) are linked, at most 20 (MAX_LINKS).
 */
function mentionLinks(reached: string[]): MentionLink[] {
  const out: MentionLink[] = [];
  for (const id of reached) {
    const urn = principalUrn(id);
    if (urn) out.push({ rel: "mentions", urn, is: "agent" });
  }
  return out.slice(0, 20);
}

export function threadUrn(orgId: string, threadId: string): string {
  return `urn:admetos:collab:thread:${orgId}.${threadId}`;
}

/** Reading a file reaches its room to comment; a trashed file's room is read only. Nobody edits a file through its room. */
function fileAccess(g: Pick<FileGrant, "role" | "trashed">): Access {
  return g.trashed || g.role==="viewer" ? "read" : "comment";
}

function key(orgId: string, roomId: string) {
  return `${orgId}\u0000${roomId}`;
}

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } } }, v: unknown): T {
  const r = schema.safeParse(v);
  if (!r.success) throw new CollabError("invalid", r.error.issues[0]?.message ?? "invalid input");
  return r.data;
}
