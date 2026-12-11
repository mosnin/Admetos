import { z } from "zod";
import { residentUrn } from "@admetos/contracts";

/** The audience a token for the collab service names (`urn:admetos:collab`). */
export const COLLAB_AUDIENCE = "urn:admetos:collab";

/**
 * Rooms are org-scoped: a room lives in one Admetos workspace (`orgId`) and
 * its id is unique only inside that workspace. Every check starts by
 * refusing a principal from another org, whatever the room's settings say.
 */
export const ROOM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const RoomId = z.string().regex(ROOM_ID_PATTERN);

/**
 * Four levels, each including the one before: `read` sees the document,
 * presence and threads; `comment` may also write threads and comments (a
 * reviewer); `write` may also change the document and take versions.
 */
export type Access = "none" | "read" | "comment" | "write";
export const Access = z.enum(["none", "read", "comment", "write"]);

const ORDER: Record<Access, number> = { none: 0, read: 1, comment: 2, write: 3 };
export function atLeast(have: Access, need: Access): boolean {
  return ORDER[have] >= ORDER[need];
}
function max(a: Access, b: Access): Access {
  return ORDER[a] >= ORDER[b] ? a : b;
}

/**
 * Who is asking. Built by the caller from a verified Admetos token (person
 * or agent), never from anything the client sends: `orgId` is the token's
 * org, `teams` its `org.teams`, `role` its `org.role`.
 */
export interface Principal {
  orgId: string;
  /** `usr_…` for a person, `agt_…` for an agent. */
  id: string;
  kind: "person" | "agent";
  role?: "owner" | "admin" | "member" | undefined;
  teams?: readonly string[] | undefined;
  /** Shown to others in presence and on comments. */
  name?: string | undefined;
}

export const RoomPermissions = z.object({
  /** What every member of the workspace gets. */
  defaultAccess: Access.default("write"),
  /** Per team id (Admetos teams, ADR 0042). */
  teams: z.record(z.string(), Access).default({}),
  /** Per principal id; overrides team and default access, up or down. */
  principals: z.record(z.string(), Access).default({}),
  /** Agents get at most this, whatever else says. Default comment: an agent edits a document only where a person let it. */
  agentCeiling: Access.default("comment"),
});
export type RoomPermissions = z.infer<typeof RoomPermissions>;

export interface RoomRecord {
  orgId: string;
  id: string;
  permissions: RoomPermissions;
  /** Free-form labels a product sets (a focus URN, a title); never secrets. */
  metadata: Record<string, string>;
  createdAt: number;
  createdBy: string;
}

export const RoomMetadata = z.record(z.string().max(64), z.string().max(512)).refine((m) => Object.keys(m).length <= 32, "at most 32 metadata keys");

/**
 * The one access rule. Order: another org gets nothing; owners and admins
 * get write (they can reach the room's settings anyway); an explicit grant
 * for the principal wins; otherwise the best of the default and their
 * teams. Agents are then capped by `agentCeiling`.
 */
export function accessFor(p: Principal, room: Pick<RoomRecord, "orgId" | "permissions">): Access {
  if (p.orgId !== room.orgId) return "none";
  const perms = room.permissions;
  let access: Access;
  const explicit = perms.principals[p.id];
  if (p.kind === "person" && (p.role === "owner" || p.role === "admin")) access = "write";
  else if (explicit !== undefined) access = explicit;
  else {
    access = perms.defaultAccess;
    for (const t of p.teams ?? []) {
      const ta = perms.teams[t];
      if (ta) access = max(access, ta);
    }
  }
  if (p.kind === "agent") access = ORDER[access] <= ORDER[perms.agentCeiling] ? access : perms.agentCeiling;
  return access;
}

/** The realtime channel a room fans out on (`org:<org>:collab:<room>`, ADR 0007 naming). */
export function roomChannel(orgId: string, roomId: string): string {
  return `org:${orgId}:collab:${roomId}`;
}

/**
 * The channel a principal's inbox nudges on (`org:<org>:collab:inbox:<hex of the id>`). The id is hex-encoded
 * because channel names are lowercase; an id over 90 characters is cut, so two such ids could share a channel.
 * The channel only says "your inbox changed": the reader then fetches its own inbox, so sharing one leaks timing at most.
 */
export function inboxChannel(orgId: string, principalId: string): string {
  const hex = [...new TextEncoder().encode(principalId)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 180);
  return `org:${orgId}:collab:inbox:${hex}`;
}

/** The URN other products use to name a room (`urn:admetos:collab:room:<org>.<id>`). */
export function roomUrn(orgId: string, roomId: string): string {
  return `urn:admetos:collab:room:${orgId}.${roomId}`;
}

/**
 * The URN an agent is addressed by: a Govern agent (`agt_…`) as `urn:admetos:govern:agent:<id>`, an
 * always-on agent (`res_…`) as its resident URN. People have no URN here: they hear through the inbox.
 */
export function principalUrn(id: string): string | null {
  if (/^agt_[A-Za-z0-9_-]{1,120}$/.test(id)) return `urn:admetos:govern:agent:${id}`;
  if (/^res_[0-9a-z]{26}$/.test(id)) return residentUrn(id);
  return null;
}
