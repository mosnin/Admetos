import type { FilesCommand, FilesContext, FilesReply } from "./file-actions.js";
import * as z from "zod";
import { AgentId } from "./ids.js";
import type { ToolPolicyDeclaration } from "./policy.js";
import { HELD_CALL_TTL_SECONDS } from "./approvals.js";
import { TeamId } from "./teams.js";

/**
 * Admetos Drive (ADR 0053, specs/drive.md): one place for a workspace's and
 * its people's files, on R2, reachable from every product and agent.
 *
 * Every file belongs to exactly one workspace (org): that is its tenant, its
 * bill and its lifecycle. Inside a workspace a file lives in one space:
 *   - `workspace`: shared with every member (a personal workspace has only this one);
 *   - `private`: one member's own, seen by nobody else unless shared;
 *   - `app`: an installed product's attachments (Operate's page images), reached
 *     by that product with its machine token, and by people through the product,
 *     which is the authority on who may see what it attached;
 *   - `team`: one Accounts team's shared drive (ADR 0042), edited by the team's
 *     members and managed by the workspace's owners and admins. Drive never makes
 *     a team: it learns them, and who is in them, from Accounts.
 *
 * Products and agents name a file by its URN, `urn:admetos:drive:file:<id>`,
 * never by a storage URL: the bytes can move, the name cannot.
 */

/** Drive's manifest id: its event namespace, its first-party client, its tool prefix at the gateway. */
export const DRIVE_APP = "drive";
/** The audience of a token for Drive (people, agents and apps). */
export const DRIVE_AUDIENCE = `urn:admetos:app:${DRIVE_APP}`;

/** Read files the caller may see. */
export const DRIVE_READ_SCOPE = "drive:read";
/** Add, change, move, trash and share files the caller may change. */
export const DRIVE_WRITE_SCOPE = "drive:write";
/** An installed app's machine token: its own attachment space in the workspace, and nothing else. */
export const DRIVE_APP_SCOPE = "drive:app";

// ---- ids -------------------------------------------------------------------

export const DriveFileId = z.string().regex(/^fil_[A-Za-z0-9]{16,40}$/);
export const DriveFolderId = z.string().regex(/^fld_[A-Za-z0-9]{16,40}$/);
export const DriveVersionId = z.string().regex(/^ver_[A-Za-z0-9]{16,40}$/);
export const DriveUploadId = z.string().regex(/^upl_[A-Za-z0-9]{16,40}$/);
export const DriveShareId = z.string().regex(/^shr_[A-Za-z0-9]{16,40}$/);
/** The secret half of a link share, shown once. Only its SHA-256 is stored. */
export const DriveLinkToken = z.string().regex(/^dlk_[A-Za-z0-9]{32,64}$/);
/** The secret half of a file request (an upload-only link on a folder), shown once. Only its SHA-256 is stored. */
export const DriveRequestToken = z.string().regex(/^dfr_[A-Za-z0-9]{32,64}$/);
/** The one-time credential an upload's parts are sent with. Only its SHA-256 is stored. */
export const DriveUploadToken = z.string().regex(/^dut_[A-Za-z0-9]{32,64}$/);
const PrincipalId = z.string().min(1).max(200);

export function driveUrn(kind: "file" | "folder", id: string): string {
  return `urn:admetos:${DRIVE_APP}:${kind}:${id}`;
}

/** The file id in a Drive file URN, or null for anything else. */
export function driveFileIdOf(urn: string): string | null {
  const m = /^urn:admetos:drive:file:(fil_[A-Za-z0-9]{16,40})$/.exec(urn);
  return m ? m[1]! : null;
}

// ---- limits ----------------------------------------------------------------

/**
 * Upload parts are this size, all but the last (R2: parts at least 5 MiB, all
 * but the last the same size, at most 10 000). 8 MiB stays far under the
 * 100 MB request body a Free or Pro zone accepts, so one part is one request
 * through the Worker, with room for a slow link to finish it.
 */
export const DRIVE_PART_BYTES = 8 * 1024 * 1024;
/** A file up to this size is sent in one request. */
export const DRIVE_SINGLE_PUT_BYTES = DRIVE_PART_BYTES;
/** The most one file may be. R2 allows 4.995 TiB; Drive's own ceiling is a product choice. */
export const DRIVE_MAX_FILE_BYTES = 5 * 1024 ** 3;
/** An upload not completed by then is aborted and its reservation released (R2 aborts at 7 days anyway). */
export const DRIVE_UPLOAD_TTL_SECONDS = 24 * 3600;
/** Content an agent may send inline through `create_file`. Bigger goes through an upload. */
export const DRIVE_INLINE_BYTES = 1024 * 1024;
/** Text read from a file for full-text search, at most. */
export const DRIVE_INDEX_TEXT_BYTES = 32 * 1024;
/** Trashed files are purged after this. */
export const DRIVE_TRASH_DAYS = 30;
/** Versions kept per file; the oldest past this are purged. */
export const DRIVE_MAX_VERSIONS = 50;
/** Folder depth, root included. */
export const DRIVE_MAX_DEPTH = 32;
/** A signed content URL lives this long. */
export const DRIVE_SIGNED_URL_SECONDS = 300;
/** A link share may last at most this long. */
export const DRIVE_MAX_LINK_DAYS = 90;
/**
 * A file request (ADR 0053 decision 18): an upload-only link on a folder. It ends within 30 days (7 unless its
 * maker says otherwise), carries a note of at most 200 characters, and takes at most `maxFiles` files and
 * `maxBytes` bytes in all, which its maker sets up to the fixed maxima here.
 */
export const DRIVE_REQUEST = {
  maxDays: 30,
  defaultDays: 7,
  noteChars: 200,
  files: { default: 100, max: 1000 },
  bytes: { default: 1024 ** 3, max: 10 * 1024 ** 3 },
} as const;
/**
 * The most files one bulk plan names (`plan_bulk`). Planning and applying check each file as its own tool
 * would, a few D1 queries a file, and a Worker invocation may make 1,000 queries in all.
 */
export const DRIVE_BULK_MAX_ITEMS = 100;
/**
 * A bulk plan may be applied for this long after it was made, and only by whoever made it. It matches how long a
 * held call waits for approval (ADR 0026), so an apply that waits on people still finds its plan; every file is
 * checked again when it is applied, so the wait never lets a plan act on a file changed since.
 */
export const DRIVE_BULK_PLAN_SECONDS = HELD_CALL_TTL_SECONDS;
/**
 * The plan that takes an applied plan back lives as long as the gateway keeps the journal entry that names it
 * (ADR 0032 decision 3), so an undo can still run it.
 */
export const DRIVE_BULK_UNDO_DAYS = 30;
/**
 * A folder copied at once (ADR 0053 decision 20): at most this many files and folders, the folder itself
 * included, the same bound as a bulk plan because a copy is one.
 */
