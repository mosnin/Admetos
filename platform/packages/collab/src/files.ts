import type { DriveRoomAuthority, DriveRoomCaller, DriveRoomSummary } from "@admetos/contracts";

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
/** Regions use ten-thousandths of the displayed page or rotated image.
 * A target carries coordinates only, never selected content or a URL. */
export type FileRegion = { x: number; y: number; width: number; height: number; rotation: 0 | 90 | 180 | 270 };
export type FilePosition = {
  page?: number;
  /** A native slide and a converted page can put the same text in different places. */
  surface?: "slide";
  region?: FileRegion;
  timeMs?: number;
  cell?: { tab: number; row: number; column: number };
  paragraph?: number;
  /** Half-open UTF-16 offsets in the source, with one leading BOM omitted and LF newlines. */
  source?: { from: number; to: number };
};
export type ParsedFileAnchor = FilePosition & { versionId: string };
function bounded(n: number, min: number, max: number) {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new RangeError("Invalid file location");
  return n;
}
/** Keep accepting the original page-only overload. A location is scoped
 * to a single revision. For sheets, tab, row and column start at zero. */
export function fileAnchor(versionId: string, at?: number | FilePosition): string {
  if (!VERSION_ID.test(versionId)) throw new Error("not a version id");
  const p = typeof at === "number" ? { page: at } : (at ?? {});
  const { page, region, timeMs, cell, paragraph, source } = p;
  if ([timeMs, cell, paragraph, source, region ?? page].filter((x) => x !== undefined).length > 1) throw new Error("Choose a single location");
  let out = `version:${versionId}`;
  if (p.surface !== undefined && (p.surface !== "slide" || page === undefined || (region && region.rotation !== 0)))
    throw new Error("Invalid slide location");
  if (page !== undefined) out += (p.surface === "slide" ? "/slide:" : "/page:") + bounded(page, 1, 999999);
  if (region) {
    const { x, y, width, height, rotation } = region;
    bounded(x, 0, 9999);
    bounded(y, 0, 9999);
    bounded(width, 1, 10000 - x);
    bounded(height, 1, 10000 - y);
    if (![0, 90, 180, 270].includes(rotation)) throw new Error("Invalid orientation");
    out += "/region:" + [x, y, width, height, rotation].join(",");
  }
  if (timeMs !== undefined) out += "/time:" + bounded(timeMs, 0, 604800000);
  if (source) {
    const from = bounded(source.from, 0, 4 * 1024 * 1024 - 1);
    out += "/source:" + from + "," + bounded(source.to, from + 1, Math.min(from + 65536, 4 * 1024 * 1024));
  }
  if (paragraph !== undefined) out += "/paragraph:" + bounded(paragraph, 1, 999999);
  if (cell) out += "/cell:" + [bounded(cell.tab, 0, 9999), bounded(cell.row, 0, 1048575), bounded(cell.column, 0, 16383)].join(",");
  return out;
}

/** Canonical encodings only. Validate the whole target before using it
 * for a jump, playing media or storing it on a thread. */
export function parseFileAnchor(anchor: string): ParsedFileAnchor | null {
  if (typeof anchor !== "string" || anchor.length > 160) return null;
  const result = /^version:(ver_[A-Za-z0-9]{16,40})(?:\/(page|slide):(\d+))?(?:\/(region|time|cell|paragraph|source):([\d,]+))?$/.exec(anchor);
  if (!result) return null;
  const versionId = result[1]!;
  const at: ParsedFileAnchor = { versionId };
  if (result[2] === "slide") at.surface = "slide";
  if (result[3]) at.page = Number(result[3]);
  const [x, y, w, h, angle] = (result[5] ?? "").split(",").map(Number);
  if (result[4] === "region") at.region = { x: x!, y: y!, width: w!, height: h!, rotation: angle as FileRegion["rotation"] };
  if (result[4] === "time") at.timeMs = x;
  if (result[4] === "cell") at.cell = { tab: x!, row: y!, column: w! };
  if (result[4] === "paragraph") at.paragraph = x;
  if (result[4] === "source") at.source = { from: x!, to: y! };
  try {
    return fileAnchor(versionId, at) === anchor ? at : null;
  } catch {
    return null;
  }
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
  /** A read-only view for list/inbox rendering. Never used to join or write. */
  accessPage?(p: FileRoomPrincipal, fileIds: string[]): Promise<DriveRoomSummary[]>;
}

/** Drive's `DriveStore.roomAccess` (a service binding), as the room asks it. */
export type DriveRoomBinding = DriveRoomAuthority;

/** The authority over Drive's service binding. Agents are asked as themselves, never as the person who mentioned them. */
export function driveFileRooms(drive: DriveRoomBinding): FileRoomAuthority {
  return {
    ...(drive.roomAccessPage ? {
      async accessPage(p: FileRoomPrincipal, fileIds: string[]) {
        if (p.kind !== "person") return [];
        const r = await drive.roomAccessPage!({kind:"person",orgId:p.orgId,userId:p.id,role:p.role??"member"},fileIds);
        if (!r.ok) throw new Error(`drive: ${r.code}`);
        return r.value;
      },
    } : {}),
    async access(p, fileId) {
      const caller: DriveRoomCaller =
        p.kind === "agent"
          ? { kind: "agent", orgId: p.orgId, agentId: p.id }
          : { kind: "person", orgId: p.orgId, userId: p.id, role: p.role ?? "member" };
      const r = await drive.roomAccess(caller, fileId);
      if (r.ok) return { role: r.value.role, trashed: r.value.trashed, versionIds: r.value.versionIds };
      if (r.code === "not_found" || r.code === "blocked" || r.code === "forbidden") return null;
      throw new Error(`drive: ${r.code}`);
    },
  };
}
