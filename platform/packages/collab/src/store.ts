import type { RoomRecord } from "./rooms.js";

export interface Reaction {
  emoji: string;
  by: string[];
}

export interface CommentRecord {
  orgId: string;
  roomId: string;
  threadId: string;
  id: string;
  authorId: string;
  authorKind: "person" | "agent";
  authorName?: string | undefined;
  /** Plain text with `@[Name](id)` mention tokens. Empty once deleted. */
  body: string;
  mentions: string[];
  reactions: Reaction[];
  createdAt: number;
  editedAt?: number | undefined;
  deletedAt?: number | undefined;
}

export interface ThreadRecord {
  orgId: string;
  roomId: string;
  id: string;
  /** Where in the room the thread is anchored (a block id, a cell); opaque to collab. */
  anchor?: string | undefined;
  metadata: Record<string, string>;
  resolved: boolean;
  /** Principals notified on every new comment, plus anyone who wrote or was mentioned. */
  subscribers: string[];
  /** Principals who unsubscribed; they are never re-added by writing or being mentioned. */
  unsubscribed: string[];
  createdAt: number;
  createdBy: string;
  updatedAt: number;
}

export interface NotificationRecord {
  orgId: string;
  id: string;
  recipientId: string;
  /** `thread` for comment activity, anything else for a product's custom notification (`$kind`). */
  kind: string;
  roomId?: string | undefined;
  threadId?: string | undefined;
  /** Ids only; the inbox renders them by reading the thread, which re-applies access. */
  activity: { commentId?: string | undefined; by: string; at: number; reason: "mention" | "reply" | "custom" }[];
  /** Custom notifications only: small, non-secret data the product renders. */
  data?: Record<string, string> | undefined;
  createdAt: number;
  updatedAt: number;
  readAt?: number | undefined;
}

export interface VersionRecord {
  orgId: string;
  roomId: string;
  id: string;
  createdAt: number;
  createdBy: string;
  /** A one-line label a person wrote, optional. */
  label?: string | undefined;
  /** The full document at that moment, as one Yjs update. */
  state: Uint8Array;
}

/**
 * Persistence port. Everything a room has, keyed by (org, room). The memory
 * adapter below and the D1 adapter (`./cloudflare`) satisfy the same
 * contract; `test/store.contract.ts` runs both through it.
 */
export interface CollabStore {
  getRoom(orgId: string, roomId: string): Promise<RoomRecord | null>;
  getRooms?(orgId: string, roomIds: string[]): Promise<RoomRecord[]>;
  putRoom(room: RoomRecord): Promise<void>;
  listRooms(orgId: string): Promise<RoomRecord[]>;
  /** Removes the room and everything in it. */
  deleteRoom(orgId: string, roomId: string): Promise<void>;

  /** Every stored update of the room's document, in order. */
  loadUpdates(orgId: string, roomId: string): Promise<Uint8Array[]>;
  appendUpdate(orgId: string, roomId: string, update: Uint8Array): Promise<void>;
  /** Compaction: replace every stored update with one merged update. */
  replaceUpdates(orgId: string, roomId: string, merged: Uint8Array): Promise<void>;

  getThread(orgId: string, threadId: string): Promise<ThreadRecord | null>;
  putThread(t: ThreadRecord): Promise<void>;
  listThreads(orgId: string, roomId: string): Promise<ThreadRecord[]>;
  deleteThread(orgId: string, threadId: string): Promise<void>;
  getComment(orgId: string, commentId: string): Promise<CommentRecord | null>;
  putComment(c: CommentRecord): Promise<void>;
  listComments(orgId: string, threadId: string): Promise<CommentRecord[]>;

  getNotification(orgId: string, id: string): Promise<NotificationRecord | null>;
  putNotification(n: NotificationRecord): Promise<void>;
  /** Newest first. */
  listNotifications(orgId: string, recipientId: string, limit: number): Promise<NotificationRecord[]>;