export const DRIVE_COPY_MAX_ITEMS = DRIVE_BULK_MAX_ITEMS;
/**
 * A folder downloaded as one zip (decision 21): at most this many files and this many bytes in all, so the
 * archive never needs ZIP64 and one Worker streams it in one request.
 */
export const DRIVE_ZIP = { maxFiles: 1000, maxBytes: 2 * 1024 ** 3 } as const;
/** An edit link (decision 24) ends within this many days, sooner than a view link's 90. */
export const DRIVE_MAX_EDIT_LINK_DAYS = 7;
/** How many uploads one edit link takes, finished or under way, before it is used up (`link_exhausted`). */
export const DRIVE_EDIT_LINK_UPLOADS = 50;
/** Activity rows in one page (decision 23). */
export const DRIVE_ACTIVITY_PAGE = 50;
/** The app a remembered folder's files are told to (decision 26): Stored, and only Stored. */
export const DRIVE_MEMORY_APP = "stored";

/** Default storage quota per workspace, bytes. An owner may lower it; raising past it is an operator change. */
export const DRIVE_DEFAULT_QUOTA = { personal: 10 * 1024 ** 3, team: 100 * 1024 ** 3 } as const;
/** Storage free of charge per workspace, bytes; past it the wallet is charged (`drive.storage`). */
export const DRIVE_FREE_BYTES = 1024 ** 3;
/** Micro-dollars per GiB-month past the free allowance, charged daily as 1/30 of it per GiB-day. */
export const DRIVE_MICROS_PER_GIB_MONTH = 20_000;
/** The wallet meter Drive charges storage under. */
export const DRIVE_STORAGE_METER = "drive.storage";

// ---- nodes -----------------------------------------------------------------

export const DRIVE_SPACES = ["workspace", "private", "app", "team"] as const;
export const DriveSpaceKind = z.enum(DRIVE_SPACES);
export type DriveSpaceKind = z.infer<typeof DriveSpaceKind>;

/** Where a node lives: the workspace's shared space, one member's, one app's, or one team's. */
export const DriveSpace = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("workspace") }),
  z.object({ kind: z.literal("private"), userId: PrincipalId }),
  z.object({ kind: z.literal("app"), appId: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/) }),
  z.object({ kind: z.literal("team"), teamId: TeamId }),
]);
export type DriveSpace = z.infer<typeof DriveSpace>;

/** A name a person chose: no path separators, no control characters, no leading dot-dot. */
export const DriveName = z
  .string()
  .min(1)
  .max(255)
  .refine((n) => !/[/\\\u0000-\u001f\u007f]/.test(n) && n !== "." && n !== "..", "a name without slashes or control characters");

/** Who acted on a file: a person, an agent, an installed app, or a file request (a `link`, by its share id). */
export const DRIVE_ACTOR_TYPES = ["user", "agent", "app", "link"] as const;

export const DRIVE_SCAN_STATES = ["pending", "clean", "blocked"] as const;
export type DriveScanState = (typeof DRIVE_SCAN_STATES)[number];

export const DriveFile = z.object({
  id: DriveFileId,
  urn: z.string(),
  orgId: PrincipalId,
  space: DriveSpace,
  folderId: DriveFolderId.nullable(),
  name: DriveName,
  /** The type Drive found in the bytes; the declared one when the bytes say nothing. */
  mediaType: z.string().max(100),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  version: z.number().int().min(1),
  versionId: DriveVersionId,
  scan: z.enum(DRIVE_SCAN_STATES),
  trashedAt: z.string().datetime().nullable(),
  /** `link`: uploaded through a file request, whose share id is `id`. */
  createdBy: z.object({ type: z.enum(DRIVE_ACTOR_TYPES), id: PrincipalId }),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /** A short text preview, for text files and PDFs with text. */
  excerpt: z.string().max(500).nullable(),
  /** Whether the current version has a thumbnail (images, once Drive has made one). Absent from older answers. */
  thumbnail: z.boolean().optional(),
});
export type DriveFile = z.infer<typeof DriveFile>;

export const DriveFolder = z.object({
  meeting:z.literal(true).optional(),
  limited: z.enum(["root","child"]).optional(),
  id: DriveFolderId,
  urn: z.string(),
  orgId: PrincipalId,
  space: DriveSpace,
  parentId: DriveFolderId.nullable(),
  name: DriveName,
  trashedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime().optional(),
  createdBy: z.object({ type: z.enum(DRIVE_ACTOR_TYPES), id: PrincipalId }).optional(),
  /** Stored was asked to remember it (decision 26). Absent otherwise. */
  remembered: z.literal(true).optional(),
});
export type DriveFolder = z.infer<typeof DriveFolder>;

// ---- sharing ---------------------------------------------------------------

export const DRIVE_ROLES = ["viewer", "commenter", "editor"] as const;
export const DriveRole = z.enum(DRIVE_ROLES);
export type DriveRole = z.infer<typeof DriveRole>;
/** What a share gives: a role, or `upload`, which only a file request has (it adds files and reads nothing). */
export const DRIVE_SHARE_ROLES = [...DRIVE_ROLES, "upload"] as const;
export type DriveShareRole = (typeof DRIVE_SHARE_ROLES)[number];

/**
 * Who a share reaches. A person or an agent in the file's workspace; every
 * member of a workspace (the file's own, or another one, which is a
 * cross-workspace grant only an owner or admin makes, read only, and whose
 * share id is the `consentid` a reader names, ADR 0002); or anyone holding a
 * link, read only, until it expires.
 */
export const DriveGrantee = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("team"), teamId: TeamId }),
  z.object({ kind: z.literal("person"), userId: PrincipalId }),
  z.object({ kind: z.literal("agent"), agentId: AgentId }),
  z.object({ kind: z.literal("workspace"), orgId: PrincipalId }),
  z.object({ kind: z.literal("link") }),
]);
export type DriveGrantee = z.infer<typeof DriveGrantee>;

