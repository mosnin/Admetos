import { z } from "zod";

/**
 * The wire protocol. A client sends `ClientMessage`s to the room (over HTTP
 * to the room's Durable Object, or in process) and receives the reply; it
 * hears everyone else through `ServerMessage`s fanned out on the room's
 * realtime channel. Binary Yjs data travels as base64.
 *
 * The channel carries operations (unlike ADR 0007's event summaries), but
 * the store stays the truth: every fanned-out document update carries the
 * room's sequence number, and a client that sees a gap, or an update too
 * large to inline, resyncs from the store by state vector.
 */

/** Presence is small, flat JSON a product defines (a cursor, a selection). */
export const Presence = z.record(z.string().max(64), z.unknown()).refine((p) => JSON.stringify(p).length <= 2048, "presence is at most 2 KB");
export type Presence = Record<string, unknown>;

const ConnectionId = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/);
const B64 = z.string().max(4 * 1024 * 1024);

export const ClientMessage = z.discriminatedUnion("t", [
  z.object({ t: z.literal("join"), connectionId: ConnectionId, presence: Presence.default({}) }),
  z.object({ t: z.literal("leave"), connectionId: ConnectionId }),
  z.object({ t: z.literal("presence"), connectionId: ConnectionId, presence: Presence }),
  z.object({ t: z.literal("broadcast"), connectionId: ConnectionId, event: z.unknown().refine((e) => JSON.stringify(e ?? null).length <= 4096, "broadcast events are at most 4 KB") }),
  z.object({ t: z.literal("sync"), stateVector: B64 }),
  z.object({ t: z.literal("update"), connectionId: ConnectionId, update: B64 }),
]);
export type ClientMessage = z.input<typeof ClientMessage>;

export interface PeerPresence {
  connectionId: string;
  principalId: string;
  kind: "person" | "agent";
  name?: string | undefined;
  presence: Presence;
  at: number;
}

export type ServerMessage =
  | ({ t: "presence" } & PeerPresence)
  | { t: "left"; connectionId: string }
  | { t: "broadcast"; connectionId: string; principalId: string; event: unknown }
  /** `update` absent: too large to inline, resync. */
  | { t: "update"; seq: number; origin: string; update?: string }
  | { t: "threads"; threadId: string }
  | { t: "version"; versionId: string };

export type Reply =
  | { t: "joined"; others: PeerPresence[]; seq: number }
  | { t: "sync"; update: string; stateVector: string; seq: number }
  | { t: "ack"; seq: number }
  | { t: "ok" };

/** Updates larger than this are announced without their bytes. Ably caps a message at 64 KB. */
export const INLINE_UPDATE_LIMIT = 48 * 1024;

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** `@[Name](id)`: the mention token Operate and the other products already use. */
const MENTION = /@\[([^\]\n]{1,100})\]\(([A-Za-z0-9_:.-]{1,128})\)/g;
export function parseMentions(body: string): string[] {
  const ids = new Set<string>();
  for (const m of body.matchAll(MENTION)) ids.add(m[2]!);
  return [...ids];
}
export function mentionToken(name: string, id: string): string {
  return `@[${name.replace(/[\]\n]/g, " ").slice(0, 100)}](${id})`;
}

export const CommentBody = z.string().trim().min(1).max(10_000);
export const Emoji = z.string().min(1).max(32);