  putVersion(v: VersionRecord): Promise<void>;
  getVersion(orgId: string, roomId: string, id: string): Promise<VersionRecord | null>;
  /** Newest first, without `state` filled beyond what the adapter keeps cheaply. */
  listVersions(orgId: string, roomId: string): Promise<VersionRecord[]>;
}

const k = (...parts: string[]) => parts.join("\u0000");

/** In-memory store: tests and vendor-free installs (`ADR 0007`'s memory adapter, for collab). */
export function memoryStore(): CollabStore {
  const rooms = new Map<string, RoomRecord>();
  const updates = new Map<string, Uint8Array[]>();
  const threads = new Map<string, ThreadRecord>();
  const comments = new Map<string, CommentRecord>();
  const notifications = new Map<string, NotificationRecord>();
  const versions = new Map<string, VersionRecord>();
  const clone = <T>(v: T): T => structuredClone(v);
  return {
    async getRoom(o, r) {
      const v = rooms.get(k(o, r));
      return v ? clone(v) : null;
    },
    async getRooms(o, ids) {
      return ids.flatMap(id => {
        const v = rooms.get(k(o,id));
        return v ? [clone(v)] : [];
      });
    },
    async putRoom(room) {
      rooms.set(k(room.orgId, room.id), clone(room));
    },
    async listRooms(o) {
      return [...rooms.values()].filter((r) => r.orgId === o).map(clone);
    },
    async deleteRoom(o, r) {
      rooms.delete(k(o, r));
      updates.delete(k(o, r));
      for (const [key, t] of threads) if (t.orgId === o && t.roomId === r) threads.delete(key);
      for (const [key, c] of comments) if (c.orgId === o && c.roomId === r) comments.delete(key);
      for (const [key, v] of versions) if (v.orgId === o && v.roomId === r) versions.delete(key);
      for (const [key, n] of notifications) if (n.orgId === o && n.roomId === r) notifications.delete(key);
    },
    async loadUpdates(o, r) {
      return (updates.get(k(o, r)) ?? []).map((u) => u.slice());
    },
    async appendUpdate(o, r, u) {
      const list = updates.get(k(o, r)) ?? [];
      list.push(u.slice());
      updates.set(k(o, r), list);
    },
    async replaceUpdates(o, r, merged) {
      updates.set(k(o, r), [merged.slice()]);
    },
    async getThread(o, id) {
      const v = threads.get(k(o, id));
      return v ? clone(v) : null;
    },
    async putThread(t) {
      threads.set(k(t.orgId, t.id), clone(t));
    },
    async listThreads(o, r) {
      return [...threads.values()].filter((t) => t.orgId === o && t.roomId === r).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map(clone);
    },
    async deleteThread(o, id) {
      threads.delete(k(o, id));
      for (const [key, c] of comments) if (c.orgId === o && c.threadId === id) comments.delete(key);
    },
    async getComment(o, id) {
      const v = comments.get(k(o, id));
      return v ? clone(v) : null;
    },
    async putComment(c) {
      comments.set(k(c.orgId, c.id), clone(c));
    },
    async listComments(o, threadId) {
      return [...comments.values()].filter((c) => c.orgId === o && c.threadId === threadId).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map(clone);
    },
    async getNotification(o, id) {
      const v = notifications.get(k(o, id));
      return v ? clone(v) : null;
    },
    async putNotification(n) {
      notifications.set(k(n.orgId, n.id), clone(n));
    },
    async listNotifications(o, recipient, limit) {
      return [...notifications.values()]
        .filter((n) => n.orgId === o && n.recipientId === recipient)
        .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id))
        .slice(0, limit)
        .map(clone);
    },
    async putVersion(v) {
      versions.set(k(v.orgId, v.roomId, v.id), clone(v));
    },
    async getVersion(o, r, id) {
      const v = versions.get(k(o, r, id));
      return v ? clone(v) : null;
    },
    async listVersions(o, r) {
      return [...versions.values()].filter((v) => v.orgId === o && v.roomId === r).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id)).map(clone);
    },
  };
}
