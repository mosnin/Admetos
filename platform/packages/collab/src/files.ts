import type { DriveRoomAccess, DriveRoomCaller, DriveResult } from "@admetos/contracts";

/**
 * A Drive file's room (ADR 0073): the comments and presence on one file. Its id is derived from the file's
 * id, so the room for a file is found without a lookup and no other room can claim it. Access is never the
 * room's: whoever may read the file reads the room, and the service asks Drive (`FileRoomAuthority`).
 *
 * Room ids are lowercase and Drive ids are not, so the id carries the letters in lowercase and a hex mask of
 * which ones were capitals, four letters to a digit: `fil_aBcD…` is `file-abcd…-<mask>`. The mapping is one to
 * one both ways (`fileIdOfRoom` refuses any id `fileRoomId` would not make). Nothing here imports the service,
 * so a browser bundle can use it.
 */

const FILE_ID = /^fil_([A-Za-z0-9]{16,40})$/;
const FILE_ROOM = /^file-([a-z0-9]{16,40})-([0-9a-f]{4,10})$/;

/** The room for a Drive file (`fil_…`), or null for anything that is not a file id. */
export function fileRoomId(fileId: string): string | null {
  const m = FILE_ID.exec(fileId);
  if (!m) return null;
  const rest = m[1]!;
  let mask = "";
  for (let i = 0; i < rest.length; i += 4) {
    let nibble = 0;
    for (let j = 0; j < 4 && i + j < rest.length; j++) if (/[A-Z]/.test(rest[i + j]!)) nibble |= 1 << j;
    mask += nibble.toString(16);
  }
  return `file-${rest.toLowerCase()}-${mask}`;
}

/** The Drive file a room id names, or null when the room is not a file's. */
export function fileIdOfRoom(roomId: string): string | null {
  const m = FILE_ROOM.exec(roomId);
  if (!m) return null;
  const lower = m[1]!;
  const mask = m[2]!;
  if (mask.length !== Math.ceil(lower.length / 4)) return null;
  let out = "";
  for (let i = 0; i < lower.length; i++) {
    const bit = (parseInt(mask[i >> 2]!, 16) >> (i & 3)) & 1;
    const c = lower[i]!;
    if (bit && !/[a-z]/.test(c)) return null;
    out += bit ? c.toUpperCase() : c;
  }
  // Bits past the last letter would make a second name for the same file.
  const tail = lower.length % 4;
  if (tail && parseInt(mask[mask.length - 1]!, 16) >> tail) return null;
  return `fil_${out}`;
}

/** Whether a room id is reserved for a file. Such a room is never made by hand. */
export function isFileRoom(roomId: string): boolean {
  return fileIdOfRoom(roomId) !== null;
}

/** The file's URN (`urn:admetos:drive:file:<id>`): what a file room's events are about. */
export function fileUrnOf(fileId: string): string {
  return `urn:admetos:drive:file:${fileId}`;
}

const VERSION_ID = /^ver_[A-Za-z0-9]{16,40}$/;
const ANCHOR = /^version:(ver_[A-Za-z0-9]{16,40})(?:\/page:([1-9][0-9]{0,5}))?$/;

/** A thread's anchor on a file: one version, and optionally one page of it (a PDF). */
export function fileAnchor(versionId: string, page?: number): string {
  if (!VERSION_ID.test(versionId)) throw new Error("not a version id");
  if (page === undefined) return `version:${versionId}`;
  if (!Number.isInteger(page) || page < 1 || page > 999_999) throw new Error("a page is a whole number from 1");
  return `version:${versionId}/page:${page}`;
}

/** The version (and page) an anchor names, or null when it is not a file anchor. */
export function parseFileAnchor(anchor: string): { versionId: string; page?: number } | null {
  const m = ANCHOR.exec(anchor);
  if (!m) return null;
  return m[2] === undefined ? { versionId: m[1]! } : { versionId: m[1]!, page: Number(m[2]) };
}

/** What Drive says a principal may do with a file, as the room needs it. */
export interface FileGrant {
  role: "viewer" | "commenter" | "editor" | "manager";
  /** A trashed file's room is read only: nobody posts until it is restored. Drive answers the same for a file in an archive. */
  trashed: boolean;
  /** The file's versions, so a thread can anchor to one of them. */
  versionIds: readonly string[];
}

/** Who a file room's caller is, as Drive takes it. */
export interface FileRoomPrincipal {
  orgId: string;
  id: string;
  kind: "person" | "agent";
  role?: "owner" | "admin" | "member" | undefined;
}

/**
 * Drive's answer for a file room. Null when the file is gone or the principal cannot read it, which the room
 * answers as missing. A failure to ask throws: the room refuses rather than guess.
 */
export interface FileRoomAuthority {
  access(p: FileRoomPrincipal, fileId: string): Promise<FileGrant | null>;
}

/** Drive's `DriveStore.roomAccess` (a service binding), as the room asks it. */
export interface DriveRoomBinding {
  roomAccess(caller: DriveRoomCaller, fileId: string): Promise<DriveResult<DriveRoomAccess>>;
}

/** The authority over Drive's service binding. Agents are asked as themselves, never as the person who mentioned them. */
export function driveFileRooms(drive: DriveRoomBinding): FileRoomAuthority {
  return {
    async access(p, fileId) {
      const caller: DriveRoomCaller = p.kind === "agent" ? { kind: "agent", orgId: p.orgId, agentId: p.id } : { kind: "person", orgId: p.orgId, userId: p.id, role: p.role ?? "member" };
      const r = await drive.roomAccess(caller, fileId);
      if (r.ok) return { role: r.value.role, trashed: r.value.trashed, versionIds: r.value.versionIds };
      if (r.code === "not_found" || r.code === "blocked" || r.code === "forbidden") return null;
      throw new Error(`drive: ${r.code}`);
    },
  };
}