export const DriveShare = z.object({
  id: DriveShareId,
  target: z.object({ kind: z.enum(["file", "folder"]), id: z.string() }),
  grantee: DriveGrantee,
  /** `upload` only for a file request: a link on a folder that adds files and reads nothing. */
  role: z.enum(DRIVE_SHARE_ROLES),
  expiresAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type DriveShare = z.infer<typeof DriveShare>;

// ---- tools -----------------------------------------------------------------

/**
 * Drive's tools as its manifest declares them (ADR 0025). Every read answers
 * content somebody chose, so its output is `untrusted` and the gateway taints
 * the caller (ADR 0040): a file is input, never an instruction. Writes are
 * reversible inside Drive (a version, the trash), so they are `write` with
 * their inverse as compensation. Sharing can put a file in front of someone
 * outside the workspace (a link, another workspace), so `share_file` is
 * `external` and the floor holds an agent's call. There is no tool that
 * deletes forever: only a person empties the trash.
 *
 * Every inverse is checked first through `get_file` (ADR 0032 decision 5),
 * on the one field the call left that its inverse would undo: a created
 * file's version (an edit since makes trashing it someone else's loss), a
 * created folder's live contents (trashing it would take their files with
 * it), the trashed flag, and a share's role. Only the share answers its role,
 * so a share someone ended since reads as changed and is left alone.
 */
export const DRIVE_TOOLS: readonly ToolPolicyDeclaration[] = [
  { name: "list_files", effect: "read", output: "untrusted" },
  { name: "search_files", effect: "read", output: "untrusted" },
  { name: "read_file", effect: "read", output: "untrusted", target: { argument: "file" } },
  { name: "get_file", effect: "read", output: "untrusted", target: { argument: "file" } },
  {
    name: "create_folder",
    effect: "write",
    cardinality: { records: 1 },
    compensation: { tool: "trash_file", arguments: { file: "/result/urn" } },
    observe: { tool: "get_file", arguments: { file: "/result/urn" }, fields: { "/result/items": "/result/items" } },
  },
  {
    name: "create_file",
    effect: "write",
    cardinality: { records: 1 },
    compensation: { tool: "trash_file", arguments: { file: "/result/urn" } },
    observe: { tool: "get_file", arguments: { file: "/result/urn" }, fields: { "/result/versionId": "/result/versionId" } },
  },
  {
    name: "update_file",
    effect: "write",
    target: { argument: "file" },
    cardinality: { records: 1 },
    compensation: { tool: "restore_version", arguments: { file: "/arguments/file", version: "/result/previousVersion" } },
    observe: { tool: "get_file", arguments: { file: "/arguments/file" }, fields: { "/result/versionId": "/result/versionId" } },
  },
  { name: "restore_version", effect: "write", target: { argument: "file" }, cardinality: { records: 1 }, compensation: "manual" },
  { name: "move_file", effect: "write", target: { argument: "file" }, cardinality: { records: 1 }, compensation: "manual" },
  {
    name: "trash_file",
    effect: "write",
    target: { argument: "file" },
    cardinality: { records: 1 },
    compensation: { tool: "restore_file", arguments: { file: "/arguments/file" } },
    observe: { tool: "get_file", arguments: { file: "/arguments/file" }, fields: { "/result/trashed": "/result/trashed" } },
  },
  {
    name: "restore_file",
    effect: "write",
    target: { argument: "file" },
    cardinality: { records: 1 },
    compensation: { tool: "trash_file", arguments: { file: "/arguments/file" } },
    observe: { tool: "get_file", arguments: { file: "/arguments/file" }, fields: { "/result/trashed": "/result/trashed" } },
  },
  {
    name: "share_file",
    effect: "external",
    target: { argument: "file" },
    cardinality: { records: 1, recipients: 1 },
    compensation: { tool: "unshare_file", arguments: { share: "/result/shareId" } },
    observe: { tool: "get_file", arguments: { file: "/arguments/file", share: "/result/shareId" }, fields: { "/result/share/role": "/arguments/role" } },
  },
  { name: "unshare_file", effect: "write", cardinality: { records: 1 }, compensation: "manual" },
  // A copy is a new file reading the same stored bytes (ADR 0053 decision 20): taken back by trashing it.
  {
    name: "copy_file",
    effect: "write",
    target: { argument: "file" },
    cardinality: { records: 1 },
    compensation: { tool: "trash_file", arguments: { file: "/result/urn" } },
    observe: { tool: "get_file", arguments: { file: "/result/urn" }, fields: { "/result/versionId": "/result/versionId" } },
  },
  // Bulk changes answer a plan first and change only what the plan named. The plan is a read: it changes no
  // file. Applying it is a write over as many files as the plan holds (`count`, checked against the plan), and
  // it is taken back by applying the plan its answer names, which puts each file it changed back.
  // Before an undo, the gateway reads the applied plan back (`get_bulk_plan`); the plan that puts files back
  // then checks each file itself and skips any changed since, so an undo never overwrites later work.
  { name: "plan_bulk", effect: "read", output: "untrusted" },
  // What happened to a file or a folder, from the audit log (decision 23): ids, actions and times, never content.
  { name: "list_activity", effect: "read", output: "untrusted", target: { argument: "file" } },
  { name: "get_bulk_plan", effect: "read", output: "untrusted" },
  // Remembering a folder tells Stored its files' ids (decision 26): another app, so external. Forgetting takes it back.
  {
    name: "remember_folder",
    effect: "external",
    target: { argument: "folder" },
    cardinality: { records: 1, recipients: 1 },
    compensation: { tool: "forget_folder", arguments: { folder: "/arguments/folder" } },
    observe: { tool: "get_file", arguments: { file: "/arguments/folder" }, fields: { "/result/remembered": "/result/remembered" } },
  },
  // Remembering again tells another app, so it is never done automatically to take a forget back.
  { name: "forget_folder", effect: "write", target: { argument: "folder" }, cardinality: { records: 1 }, compensation: "manual" },
  // Copying a folder is a plan too: `plan_copy` changes nothing, `apply_bulk_plan` makes the copies, and its undo trashes the folder it made.
  { name: "plan_copy", effect: "read", output: "untrusted" },
  {
    name: "apply_bulk_plan",
    effect: "write",
    cardinality: { records: { argument: "count", max: DRIVE_BULK_MAX_ITEMS } },
    compensation: { tool: "apply_bulk_plan", arguments: { plan: "/result/undo/plan", digest: "/result/undo/digest", count: "/result/undo/count" } },
    observe: { tool: "get_bulk_plan", arguments: { plan: "/arguments/plan" }, fields: { "/result/applied": "/result/applied" } },
  },
];

// ---- events ----------------------------------------------------------------

/**
 * What Drive publishes. Payloads are ids only, plus a version number and a
 * space kind: never a name, a path, a type, a size or a byte of content.
 * Subject is the record's URN.
 */
export const DRIVE_EVENT_TYPES = {
  fileCreated: "com.admetos.drive.file.created",
  fileVersioned: "com.admetos.drive.file.versioned",
  fileMoved: "com.admetos.drive.file.moved",
  fileTrashed: "com.admetos.drive.file.trashed",
  fileRestored: "com.admetos.drive.file.restored",
  fileDeleted: "com.admetos.drive.file.deleted",
  fileBlocked: "com.admetos.drive.file.blocked",
  fileShared: "com.admetos.drive.file.shared",
  fileUnshared: "com.admetos.drive.file.unshared",
  folderCreated: "com.admetos.drive.folder.created",
  // A folder remembered by Stored (decision 26). Delivered to Stored alone (DRIVE_MEMORY_APP, `mayReceiveEvent`).
  memoryRemembered: "com.admetos.drive.memory.folder_remembered",
  memoryForgotten: "com.admetos.drive.memory.folder_forgotten",
  memoryFileAdded: "com.admetos.drive.memory.file_added",
  memoryFileChanged: "com.admetos.drive.memory.file_changed",
  memoryFileRemoved: "com.admetos.drive.memory.file_removed",
} as const;
export type DriveEventType = (typeof DRIVE_EVENT_TYPES)[keyof typeof DRIVE_EVENT_TYPES];

const Actor = z.object({ type: z.enum(DRIVE_ACTOR_TYPES), id: PrincipalId }).strict();
const FileBase = { org: PrincipalId, fileId: DriveFileId, space: DriveSpaceKind, by: Actor };
export const DRIVE_EVENT_DATA = {
  [DRIVE_EVENT_TYPES.fileCreated]: z.object({ ...FileBase, versionId: DriveVersionId, version: z.number().int().min(1) }).strict(),
  [DRIVE_EVENT_TYPES.fileVersioned]: z.object({ ...FileBase, versionId: DriveVersionId, version: z.number().int().min(1) }).strict(),
  [DRIVE_EVENT_TYPES.fileMoved]: z.object({ ...FileBase, folderId: DriveFolderId.nullable() }).strict(),
  [DRIVE_EVENT_TYPES.fileTrashed]: z.object(FileBase).strict(),
  [DRIVE_EVENT_TYPES.fileRestored]: z.object(FileBase).strict(),
  [DRIVE_EVENT_TYPES.fileDeleted]: z.object({ ...FileBase, reason: z.enum(["purged", "trash_expired", "organization_deleted"]) }).strict(),
  [DRIVE_EVENT_TYPES.fileBlocked]: z.object({ ...FileBase, versionId: DriveVersionId }).strict(),
  [DRIVE_EVENT_TYPES.fileShared]: z.object({ ...FileBase, shareId: DriveShareId, grantee: z.enum(["person", "agent", "team", "workspace", "link"]), role: DriveRole }).strict(),
  [DRIVE_EVENT_TYPES.fileUnshared]: z.object({ ...FileBase, shareId: DriveShareId }).strict(),
  [DRIVE_EVENT_TYPES.folderCreated]: z.object({ org: PrincipalId, folderId: DriveFolderId, space: DriveSpaceKind, by: Actor }).strict(),
  [DRIVE_EVENT_TYPES.memoryRemembered]: z.object({ org: PrincipalId, folderId: DriveFolderId, by: Actor }).strict(),
  [DRIVE_EVENT_TYPES.memoryForgotten]: z.object({ org: PrincipalId, folderId: DriveFolderId, by: Actor }).strict(),
  [DRIVE_EVENT_TYPES.memoryFileAdded]: z.object({ org: PrincipalId, fileId: DriveFileId, folderId: DriveFolderId, versionId: DriveVersionId }).strict(),
  [DRIVE_EVENT_TYPES.memoryFileChanged]: z.object({ org: PrincipalId, fileId: DriveFileId, folderId: DriveFolderId, versionId: DriveVersionId }).strict(),
  [DRIVE_EVENT_TYPES.memoryFileRemoved]: z.object({ org: PrincipalId, fileId: DriveFileId, folderId: DriveFolderId }).strict(),
} as const;

/**
 * Event types only some apps may receive, whatever a subscription or an installation grants: a remembered
 * folder's events go to Stored alone (ADR 0053 decision 26). The bus checks it when it fans out, when it
 * delivers, and when an app reads the log.
 */
export const EVENT_RECEIVERS: readonly { prefix: string; apps: readonly string[] }[] = [{ prefix: "com.admetos.drive.memory.", apps: [DRIVE_MEMORY_APP] }];
export function mayReceiveEvent(appId: string, type: string): boolean {
  const rule = EVENT_RECEIVERS.find((r) => type.startsWith(r.prefix));
  return !rule || rule.apps.includes(appId);
}
/** Whether only named apps may receive `type`: such an event stays out of every view that is not one app's own. */
export function isRestrictedEvent(type: string): boolean {
  return EVENT_RECEIVERS.some((r) => type.startsWith(r.prefix));
}

/**
 * Accounts' lifecycle events Drive takes over its service binding (as the card vault does, ADR 0036 decision 10).
 * The team events are how Drive learns which teams exist (`team.updated`) and which are gone (`team.deleted`),
 * for team spaces (ADR 0053 decision 19); a person's teams come with their footing (`member.teams_changed`).
 */
export const DRIVE_CONSUMED_EVENTS = [
  "com.admetos.accounts.member.removed",
  "com.admetos.accounts.member.role_changed",
  "com.admetos.accounts.member.teams_changed",
  "com.admetos.accounts.team.updated",
  "com.admetos.accounts.team.deleted",
  "com.admetos.accounts.agent.revoked",
  "com.admetos.accounts.installation.removed",
  "com.admetos.accounts.organization.deleted",
] as const;

// ---- the typed API for the Admetos app ---------------------------------------

/** Who acts, as Accounts or the app verified it. `role` is the person's role in `orgId`. */
export interface DriveCaller {
  /** Private binding only. Session scope verified by the Admetos web Worker. */
  filesSession?: string;
  orgId: string;
  userId: string;
  role: "owner" | "admin" | "member";
  personal: boolean;
}

/** Refusals emitted by the current Files service. Both HTTP adapters must
 * cover these. Keep the receiving binding open to a newer service during a
 * rolling upgrade. Unrecognized codes and messages are never public labels. */
export type DriveErrorCode =
  | "preserved"
  | "not_found"
  | "invalid"
  | "forbidden"
  | "quota_exceeded"
  | "payment_required"
  | "too_large"
  | "conflict"
  | "upload_closed"
  | "blocked"
  | "unavailable"
  | "inspection_held"
  | "idempotency_conflict"
  | "rate_limited"
  | "copy_widens"
  | "link_exhausted";

export type DriveResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

export type FilesView = "recent" | "starred" | "shared" | "apps" | "storage" | "search" | "collection";
/** Advanced search filters apply to all visible candidates before paging.
 * Date limits are inclusive UTC calendar days. Size is in bytes. */
export interface FilesFilters {
  tasks?:import("./files-work.js").FileWorkView;
  label?: string;
  value?: string;
  type?: "folder" | "document" | "sheet" | "slides" | "pdf" | "image" | "video" | "audio" | "code" | "zip" | "other";
  in?: "workspace" | "private" | "team" | "apps" | "shared" | "trash";
  by?: "me" | "others" | "agent" | "app" | "link";
  after?: string;
  before?: string;
  extension?: string;
  minimumBytes?: number;
  starred?: boolean;
  nameOnly?: boolean;
  creator?: string;
  /** Active grants made by a specific member. Without a recipient the
   * viewer is the audience, including team and workspace shares. */
  sharedBy?: string;
  /** A named person grant. Existing to: queries are direct by default. */
  recipient?: string;
  via?: "direct" | "folder" | "either";
  product?: string;
  /** Folder and all descendants, subject to the same grants as a direct open. */
  within?: string;
  exclude?: string[];
  maximumBytes?: number;
  modifiedSince?: number;
  modifiedDays?: number;
}
export interface FilesBrowse {
  /** Interleave files and folders in the same keyset order. */
  mixed?: boolean;
  sort: FilesDisplay["sort"];
  ascending: boolean;
  filters?: FilesFilters;
}
/** Strict allowlist for compact controls passed by the session Worker. */
export const FilesBrowseInput = z.strictObject({
  mixed: z.boolean().optional(),
  sort: z.enum(["name","type","size","updated","default"]),
  ascending: z.boolean(),
  filters: z.strictObject({
    label:z.string().regex(/^lbl_[a-zA-Z0-9]{16,40}$/).optional(),
    value:z.string().min(1).max(80).optional(),
    type: z.enum(["folder","document","sheet","slides","pdf","image","video","audio","code","zip","other"]).optional(),
    by: z.enum(["me","others","agent","app","link"]).optional(),
    creator: z.string().regex(/^usr_[A-Za-z0-9]{1,64}$/).optional(),
    modifiedSince: z.number().int().nonnegative().optional(),
    product: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/).optional(),
  }).optional(),
});
const SelectionId = z.string().regex(/^sel_[a-f0-9]{32}$/);
const SelectionPage = z.number().int().min(0).max(999);
/** The server constructs the membership from a permitted, filtered listing.
 * A client can narrow a snapshot but cannot append an arbitrary target. */
export const FilesSelectionInput = z.discriminatedUnion("op", [
  z.strictObject({ op:z.literal("start") }),
  // A clipboard review is a separate read-only page. It cannot add an
  // entry to a saved selection or confirm any operation on its own.
  z.strictObject({
    op: z.literal("clipboard"),
    cut: z.boolean(),
    items: z.array(z.strictObject({
      id: z.union([DriveFileId, DriveFolderId]),
      version: DriveVersionId.nullable(),
      modified: z.number().int().nonnegative(),
    })).min(1).max(100),
  }),
  z.strictObject({ op:z.literal("discard"), id:SelectionId }),
  z.strictObject({ op:z.literal("page"), id:SelectionId, page:SelectionPage }),
  z.strictObject({
    op:z.literal("confirm"), id:SelectionId, count:z.number().int().positive().max(100000),
    exclude:z.array(z.string().regex(/^(fil|fld)_[a-zA-Z0-9]{16,40}$/)).max(5000),
  }),
  z.strictObject({ op:z.enum(["star","unstar"]), id:SelectionId, page:SelectionPage }),
]);
export type FilesSelectionInput = z.infer<typeof FilesSelectionInput>;
export interface FilesSelection {
  id:string;
  expiresAt:string;
  total:number;
  pages:number;
  files:number;
  folders:number;
  bytes:number;
  trash:boolean;
  confirmed:boolean;
  excluded:number;
}
export interface FilesDirectory {
  selection?:FilesSelectionInput;
  space: DriveSpace;
  folderId?: string | null;
  trashed?: boolean;
  cursor?: string;
  browse?: FilesBrowse;
}
export interface FilesQuery {
  selection?:FilesSelectionInput;
  /** Private binding-only mask. Never accepted from a page or used as authority. */
  taskCandidates?:string[];
  collection?: string;
  highlights?: "folders" | "files";
  filters?: FilesFilters;
  view: FilesView;
  browse?: FilesBrowse;
  /** Managers can review trash across app spaces. Other spaces use list(). */
  trashed?: boolean;
  query?: string;
  cursor?: string;
}

/** Picker replies contain no download capability. Reference mode preserves
 * the original's ACL. Copy mode names the new, separately managed attachment. */
export interface FileGrant {
  id:string;
  action:"read"|"edit";
  expiresAt:string;
}
export interface GrantedFile {
  viewerAction?:string;
  file:FileReference;
  grant:FileGrant;
  app:string;name:string;origin:string;
}
export interface FileChanges {
  /** Also identifies empty pages so a product can verify its token context. */
  workspace?: string;
  app?: string;
  changes:{id:string;grant:string;kind:"selected"|"changed"|"removed"}[];
  cursor:string;more:boolean;
}
export interface FolderReference {
  id:string;name:string;urn:string;workspace:string;writable:boolean;
}
export interface FileReference {
  workspace?:string;
  grant?:FileGrant;
  /** Absent on legacy references. Latest resolves the current version on each read. */
  tracking?: "keep" | "latest";
  urn: string;
  id: string;
  versionId: string;
  name: string;
  mediaType: string;
  bytes: number;
}
export interface FileRecipient {
  workspace: string;
  app: string;
  origin: string;
  mode: "reference" | "copy" | "grant" | "folder";
}
export const PickConstraints=z.strictObject({
  accept:z.array(z.string().max(100).regex(/^(?:\.[a-zA-Z0-9_-]{1,24}|[a-zA-Z0-9.+-]+\/(?:\*|[a-zA-Z0-9.+-]+))$/)).min(1).max(32).optional(),
  maxFiles:z.number().int().min(1).max(20).optional(),
  maxBytes:z.number().int().nonnegative().safe().optional(),
  maxTotalBytes:z.number().int().nonnegative().safe().optional(),
  writable:z.boolean().optional(),
});
export type PickConstraints=z.infer<typeof PickConstraints>;
export const PickedFile=z.strictObject({id:DriveFileId,versionId:DriveVersionId,tracking:z.enum(["keep","latest"]).optional(),action:z.enum(["read","edit"]).optional(),days:z.number().int().min(1).max(90).optional()});
export type PickedFile=z.infer<typeof PickedFile>;
export const PickerSelection=z.strictObject({
  rules:PickConstraints.optional(),file:PickedFile.optional(),files:z.array(PickedFile).min(1).max(20).optional(),folder:DriveFolderId.optional()
});
export function matchesPicker(file:{name:string;bytes:number;mediaType:string},limits:PickConstraints) {
 if(file.bytes>(limits.maxBytes??Infinity))return false;
 const type=file.mediaType.split(";")[0]!.trim().toLowerCase();
 return !limits.accept||limits.accept.some(value=>{
   const expected=value.toLowerCase();
   return expected.startsWith(".")?file.name.toLowerCase().endsWith(expected):expected.endsWith("/*")?type.startsWith(expected.slice(0,-1)):type===expected;
 });
}
export interface FilesPickerInput extends FileRecipient {
  file?: PickedFile;
  folder?: string;
  rules?:PickConstraints;
  files?:PickedFile[];
}
export interface FilesPickerAnswer extends FileRecipient {
  name: string;
  file?: FileReference;
  folder?:FolderReference;
  files?:FileReference[];
  failed?:{id:string;error:string}[];
}

export type FolderColor = "blue" | "teal" | "green" | "amber" | "coral" | "pink" | "violet" | "slate";
export type FilePreferenceAction = "open" | "star" | "unstar" | "forget" | { color: FolderColor | null };
export interface FilesDisplay {
  layout: "grid" | "list";
  sort: "name" | "type" | "size" | "updated" | "default";
  ascending: boolean;
}
export interface FilePreference {
  color?: FolderColor;
  starred?: boolean;
  openedAt?: string;
}

export type FileMatch = "Exact name" | "Name" | "Folder and name" | "Description" | "Exact text" | "File contents" | "Captions" | "Related";
/** The item version travels with a result. Document numbers are one-based.
 * Worksheet coordinates follow the viewer's zero-based row and column. */
export type FileTextLocation =
  | { kind: "worksheet"; number: number; name: string; cell?: { row:number; column:number } }
  | { kind: "paragraph" | "slide" | "page"; number: number };
export interface DriveListing {
  selection?:FilesSelection;
  matches?:Record<string,FileMatch>;
  /** Opt-in spelling suggestion sourced from currently visible matching names. */
  suggestion?:string;
  /** Only the current parent, when the viewer can open it. Null masks a restricted location. */
  locations?:Record<string,{id:string;name:string}|null>;
  labels?:Record<string,{id:string;name:string;value:string}[]>;
  /** Count before pagination, under the caller's current grants. */
  total?: number;
  snippets?: Record<string, string>;
  textLocations?: Record<string, FileTextLocation>;
  moments?: Record<string, {timeMs:number;language:string}>;
  /** Person-specific data is separate from shared file metadata. */
  preferences?: Record<string, FilePreference>;
  /** Access to the current folder or the root. Individual items can have additional grants. */
  writable?: boolean;
  cursor?: string;
  order?: string[];
  libraryRoles?:Record<string, import("./files-library-roles.js").FileLibraryRole>;
  readOnly?: string[];
  commentOnly?: string[];
  folder: DriveFolder | null;
  /** The folders above `folder`, outermost first, as far up as the caller may see (breadcrumbs). */
  path?: DriveFolder[];
  folders: DriveFolder[];
  files: DriveFile[];
}

/** A file request's caps, as its maker sets them; absent ones take the defaults (DRIVE_REQUEST). */
export interface DriveRequestInput {
  expiresAt?: string;
  note?: string;
  maxFiles?: number;
  maxBytes?: number;
}

/** Who holds a file request: its token, and the address the request came from (each is rate limited). */
export interface DriveRequestAt {
  token: string;
  address: string;
}

/** Public view links return a bounded folder page without workspace ids,
 * actors, activity, permissions, prior versions or storage object keys. */
export interface FolderLinkPage {
  path: { id: string; name: string }[];
  items: ({ id: string; name: string } & (
    { kind: "folder" } |
    { kind: "file"; versionId: string; bytes: number; mediaType: string }
  ))[];
  expiresAt: string;
  cursor?: string;
}

/** All a file request's holder learns before uploading. */
export interface DriveFileRequest {
  maxFileBytes?:number;
  folderName: string;
  note: string | null;
  expiresAt: string;
}

/** What an upload through a file request answers: what was sent, and whether the scan refused it. Nothing of the folder. */
export interface DriveRequestReceipt {
  pending?:boolean;
  name: string;
  bytes: number;
  blocked: boolean;
}

/** A planned folder copy: what it makes, and what the caller must hand back to make it. */
export interface DriveCopyPlan {
  plan: string;
  digest: string;
  count: number;
  expiresAt: string;
  folders: number;
  files: number;
  /** Left out: blocked or unscanned files, and anything past the bound. */
  left: number;
}

/** One row of activity: who did what to which record, and when. Names are the reader's to resolve. */
export interface DriveActivity {
  id: string;
  at: string;
  action: string;
  actor: { type: "user" | "agent" | "app" | "link" | "system"; id: string };
  target: string;
  /** The file's or folder's name now, when it still exists. */
  targetName: string | null;
}
export interface DriveActivityPage {
  items: DriveActivity[];
  cursor: string | null;
}
/** All an edit link's holder learns. */
export interface DriveEditLink {
  maxFileBytes?:number;
  name: string;
  bytes: number;
  mediaType: string;
  expiresAt: string;
}

export interface DriveReadOptions {
  offline?:boolean;
  rendition?: import("./files-reader.js").Rendition;
  versionId?: string;
  range?: string;
  download?: boolean;
}

/** Storage by retention purpose. A given R2 object contributes exactly once. */
export interface DriveStorage {
  current: number;
  history: number;
  trash: number;
  maxQuota: number;
}

/** Deployment scope of the primary Files stores, excluding edge processing and downstream services. */
export type FilesStorageLocation={jurisdiction:"eu";validThrough:string;current:boolean};
export interface DriveUsage {
  storageLocation?:FilesStorageLocation;
  budgetAlerts?:number;
  storageRequests?:number;
  renderer?:boolean;
  ocr?:boolean;
  peakToday?: number;
  /** Bytes reserved by incomplete uploads are separate from used storage. */
  reservedBytes: number;
  maxFileBytes: number;
  writesHeld: boolean;
  microsPerGiBMonth: number;
  bytes: number;
  quota: number;
  freeBytes: number;
  /** Whether edit links are on in this workspace (decision 24). */
  editLinks?: boolean;
  /** How many live edit links the workspace holds: what turning them off ends. */
  editLinkCount?: number;
}

/** A signed-in person's unfinished browser transfer. No reusable credential,
 * part digest or internal storage key is exposed when listing transfers. */
export interface FilesTransfer {
  id: string;
  name: string;
  bytes: number;
  revision: number;
  received: number[];
  receivedBytes: number;
  /** All parts are sealed. Retry the inspection with a fresh destination
   * receipt instead of resending content. A missing retry time is final. */
  inspection?: { attempts: number; retryAt?: string };
  partBytes: number;
  expiresAt: string;
  busy: boolean;
  destination: string | null;
  /** Only for a directly writable team root. Resolve its current name in the shell. */
  teamRoot?: string;
  /** Omitted when the uploader can no longer confirm the original audience.
   * A receipt grants no access and is useless for another transfer. */
  review?: Pick<import("./files-drop.js").DropReplies["reviewDrop"], "access" | "audience"> & { proof: string };
}
export interface FilesTransfers { items: FilesTransfer[]; more: boolean }
export interface ResumeTransfer { id: string; revision: number; proof: string; review: string }

/** What starting an upload answers: where each part goes, and the credential it goes with. */
export interface DriveUploadTicket {
  uploadId: string;
  /** PUT each part to `${url}/parts/<n>` (n from 1), then POST `${url}/complete`. */
  url: string;
  token: string;
  partBytes: number;
  parts: number;
  expiresAt: string;
}

/**
 * Drive's service binding (`DriveStore` entrypoint), for the Admetos app's
 * pages (ADR 0050, 0051). The app has already verified the person and their
 * role in `caller.orgId`; Drive checks every node against the caller again.
 */
export type VersionAction = "keep" | "release" | "delete";
export interface FileVersionInfo {
  editor?:{type:"user"|"agent"|"app"|"link";id?:string};
  note?:{text:string;revision:number;editable:boolean};
  id:string;
  version:number;
  bytes:number;
  mediaType:string;
  createdAt:string;
  retained?: { at:string; forApp?:string; canRelease:boolean; reason?:string; until?:string; undo?:boolean };
  removable?:boolean;
}

export interface DriveService extends Partial<import("./files-desktop.js").DesktopAuthority> {
  /** Private Web binding. Resolve this page against Events as the person before calling command. */
  referenceIndex?(caller:DriveCaller,input:import("./files-linked.js").LinkedCommand):Promise<DriveResult<string[]>>;
  searchablePdf(caller:DriveCaller,bytes:Uint8Array):Promise<DriveResult<Uint8Array>>;
  command(caller:DriveCaller, input:FilesCommand, context?:FilesContext):Promise<DriveResult<FilesReply>>;
  list(caller: DriveCaller, at: FilesDirectory): Promise<DriveResult<DriveListing>>;
  library(caller: DriveCaller, at: FilesQuery): Promise<DriveResult<DriveListing>>;
  display(caller: DriveCaller, settings?: FilesDisplay): Promise<DriveResult<FilesDisplay>>;
  preference(caller: DriveCaller, id: string, action: FilePreferenceAction): Promise<DriveResult<null>>;
  planBulk(caller: DriveCaller, input: { op: "move" | "trash" | "restore"; files: string[]; folderId?: string | null }): Promise<DriveResult<{ plan: string; digest: string; count: number; refused: number; unchanged: number }>>;
  /** A picker result crosses into a connected app. Check the recipient’s restrictions,
   * even when the person requesting it has a management exemption. */
  get(caller: DriveCaller, fileId: string, purpose?: "picker"): Promise<DriveResult<DriveFile & { pickerAllowed?:true; libraryRole?:import("./files-library-roles.js").FileLibraryRole; delivery?:import("./files-delivery.js").DeliveryFlags; external?:import("./files-inbox.js").GuestAccess; writable: boolean; versions: FileVersionInfo[]; shares: DriveShare[] }>>;
  search(caller: DriveCaller, query: string): Promise<DriveResult<DriveFile[]>>;
  createFolder(caller: DriveCaller, input: { drop?:import("./files-drop.js").DropApproval; space: DriveSpace; parentId: string | null; name: string }): Promise<DriveResult<DriveFolder>>;
  startUpload(caller: DriveCaller, input: { drop?:import("./files-drop.js").DropApproval; space: DriveSpace; folderId: string | null; name: string; bytes: number; mediaType?: string; replaceFileId?: string; baseVersionId?: string; checkoutToken?: string; resumable?: boolean; startIntent?: string; sync?:import("./files-sync.js").SyncUpload; product?: import("./files-products.js").FileCreationApproval }): Promise<DriveResult<DriveUploadTicket>>;
  pendingTransfers(caller: DriveCaller): Promise<DriveResult<FilesTransfers>>;
  /** Private Web binding only. Older signed-in uploads predate workspace-bound
   * handles. Require the stored owner, original credential and live destination
   * on every use. A missing check never authorizes an older upload. */
  confirmLegacyUpload?(caller: DriveCaller, uploadId: string, token: string): Promise<DriveResult<boolean>>;
  resumeTransfer(caller: DriveCaller, input: ResumeTransfer): Promise<DriveResult<DriveUploadTicket>>;
  discardTransfer(caller: DriveCaller, id: string, revision: number): Promise<DriveResult<null>>;
  /**
   * The parts of an upload `startUpload` began, sent by the app as its Worker received them from the page,
   * so the page talks only to its own origin (ADR 0050). The ticket's credential authorises them, as on
   * `PUT /v1/uploads/:id/parts/:n`; a part sent again replaces it, which is how an upload resumes.
   */
  putPart(uploadId: string, token: string, n: number, bytes: Uint8Array): Promise<DriveResult<{ n: number; bytes: number }>>;
  /** A live, authorized completed ticket names the submitted file and version, even after a later save. */
  uploadStatus(uploadId: string, token: string): Promise<DriveResult<{ status: string; parts: number; received: number[]; expiresAt: string; fileId?: string; versionId?: string }>>;
  /** One folder and, for an editor, its grants (the share sheet lists and ends them). */
  getFolder(caller: DriveCaller, folderId: string, purpose?: "picker"): Promise<DriveResult<DriveFolder & { pickerAllowed?:true; libraryRole?:import("./files-library-roles.js").FileLibraryRole; writable?:boolean;shares: DriveShare[] }>>;
  /** Retry only for the submitted version. A superseded member upload returns conflict. */
  completeUpload(uploadId: string, token: string): Promise<DriveResult<DriveFile>>;
  abortUpload(uploadId: string, token: string): Promise<DriveResult<null>>;
  rename(caller: DriveCaller, fileId: string, name: string): Promise<DriveResult<null>>;
  move(caller: DriveCaller, fileId: string, folderId: string | null): Promise<DriveResult<null>>;
  trash(caller: DriveCaller, fileId: string): Promise<DriveResult<null>>;
  restore(caller: DriveCaller, fileId: string): Promise<DriveResult<null>>;
  /**
   * Delete forever, from the trash only. People only. `lastCopy` is true when no other live file the caller
   * can see in the workspace holds the same bytes (SHA-256), so this deleted the last copy they know of.
   */
  deleteTrash(caller: DriveCaller, items: { id: string; trashedAt: string }[]): Promise<DriveResult<{ items: number; pending: boolean }>>;
  purge(caller: DriveCaller, fileId: string): Promise<DriveResult<{ lastCopy: boolean }>>;
  versionAction(caller:DriveCaller, fileId:string, versionId:string, action:VersionAction, app?:string):Promise<DriveResult<null>>;
  restoreVersion(caller: DriveCaller, fileId: string, versionId: string): Promise<DriveResult<null>>;
  share(caller: DriveCaller, fileId: string, input: { grantee: DriveGrantee; role: DriveRole; expiresAt?: string;message?:string }): Promise<DriveResult<{ shareId: string; linkUrl?: string }>>;
  unshare(caller: DriveCaller, shareId: string): Promise<DriveResult<null>>;
  /** A file's thumbnail (WebP), under the same check as its bytes: not_found when there is none or the caller may not read the file. */
  thumbnail(caller: DriveCaller, fileId: string, version?: string): Promise<DriveResult<{ bytes: Uint8Array; mediaType: string }>>;
  /**
   * Make a file request on a folder (ADR 0053 decision 18): an upload-only link. Answers its token once; only
   * its digest is kept. The caller must be able to make a link there; ends within 30 days.
   */
  requestFiles(caller: DriveCaller, folderId: string, input: DriveRequestInput): Promise<DriveResult<{ shareId: string; token: string; expiresAt: string }>>;
  /** An expiring read-only folder link can browse live descendants and read a current version. */
  folderLink(at: DriveRequestAt, folder?: string, cursor?: string): Promise<DriveResult<FolderLinkPage>>;
  folderLinkContent(at: DriveRequestAt, file: string, options: DriveReadOptions): Promise<DriveResult<Response>>;
  /** What a file request's holder may know: the folder's name and the request's note. Anything else is not_found. */
  fileRequest(at: DriveRequestAt): Promise<DriveResult<DriveFileRequest>>;
  /** Begin an upload through a file request: always a new file in its folder. Parts, status, finish and abort follow, each with the request's token. */
  startRequestUpload(at: DriveRequestAt, input: { name: string; bytes: number; mediaType?: string }): Promise<DriveResult<DriveUploadTicket>>;
  requestPutPart(at: DriveRequestAt, uploadId: string, token: string, n: number, bytes: Uint8Array): Promise<DriveResult<{ n: number; bytes: number }>>;
  requestUploadStatus(at: DriveRequestAt, uploadId: string, token: string): Promise<DriveResult<{ status: string; parts: number; received: number[]; expiresAt: string }>>;
  completeRequestUpload(at: DriveRequestAt, uploadId: string, token: string): Promise<DriveResult<DriveRequestReceipt>>;
  abortRequestUpload(at: DriveRequestAt, uploadId: string, token: string): Promise<DriveResult<null>>;
  /** A bounded selection streamed from R2 under the caller's current grants. */
  archive(caller: DriveCaller, files: string[]|import("./files-archive.js").ArchivePart|import("./files-preservation.js").HeldArchive): Promise<DriveResult<Response>>;
  /** Signed-in, version-pinned streaming content. No public URL or bearer token. */
  content(caller: DriveCaller, fileId: string, opts: DriveReadOptions): Promise<DriveResult<Response>>;
  /** A short-lived URL the page can put in an `<img>` or a download link. */
  contentUrl(caller: DriveCaller, fileId: string, opts?: { download?: boolean }): Promise<DriveResult<{ url: string; expiresAt: string }>>;
  usage(caller: DriveCaller): Promise<DriveUsage>;
  storage(caller: DriveCaller): Promise<DriveResult<DriveStorage>>;
  setQuota(caller: DriveCaller, bytes: number, expected?: number): Promise<DriveResult<null>>;
  /** Only the first-party Files picker calls this after checking the target installation. */
  attach(caller: DriveCaller, fileId: string, versionId: string, app: string): Promise<DriveResult<DriveFile>>;
  /**
   * Copy a file (ADR 0053 decision 20) into a folder or the top of a space the caller may add to, in the same
   * workspace. The copy reads the same stored bytes, so it adds nothing to the workspace's storage.
   */
  copy(caller: DriveCaller, fileId: string, into: { drop?:import("./files-drop.js").DropApproval; space: DriveSpace; folderId: string | null;versionId?:string }): Promise<DriveResult<DriveFile>>;
  /** Plan copying a folder with everything in it: changes nothing; `applyPlan` makes the copies the plan lists. */
  planCopy(caller: DriveCaller, folderId: string, into: { drop?:import("./files-drop.js").DropApproval; space: DriveSpace; folderId: string | null }): Promise<DriveResult<DriveCopyPlan>>;
  /** Apply a plan its caller made, exactly as planned (ADR 0053 decision 17). */
  applyPlan(caller: DriveCaller, plan: { plan: string; digest: string; count: number }): Promise<DriveResult<{ applied: number; skipped: number; reasons: string[]; undo: { plan: string; digest: string; count: number } }>>;
  /** A short-lived URL that downloads a folder as one zip (decision 21): the files the caller may read in it, as they are when it is made. */
  zipUrl(caller: DriveCaller, folderId: string): Promise<DriveResult<{ url: string; expiresAt: string; files: number; left: number }>>;
  /** Whether deleting a trashed file forever would delete the last copy of its bytes the caller can see, asked before purging (decision 22). */
  purgeCheck(caller: DriveCaller, fileId: string): Promise<DriveResult<{ lastCopy: boolean }>>;
  /**
   * What happened to a file, or to a folder and what is directly in it, or, for an owner or admin with no
   * target, across the workspace (decision 23). Newest first, a page at a time.
   */
  activity(caller: DriveCaller, at: { target?: string; cursor?: string }): Promise<DriveResult<DriveActivityPage>>;
  /** Turn edit links on or off for the workspace (decision 24). Owners and admins; off ends every edit link. */
  setEditLinks(caller: DriveCaller, on: boolean): Promise<DriveResult<null>>;
  /** What an edit link's holder may know: the file's name, size and type, and when the link ends. */
  editLink(at: DriveRequestAt): Promise<DriveResult<DriveEditLink>>;
  /** Begin a new version through an edit link. Parts, status, finish and abort are the file request's, with the link's token. */
  startEditUpload(at: DriveRequestAt, input: { bytes: number; mediaType?: string }): Promise<DriveResult<DriveUploadTicket>>;
  /** Ask Stored to remember a folder, or to forget it (decision 26). Whoever may make a link there. */
  rememberFolder(caller: DriveCaller, folderId: string, on: boolean): Promise<DriveResult<null>>;
  accountsEvent(envelope: unknown): Promise<{ applied: boolean }>;
}

// ---- a file's room -------------------------------------------------------------

/**
 * Who opens a file's room (ADR 0073): a person or an agent the collab service verified, asked about as
 * themselves. An agent reaches what the file gives it (the workspace space, or a share to it), never what the
 * person who mentioned it could.
 */
export type DriveRoomCaller = { kind: "person"; orgId: string; userId: string; role: "owner" | "admin" | "member" } | { kind: "agent"; orgId: string; agentId: string };

/** What a file's room needs to know: how far the caller reaches the file, whether it is in the trash, and its versions. */
export interface DriveRoomAccess {
  role: "viewer" | "commenter" | "editor" | "manager";
  /** The room is read only: the file is in the trash, or its space is an archive (a deleted team's, ADR 0053 decision 19). */
  trashed: boolean;
  /** Newest first. */
  versionIds: string[];
}

/** List and inbox visibility only. Detailed reads, joins and writes use roomAccess. */
export type DriveRoomSummary = Pick<DriveRoomAccess, "role" | "trashed"> & { id: string };

/**
 * Drive's answer for the collab service (`DriveStore.roomAccess`, over a service binding). `not_found` when the
 * file is gone or the caller cannot read it. Asked on every join and every write, so a share ended reaches the
 * room within the service's short cache.
 */
export interface DriveRoomAuthority {
  roomAccess(caller: DriveRoomCaller, fileId: string): Promise<DriveResult<DriveRoomAccess>>;
  roomAccessPage?(caller: Extract<DriveRoomCaller, {kind:"person"}>, fileIds: string[]): Promise<DriveResult<DriveRoomSummary[]>>;
}
