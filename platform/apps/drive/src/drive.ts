import { takeFiles, takeFolders } from "./delete-queue.js";
import { currentActor } from "./current.js";
import { throttle } from "./inbox.js";
import { continueSections, firstTextBytes, indexSections, searchableBytes } from "./text-sections.js";
import { beginProduct, publishProduct } from "./products.js";
import { agentPageAccess,pageAccess,type PageAccess } from "./page-access.js";
import { policy as sharingPolicy,requireLinks,stillInvited,type Guest } from "./guest.js";
import {
  renditionFormat,
  ACCOUNTS_EVENT_DATA,
  ACCOUNTS_EVENT_TYPES,
  membershipChangeApplies,
  DRIVE_APP,
  DRIVE_APP_SCOPE,
  DRIVE_BULK_MAX_ITEMS,
  DRIVE_BULK_PLAN_SECONDS,
  DRIVE_BULK_UNDO_DAYS,
  DRIVE_COPY_MAX_ITEMS,
  DRIVE_DEFAULT_QUOTA,
  DRIVE_EVENT_DATA,
  DRIVE_EVENT_TYPES,
  DRIVE_FREE_BYTES,
  type DriveRoomSummary,
  DRIVE_MICROS_PER_GIB_MONTH,
  type DriveReadOptions,
  type FilesTransfers,
  type ResumeTransfer,
  type DriveUsage,
  DRIVE_INDEX_TEXT_BYTES,
  DRIVE_MAX_DEPTH,
  DRIVE_MAX_FILE_BYTES,
  DRIVE_MAX_LINK_DAYS,
  DRIVE_MEMORY_APP,
  DRIVE_ACTIVITY_PAGE,
  DRIVE_MAX_EDIT_LINK_DAYS,
  DRIVE_EDIT_LINK_UPLOADS,
  DRIVE_MAX_VERSIONS,
  DRIVE_PART_BYTES,
  DRIVE_READ_SCOPE,
  DRIVE_REQUEST,
  DRIVE_SIGNED_URL_SECONDS,
  DRIVE_TRASH_DAYS,
  DRIVE_UPLOAD_TTL_SECONDS,
  DRIVE_WRITE_SCOPE,
  DRIVE_ZIP,
  DriveName,
  driveUrn,
  type DriveEventType,
  type DriveFile,
  type DriveListing,
  type DriveCaller,
  type FileVersionInfo,
  type HeldSubmission,
  type FileCollision,
  type FileAccess,
  type FileAccessSource,
  type VersionAction,
  type DriveFolder,
  type DriveGrantee,
  type DriveRole,
  type DriveShare,
  type DriveShareRole,
  type DriveSpace,
  type DriveActivity,
  type DriveActivityPage,
  type DriveEditLink,
  type DriveUploadTicket,
} from "@admetos/contracts";
import { outboundTraceparent } from "@admetos/sdk/trace";
import { z } from "zod";
import { objectKey, type BlobObject, type BlobStore } from "./blob.js";
import { builtinScanner, type Scanner } from "./scan.js";
import { createLogger } from "@admetos/sdk/trace";
import { fileDiagnostic } from "./diagnostics.js";
import { officePackage,type OcrEngine } from "./office-text.js";
import { officeParts } from "./office-parts.js";
import { supportedScan } from "./recognition.js";
import { pageMap, backfillLocations, emptyMap, type MappedText } from "./search-locations.js";
import { pdfText } from "./pdftext.js";
import { posterExtension, PREVIEW_MAX_BYTES, PREVIEW_TEXT_CHARS, previewKey, THUMBNAIL_MAX_BYTES, THUMBNAIL_TYPE, type Thumbnailer } from "./preview.js";
import { isImage, isText, sniff } from "./sniff.js";
import { PREVIEW_STAMP, type FullTextIndex, type SemanticIndex } from "./search.js";
import { contentResponse, parseRange } from "./content.js";
import { zipStream } from "./zip.js";
import {expireChecks} from "./label-checks.js";
import { checkRelocation,enforce, enforceTree, permissions, restricted } from "./delivery.js";
import { appMayFinish } from "./connections.js";
import { budgetAlerts } from "./budgets.js";
import type { FileLibraryRole } from "@admetos/contracts";
import { sweepHolds } from "./preservation.js";
import { publishCopy } from "./transfers.js";
import { treeSlotWrites, existingTreeFolder, isTreeConflict } from "./tree-transfer.js";
import { beginDrop, guardEarlierDestination, publishDrop, recoveryAudience, reviewReplacement } from "./drop.js";
import { beginExcerpts, publishExcerpts, sourceGuards } from "./source-access.js";
import { beginSync,publishSync } from "./sync.js";
import { reviewedWhen, type MoveSeal } from "./move-review.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId, randomText, sha256Hex } from "./util.js";

/**
 * Drive's core (ADR 0053). Every entry point takes a `Principal` the caller
 * already verified, resolves the node, checks the principal's level on it,
 * and changes D1 in one batch with the event and the audit row. Bytes go
 * through `BlobStore`; nothing here names R2.
 */
export interface Drive {
  visitor?:import("./visitor-mail.js").VisitorService | undefined;
  filePrincipal?: import("@admetos/contracts").FilesAuthorityBinding["principal"] | undefined;
  storageLocation?:Omit<NonNullable<DriveUsage["storageLocation"]>,"current">|undefined;
  preservationOrgs?: readonly string[] | undefined;
  coedit?:((key:string)=>import("./coedit-session.js").CoeditPort)|undefined;
  live?:import("./live-session.js").LiveSpace|undefined;
  fileTemplates?:((orgId:string)=>Promise<import("@admetos/contracts").FileTemplateOption[]>)|undefined;
  fileTarget?:((orgId:string,urn:string)=>Promise<import("@admetos/contracts").FileLinkTarget|null>)|undefined;
  fileInstallation?:((orgId:string,appId:string,origin:string)=>Promise<import("@admetos/contracts").InstalledFileProduct|null>)|undefined;
  db: D1Database;
  blobs: BlobStore;
  text: FullTextIndex;
  semantic?: SemanticIndex | undefined;
  scanner?: Scanner | undefined;
  requireScanner?:boolean;
  ocr?: OcrEngine | undefined;
  speech?: Pick<Fetcher,"fetch"> | undefined;
  vision?: Pick<Fetcher,"fetch"> | undefined;
  renderer?: import("./renditions.js").Renderer | undefined;
  /** Makes image thumbnails. Without one, images have none. */
  thumbnailer?: Thumbnailer | undefined;
  /** Runs work after the answer is sent (the Worker's `waitUntil`). Without it, the cron does the work. */
  defer?: ((work: Promise<unknown>) => void) | undefined;
  /** Drive's public origin: upload and content URLs are under it. */
  publicUrl: string;
  /** The key signed content URLs are made with (`DRIVE_URL_SECRET`). */
  urlSecret: string;
  now(): number;
}

export type Principal =
  | { kind: "person"; guest?:Guest; filesSession?: string; orgId: string; userId: string; role: "owner" | "admin" | "member"; personal: boolean; scopes: readonly string[]; consent?: string | undefined }
  | { kind: "agent"; orgId: string; agentId: string; scopes: readonly string[] }
  | { kind: "app"; orgId: string; appId: string; personal: boolean; selection?:{id:string;file:string} };

/** `link`: a file request acting for whoever holds it, by the request's share id. */
type Actor = { type: "user" | "agent" | "app" | "link" | "system"; id: string };

export class DriveError extends Error {
  constructor(
    readonly code: "preserved" | "not_found" | "invalid" | "forbidden" | "quota_exceeded" | "payment_required" | "too_large" | "conflict" | "upload_closed" | "blocked" | "unavailable" | "inspection_held" | "idempotency_conflict" | "rate_limited" | "copy_widens" | "link_exhausted",
    message: string,
  ) {
    super(message);
  }
}

const NONE = 0;
export const VIEWER = 1;
/**
 * A deleted team's space is a read-only archive (ADR 0053 decision 19): its owners and admins read it and
 * clear it out (trash, purge) and nothing else. Above a viewer so it may trash; below an editor so every other
 * change, which asks for an editor, is refused by the same check that grants it.
 */
const COMMENTER = 1.5;
const KEEPER = 2;
// Separate content editing from rearrangement, removal, internal sharing
// and file management. Public links and external access still require MANAGER.
export const CONTRIBUTE = 2.25;
const ARRANGE = 2.5;
const REMOVE = 2.75;
export const EDITOR = 3;
const LIBRARIAN = 3.5;
const MANAGER = 4;
const TEAM_LEVEL:Record<FileLibraryRole,number>={viewer:VIEWER,commenter:COMMENTER,contributor:CONTRIBUTE,organizer:ARRANGE,curator:REMOVE,editor:EDITOR,librarian:LIBRARIAN};
export function libraryRoleOf(level:number) {
  return (Object.keys(TEAM_LEVEL) as FileLibraryRole[]).find(role=>TEAM_LEVEL[role]===level);
}
export function libraryHint(kind:string,level:number) {
  const role=kind==="team" ? libraryRoleOf(level):undefined;
  return role?{libraryRole:role}:{};
}
function permits(level:number,need:number){
  // KEEPER is also used as the special archive cleanup operation. Active
  // libraries need a curator or higher to perform the same operation.
  return need===KEEPER ? level===KEEPER||level>=REMOVE : level>=need;
}
const ROLE_LEVEL: Record<DriveRole, number> = { viewer: VIEWER, commenter: COMMENTER, editor: EDITOR };

export function actorOf(p: Principal): Actor {
  return p.kind === "person" ? { type: "user", id: p.userId } : p.kind === "agent" ? { type: "agent", id: p.agentId } : { type: "app", id: p.appId };
}

export function canRead(p: Principal): boolean {
  return p.kind === "app" ? true : p.scopes.includes(DRIVE_READ_SCOPE) || p.scopes.includes(DRIVE_WRITE_SCOPE);
}
export function canWrite(p: Principal): boolean {
  return p.kind === "app" ? true : p.scopes.includes(DRIVE_WRITE_SCOPE);
}

// ---- rows ------------------------------------------------------------------

type SpaceKind = DriveSpace["kind"];

interface FileRow {
  delivery_epoch?:string|null;
  id: string;
  org_id: string;
  space_kind: SpaceKind;
  space_ref: string;
  folder_id: string | null;
  name: string;
  version: number;
  version_id: string;
  media_type: string;
  bytes: number;
  sha256: string;
  scan: "pending" | "clean" | "blocked";
  excerpt: string | null;
  thumbnail: number;
  /** Moved on by every change a person, agent or app makes; previews do not count. */
  revision: number;
  trashed_at: number | null;
  trashed_via: string | null;
  created_by_type: "user" | "agent" | "app" | "link";
  created_by: string;
  created_at: number;
  updated_at: number;
}
interface FolderRow {
  meeting?: number;
  limited_id: string|null;
  id: string;
  org_id: string;
  space_kind: SpaceKind;
  space_ref: string;
  parent_id: string | null;
  name: string;
  trashed_at: number | null;
  trashed_via: string | null;
  created_at: number;
  updated_at?: number | null;
  created_by_type: "user" | "agent" | "app";
  created_by: string;
  remember_by?: string | null;
}
interface UploadRow {
  web_resume: number;
  start_key: string | null;
  completing_at: number | null;
  account_copy:string|null;
  sync_review:string|null;
  drop_review:string|null;
  excerpt_refs:string|null;
  product_review:string|null;
  proposal_id:string|null;
  app_grant:string|null;
  guest_invite:string|null;
  scan_wait: number;
  scan_attempts:number;
  requires_engine:number;
  id: string;
  org_id: string;
  token_hash: string;
  space_kind: SpaceKind;
  space_ref: string;
  folder_id: string | null;
  name: string;
  declared_type: string | null;
  bytes: number;
  parts: number;
  parts_revision: number;
  replace_file_id: string | null;
  base_version_id: string | null;
  file_id: string;
  version_id: string;
  object_key: string;
  store_upload_id: string | null;
  head_hex: string | null;
  status: "open" | "completing" | "completed" | "aborted";
  by_type: "user" | "agent" | "app" | "link";
  by_id: string;
  by_role: "owner" | "admin" | "member" | null;
  trace_id: string | null;
  expires_at: number;
}

const iso = (ms: number) => new Date(ms).toISOString();

function spaceOf(kind: SpaceKind, ref: string): DriveSpace {
  return kind === "workspace" ? { kind } : kind === "private" ? { kind, userId: ref } : kind === "team" ? { kind, teamId: ref } : { kind, appId: ref };
}
export function spaceKey(s: DriveSpace): { kind: SpaceKind; ref: string } {
  return { kind: s.kind, ref: s.kind === "workspace" ? "" : s.kind === "private" ? s.userId : s.kind === "team" ? s.teamId : s.appId };
}

export function fileView(r: FileRow): DriveFile {
  return {
    id: r.id,
    urn: driveUrn("file", r.id),
    orgId: r.org_id,
    space: spaceOf(r.space_kind, r.space_ref),
    folderId: r.folder_id,
    name: r.name,
    mediaType: r.media_type,
    bytes: r.bytes,
    sha256: r.sha256,
    version: r.version,
    versionId: r.version_id,
    scan: r.scan,
    trashedAt: r.trashed_at === null ? null : iso(r.trashed_at),
    createdBy: { type: r.created_by_type, id: r.created_by },
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    excerpt: r.excerpt,
    thumbnail: r.thumbnail === 1,
  };
}
function folderView(r: FolderRow): DriveFolder {
  return { ...(r.meeting?{meeting:true as const}:{}), ...(r.limited_id?{limited:r.id===r.limited_id?"root" as const:"child" as const}:{}),id: r.id, urn: driveUrn("folder", r.id), orgId: r.org_id, space: spaceOf(r.space_kind, r.space_ref), parentId: r.parent_id, name: r.name, trashedAt: r.trashed_at === null ? null : iso(r.trashed_at), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at ?? r.created_at), createdBy: { type: r.created_by_type, id: r.created_by }, ...(r.remember_by ? { remembered: true as const } : {}) };
}

// ---- statements ------------------------------------------------------------

/** A condition a statement is written under, checked in the same transaction: an SQL expression and its values. */
type Guard = { when: string; args: unknown[] };

/** `ifVersion`: written only when that version row exists by then in the same batch, or when the guard holds. */
export function eventStmt(d: Drive, orgId: string, type: DriveEventType, subject: string, data: Record<string, unknown>, ifVersion?: string | Guard): D1PreparedStatement {
  // The schema is strict: a name, a type, a size or content cannot reach the bus.
  const parsed = DRIVE_EVENT_DATA[type].parse(data);
  const values = [newId("dev"), orgId, type, subject, JSON.stringify(parsed), outboundTraceparent() ?? null, d.now()];
  if (ifVersion === undefined) return d.db.prepare("INSERT INTO outbox (id, org_id, type, subject, data, trace_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(...values);
  if (typeof ifVersion === "object") return d.db.prepare(`INSERT INTO outbox (id, org_id, type, subject, data, trace_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${ifVersion.when}`).bind(...values, ...ifVersion.args);
  return d.db.prepare("INSERT INTO outbox (id, org_id, type, subject, data, trace_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM file_version WHERE id = ?)").bind(...values, ifVersion);
}
/** `ifVersion`: written only when that version row exists by then (and, given a key, reads that object). */
export function auditStmt(d: Drive, orgId: string, actor: Actor, action: string, target: string, detail: Record<string, string | number | null> = {}, ifVersion?: string | { id: string; key: string } | Guard): D1PreparedStatement {
  const values = [newId("aud"), d.now(), orgId, actor.type, actor.id, action, target, JSON.stringify(detail), outboundTraceparent() ?? null];
  const insert = "INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)";
  if (ifVersion === undefined) return d.db.prepare(`${insert} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...values);
  if (typeof ifVersion === "object" && "when" in ifVersion) return d.db.prepare(`${insert} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${ifVersion.when}`).bind(...values, ...ifVersion.args);
  if (typeof ifVersion === "string") return d.db.prepare(`${insert} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM file_version WHERE id = ?)`).bind(...values, ifVersion);
  return d.db.prepare(`${insert} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM file_version WHERE id = ? AND object_key = ?)`).bind(...values, ifVersion.id, ifVersion.key);
}
const evActor = (a: Actor) => ({ type: a.type === "system" ? ("app" as const) : a.type, id: a.id });

function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
/** Record today's peak as it stands after the statements before it in the same batch. */
function peakStmt(d: Drive, orgId: string): D1PreparedStatement {
  return d.db
    .prepare("INSERT INTO storage_day (org_id, day, peak_bytes, statement_version) SELECT org_id, ?, used_bytes, 1 FROM org_usage WHERE org_id = ? ON CONFLICT (org_id, day) DO UPDATE SET peak_bytes = max(peak_bytes, excluded.peak_bytes)")
    .bind(utcDay(d.now()), orgId);
}

// ---- workspaces and access ----------------------------------------------------

/** A workspace's usage row, made on first touch: a personal Drive needs no setup. */
export async function ensureOrg(d: Drive, orgId: string, personal: boolean): Promise<void> {
  await d.db.prepare("INSERT OR IGNORE INTO org_usage (org_id, personal, quota_bytes) VALUES (?, ?, ?)").bind(orgId, personal ? 1 : 0, personal ? DRIVE_DEFAULT_QUOTA.personal : DRIVE_DEFAULT_QUOTA.team).run();
}

async function ancestors(d: Drive, folderId: string | null): Promise<FolderRow[]> {
  if (!folderId) return [];
  const { results } = await d.db
    .prepare(
      `WITH RECURSIVE chain(id, depth) AS (SELECT ?, 0 UNION ALL SELECT f.parent_id, chain.depth + 1 FROM folder f JOIN chain ON f.id = chain.id WHERE f.parent_id IS NOT NULL AND chain.depth < ${DRIVE_MAX_DEPTH})
       SELECT folder.* FROM chain JOIN folder ON folder.id = chain.id ORDER BY chain.depth`,
    )
    .bind(folderId)
    .all<FolderRow>();
  return results;
}

interface Node {
  kind: "file" | "folder";
  id: string;
  org_id: string;
  space_kind: FileRow["space_kind"];
  space_ref: string;
  parent: string | null;
}

/** What `p` may do with `node`: nothing, view, edit, or manage (share outside, empty the trash). */
export function roleFor(level:number): DriveRole|"none" {
  if (level>=CONTRIBUTE) return "editor";
  if (level===COMMENTER) return "commenter";
  return level>=VIEWER?"viewer":"none";
}
async function levelOn(d: Drive, p: Principal, node: Node, sources?:FileAccessSource[], inherited?:Map<number,string>, facts?:PageAccess): Promise<number> {
  if((p.kind!=="person"||p.orgId!==node.org_id)&&!node.id.startsWith("root:")&& (await restricted(d,p,node.org_id,[node.id],p.kind==="person"?["external"]:["apps"],true)).size)return NONE;
  return effectiveLevel(d,p,node,sources,inherited,facts);
}

// Only after the delivery policy check, either on this item or on the
// entire same-workspace page containing it.
async function effectiveLevel(d: Drive, p: Principal, node: Node, sources?:FileAccessSource[], inherited?:Map<number,string>, facts?:PageAccess): Promise<number> {
  if(p.kind==="app"&&p.selection)return p.orgId===node.org_id&&p.selection.file===node.id&&node.kind==="file"?EDITOR:NONE;
  if(p.kind==="person"&&p.guest)return p.guest.item===node.id && p.orgId===node.org_id ? ROLE_LEVEL[p.guest.role]:NONE;
  let base = NONE;
  let ceiling = MANAGER;
  if (node.space_kind === "team") {
    // One read for the team: whether it was deleted, and whether `p` is in it.
    const team = facts ? (facts.known ? facts : null) : await d.db
      .prepare("SELECT deleted_at, (SELECT m.library_role FROM team_member m WHERE m.org_id = team.org_id AND m.team_id = team.team_id AND m.user_id = ?) AS member FROM team WHERE org_id = ? AND team_id = ?")
      .bind(p.kind === "person" ? p.userId : "", node.org_id, node.space_ref)
      .first<{ deleted_at: number | null; member: FileLibraryRole|null }>();
    // A deleted team's space is an archive: its owners and admins keep it, and nothing else reaches it, not a
    // share or a link made before or after, so nothing can open it again.
    if (team && team.deleted_at !== null) {
      const keeper=p.kind==="person" && p.orgId===node.org_id && p.role!=="member";
      if (keeper) sources?.push({via:"archive",role:"viewer"});
      return keeper?KEEPER:NONE;
    }
    // A team Accounts named: its owners and admins manage it, its members edit it as their newest footing
    // says. Anyone else, and any team Drive never heard of, reaches nothing but what is shared with them.
    if (team && p.kind === "person" && p.orgId === node.org_id) {
      if(p.role!=="member") base=MANAGER;
      else if(team.member) {
        base=TEAM_LEVEL[team.member]??NONE;
        // An explicit team role is a ceiling within this library. A direct
        // editor grant made before a demotion cannot widen the member’s role.
        if(team.member!=="editor"){
          if(!sources) return base;
          // For a review include redundant direct and parent grants as well.
          // They stay visible so managers can remove them before a role change.
          ceiling=base;
        }
      }
    }
  } else if (p.orgId === node.org_id) {
    if (p.kind === "person") {
      const manager = p.role === "owner" || p.role === "admin";
      if (node.space_kind === "workspace") base = manager ? MANAGER : EDITOR;
      else if (node.space_kind === "private") {
        if (node.space_ref === p.userId) base = MANAGER;
        else if (manager && (facts ? !!facts.departed : await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(node.org_id, node.space_ref).first())) base = MANAGER;
      } else if (manager) base = MANAGER;
    } else if (p.kind === "agent") {
      if (node.space_kind === "workspace") base = EDITOR;
    } else if (node.space_kind === "app" && node.space_ref === p.appId) base = MANAGER;
  }
  // No share grants more than EDITOR, so there is no reason to walk the
  // parent chain for a workspace member or another existing editor.
  const initial=roleFor(base);
  if (initial!=="none") sources?.push({via:node.space_kind,role:initial});
  if ((base >= EDITOR && !sources) || p.kind === "app") return base;
  if (facts) return facts.grant_role ? Math.max(base,ROLE_LEVEL[facts.grant_role]) : base;
  const targets = [node.id, ...(await ancestors(d, node.parent)).map((f) => f.id)];
  const marks = targets.map(() => "?").join(",");
  const { results } = await d.db
    .prepare(`SELECT id, target_id, grantee_kind, grantee_id, role, expires_at FROM share WHERE target_id IN (${marks}) AND grantee_kind <> 'link' AND (expires_at IS NULL OR expires_at > ?)
      AND (grantee_kind<>'team' OR EXISTS(SELECT 1 FROM team_member m JOIN team t ON t.org_id=m.org_id AND t.team_id=m.team_id
        WHERE m.user_id=? AND m.org_id=share.org_id AND m.team_id=share.grantee_id AND t.deleted_at IS NULL))`)
    .bind(...targets, d.now(),p.kind==="person" ? p.userId : "")
    .all<{ id: string; target_id:string; grantee_kind: string; grantee_id: string; role: DriveRole; expires_at:number|null }>();
  for (const s of results) {
    let reaches = false;
    if (p.kind === "person" && p.orgId === node.org_id) reaches = s.grantee_kind==="team" || (s.grantee_kind === "person" && s.grantee_id === p.userId) || (s.grantee_kind === "workspace" && s.grantee_id === p.orgId);
    // Another workspace's member reads only through a grant to their workspace, named as consent (ADR 0002).
    else if (p.kind === "person") reaches = s.grantee_kind === "workspace" && s.grantee_id === p.orgId && p.consent === s.id;
    else if (p.kind === "agent" && p.orgId === node.org_id) reaches = s.grantee_kind === "agent" && s.grantee_id === p.agentId;
    if (reaches) {
      base = Math.max(base, ROLE_LEVEL[s.role]);
      if(sources && s.target_id!==node.id) inherited?.set(sources.length,s.target_id);
      sources?.push({
        role:s.role,via:s.grantee_kind==="team"?(s.target_id===node.id?"teamGrant":"teamFolder"):s.target_id!==node.id?"folder":s.grantee_kind==="workspace"?"group":"direct",
        ...(s.target_id===node.id?{grant:s.id}:{}),...(s.expires_at===null?{}:{expiresAt:iso(s.expires_at)}),
      });
    }
  }
  return Math.min(base,ceiling);
}

const fileNode = (f: Pick<FileRow, "id" | "org_id" | "folder_id" | "space_kind" | "space_ref">): Node => ({ kind: "file", id: f.id, org_id: f.org_id, space_kind: f.space_kind, space_ref: f.space_ref, parent: f.folder_id });
const folderNode = (f: FolderRow): Node => ({ kind: "folder", id: f.id, org_id: f.org_id, space_kind: f.space_kind, space_ref: f.space_ref, parent: f.parent_id });

async function fileRow(d: Drive, id: string): Promise<FileRow | null> {
  return d.db.prepare("SELECT * FROM file WHERE id = ? AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=file.id)").bind(id).first<FileRow>();
}
async function folderRow(d: Drive, id: string): Promise<FolderRow | null> {
  return d.db.prepare("SELECT *, EXISTS(SELECT 1 FROM files_project WHERE folder_id=folder.id) meeting FROM folder WHERE id = ? AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=folder.id)").bind(id).first<FolderRow>();
}

/** The file, if `p` reaches it at `need` or better. Anything less is "not found": existence is information. */
export async function deliveryLevel(d:Drive,p:Principal,id:string):Promise<number>{
  return (id.startsWith("fld_")?await folderFor(d,p,id,VIEWER):await fileFor(d,p,id,VIEWER)).level;
}

export async function fileFor(d: Drive, p: Principal, id: string, need: number): Promise<{ file: FileRow; level: number }> {
  const file = /^fil_[A-Za-z0-9]{16,40}$/.test(id) ? await fileRow(d, id) : null;
  if (!file || (need > VIEWER ? !canWrite(p) : !canRead(p))) throw new DriveError("not_found", "No such file");
  const level = await levelOn(d, p, fileNode(file));
  if (level < VIEWER) throw new DriveError("not_found", "No such file");
  if (!permits(level,need)) throw new DriveError("forbidden", "You may not change this file");
  return { file, level };
}
async function folderFor(d: Drive, p: Principal, id: string, need: number): Promise<{ folder: FolderRow; level: number }> {
  const folder = /^fld_[A-Za-z0-9]{16,40}$/.test(id) ? await folderRow(d, id) : null;
  if (!folder || (need > VIEWER ? !canWrite(p) : !canRead(p))) throw new DriveError("not_found", "No such folder");
  const level = await levelOn(d, p, folderNode(folder));
  if (level < VIEWER) throw new DriveError("not_found", "No such folder");
  if (!permits(level,need)) throw new DriveError("forbidden", "You may not change this folder");
  return { folder, level };
}

/** Read a directory's own role without reading its children or assuming
 * that a reader can add items to a team root. */
export async function shortcutDestination(d: Drive, p: Extract<Principal, {kind:"person"}>, location: string) {
  const missing = () => new DriveError("not_found","Location unavailable");
  if (!canRead(p) || p.guest || p.consent) throw missing();
  let level:number;
  if(location.startsWith("fld_")){
    const found = await folderFor(d,p,location,VIEWER);
    if(found.folder.org_id!==p.orgId || found.folder.trashed_at!==null || found.folder.space_kind==="app") throw missing();
    level=found.level;
  } else {
    if(p.personal && location!=="workspace")throw missing();
    const space:DriveSpace = location==="workspace"?{kind:"workspace"}:location==="private"?{kind:"private",userId:p.userId}
      :{kind:"team",teamId:location.slice(5)};
    const key=spaceKey(space);
    level=await levelOn(d,p,{kind:"folder",id:"root:"+key.kind+":"+key.ref,org_id:p.orgId,space_kind:key.kind,space_ref:key.ref,parent:null});
    if(level<VIEWER)throw missing();
  }
  const shared=!p.personal && location!=="private";
  const write=canWrite(p)&&shared;
  return {shared,create:write&&level>=CONTRIBUTE,manage:write&&level>=REMOVE,cleanup:write&&level>=LIBRARIAN};
}

/** The space `p` writes into when it names `space` and `folderId`, checked. An app always writes into its own. */
export async function placeFor(d: Drive, p: Principal, space: DriveSpace | undefined, folderId: string | null): Promise<{ kind: FileRow["space_kind"]; ref: string; folderId: string | null }> {
  if (!canWrite(p)) throw new DriveError("forbidden", "This token cannot write to Files");
  if (folderId) {
    const { folder } = await folderFor(d, p, folderId, CONTRIBUTE);
    if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
    return { kind: folder.space_kind, ref: folder.space_ref, folderId };
  }
  const s = p.kind === "app" ? ({ kind: "app", appId: p.appId } as const) : (space ?? ({ kind: "workspace" } as const));
  const key = spaceKey(s);
  const level = await levelOn(d, p, { kind: "folder", id: `root:${key.kind}:${key.ref}`, org_id: p.orgId, space_kind: key.kind, space_ref: key.ref, parent: null });
  // A team's space is as hidden as anything else out of reach: one answer whether or not the team exists.
  if (key.kind === "team" && level < VIEWER) throw new DriveError("not_found", "No such space");
  if (level < CONTRIBUTE) throw new DriveError("forbidden", "You may not add files there");
  return { kind: key.kind, ref: key.ref, folderId: null };
}

/**
 * SQL true when the row aliased `t` (a file, folder or upload) lies in a deleted team's space: the same archive
 * `levelOn` answers, for the few paths that hold no principal (a link, an upload finishing, a share listing).
 */
const archivedSql = (t: string) => `(${t}.space_kind = 'team' AND EXISTS (SELECT 1 FROM team a WHERE a.org_id = ${t}.org_id AND a.team_id = ${t}.space_ref AND a.deleted_at IS NOT NULL))`;

// ---- folders ---------------------------------------------------------------

export async function limitedFolder(d:Drive,p:Principal,location:string,name:string){
  if(p.kind!=="person" || p.personal || p.guest) throw new DriveError("forbidden","Limited folders are for team workspaces");
  const parent=location.startsWith("fld_")?location:null;
  const space:DriveSpace=location.startsWith("team:")?{kind:"team",teamId:location.slice(5)}:{kind:"workspace"};
  const place=await placeFor(d,p,space,parent);
  if(location==="private" || !["workspace","team"].includes(place.kind))throw new DriveError("invalid","Choose a workspace or team location");
  const result=await buildFolder(d,p,{space:{kind:"private",userId:p.userId},parentId:null,name},location);
  return {id:result.id};
}
export async function createFolder(d: Drive, p: Principal, input: { drop?:import("@admetos/contracts").DropApproval; space?: DriveSpace; parentId: string | null; name: string }): Promise<DriveFolder> {
  return buildFolder(d,p,input);
}
async function buildFolder(d: Drive, p: Principal, input: { drop?:import("@admetos/contracts").DropApproval; space?: DriveSpace; parentId: string | null; name: string },anchor?:string): Promise<DriveFolder> {
  const name = DriveName.safeParse(input.name);
  if (!name.success) throw new DriveError("invalid", "A folder needs a name without slashes");
  await ensureOrg(d, p.orgId, p.kind !== "agent" && p.personal);
  const place = await placeFor(d, p, input.space, input.parentId);
  const drop=input.drop?await beginDrop(d,p,place,input.drop,undefined,"folder"):undefined;
  if(input.drop?.tree){
    const previous=await existingTreeFolder(d,input.drop,p.orgId,place.folderId,name.data);
    if(previous){
      const found=await folderFor(d,p,previous,CONTRIBUTE);
      if(found.folder.trashed_at!==null||found.folder.parent_id!==place.folderId||found.folder.name!==name.data||
         found.folder.space_kind!==place.kind||found.folder.space_ref!==place.ref)throw new DriveError("conflict","Check the original upload folder");
      return folderView(found.folder);
    }
  }
  if (place.folderId && (await ancestors(d, place.folderId)).length >= DRIVE_MAX_DEPTH - 1) throw new DriveError("invalid", "Folders nest at most 32 deep");
  const id = newId("fld");
  const actor = actorOf(p);
  await d.db.batch([
    ...(drop?.guards??[]),
    ...treeSlotWrites(d,input.drop,"folder",id,name.data),
    d.db
      .prepare("INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at,drop_batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,?)")
      .bind(id, p.orgId, place.kind, place.ref, place.folderId, name.data, actor.type, actor.id, d.now(),drop?.batch??null),
    ...(anchor?[
      d.db.prepare("UPDATE folder SET limited_id=id WHERE id=?").bind(id),
      d.db.prepare("INSERT INTO files_anchor(root,org_id,location,created_by,created_at) VALUES (?,?,?,?,?)").bind(id,p.orgId,anchor,actor.id,d.now()),
      auditStmt(d,p.orgId,actor,"folder.limited",id),
    ]:[]),
    eventStmt(d, p.orgId, DRIVE_EVENT_TYPES.folderCreated, driveUrn("folder", id), { org: p.orgId, folderId: id, space: place.kind, by: evActor(actor) }),
    auditStmt(d, p.orgId, actor, "folder.created", id),
  ]).catch(err=>{
    if(isTreeConflict(err))throw new DriveError("conflict","Review the current upload destination and sharing again");
    throw err;
  });
  return folderView((await folderRow(d, id))!);
}

// ---- uploads ---------------------------------------------------------------

/** Resolve exact destinations beyond the first visible page. Return the newest
 * match and multiplicity, so an ambiguous replacement can never be implicit. */
export async function preflight(d:Drive,p:Principal,input:{folder:string|null;space:string;names:string[];reviewReplacement?:true}):Promise<FileCollision[]> {
  if (p.kind!=="person") throw new DriveError("forbidden","Only people can upload here");
  const space:DriveSpace=input.space==="private"?{kind:"private",userId:p.userId}:
    input.space==="workspace"?{kind:"workspace"}:{kind:"team",teamId:input.space.slice(5)};
  const target=await placeFor(d,p,space,input.folder);
  const names=JSON.stringify(input.names.map(n=>n.trim()));
  const rows=await d.db.prepare(`WITH matches AS (
    SELECT id,name,version_id,bytes,updated_at FROM file
      WHERE org_id=?1 AND space_kind=?2 AND space_ref=?3 AND folder_id IS ?4 AND trashed_at IS NULL
        AND scan='clean' AND name COLLATE NOCASE IN (SELECT value FROM json_each(?5))
    UNION ALL SELECT id,name,NULL,NULL,coalesce(updated_at,created_at) FROM folder
      WHERE org_id=?1 AND space_kind=?2 AND space_ref=?3 AND parent_id IS ?4 AND trashed_at IS NULL
        AND name COLLATE NOCASE IN (SELECT value FROM json_each(?5))
    ), ranked AS (
      SELECT *,count(*) OVER(PARTITION BY lower(name)) AS copies,
        row_number() OVER(PARTITION BY lower(name) ORDER BY updated_at DESC,id) AS n FROM matches
    ) SELECT * FROM ranked WHERE n=1`).bind(p.orgId,target.kind,target.ref,target.folderId,names)
      .all<{id:string;name:string;version_id:string|null;bytes:number|null;updated_at:number;copies:number}>();
  return Promise.all(rows.results.map(async r=>{
    const audience=input.reviewReplacement&&r.version_id&&r.copies===1?await reviewReplacement(d,p,r.id,r.version_id,target.folderId):undefined;
    return {id:r.id,name:r.name,updatedAt:iso(r.updated_at),matches:r.copies,
      ...(audience?{audience}:{}),...(r.version_id?{versionId:r.version_id,bytes:r.bytes!}:{})};
  }));
}

export function budgetError(e:unknown){
 const message=String(e);
 if(message.includes("team_move_stale"))return new DriveError("conflict","The library changed. Review the destination again.");
 if(message.includes("files_space_full"))return new DriveError("quota_exceeded","The destination has reached its storage budget");
 if(message.includes("files_org_full"))return new DriveError("quota_exceeded","This workspace has reached its storage limit");
 if(message.includes("files_org_closed"))return new DriveError("not_found","This workspace is being deleted");
 if(message.includes("files_hold_unpaid"))return new DriveError("payment_required","Storage past the free allowance needs a wallet balance");
 if(message.includes("files_request_full"))return new DriveError("quota_exceeded","This request takes no more files");
 if(message.includes("files_edit_full"))return new DriveError("link_exhausted",`This link takes at most ${DRIVE_EDIT_LINK_UPLOADS} uploads`);
 return e;
}
// Avoid even opening a multipart object for an upload known not to fit.
// The authoritative check is atomic with the upload row below.
async function checkRoom(d:Drive,orgId:string,bytes:number){
  const u = await d.db.prepare("SELECT used_bytes, reserved_bytes, quota_bytes, writes_held, deleting FROM org_usage WHERE org_id = ?").bind(orgId).first<{ used_bytes: number; reserved_bytes: number; quota_bytes: number; writes_held: number; deleting: number }>();
  if (!u || u.deleting) throw new DriveError("not_found", "This workspace is being deleted");
  if (u.used_bytes + u.reserved_bytes + bytes > u.quota_bytes) throw new DriveError("quota_exceeded", "This workspace has reached its storage limit");
  if(u.writes_held && u.used_bytes+u.reserved_bytes+bytes>DRIVE_FREE_BYTES)throw new DriveError("payment_required","Storage past the free allowance needs a wallet balance");
}

function uploadLimit(d:Drive){
  return Math.min(DRIVE_MAX_FILE_BYTES,d.scanner?.maxFileBytes??DRIVE_MAX_FILE_BYTES);
}
function checkSize(d:Drive,size:number){
  const max=uploadLimit(d);
  if(size>max)throw new DriveError("too_large",max===DRIVE_MAX_FILE_BYTES?"A file may be at most 5 GiB":"File inspection allows up to "+(max/1024**2)+" MiB per file");
}

function lockConflict(err:unknown):never {
  if (String(err).includes("files_content_locked")) throw new DriveError("conflict","Unlock the file first");
  throw err;
}

// Fail before reserving storage. The version trigger rechecks at publication,
// which also covers links, long-running transfers and older integrations.
async function checkContentLock(d:Drive,id:string,p?:Principal,base?:string){
  const lock=await d.db.prepare("SELECT holder,mode,version_id,token FROM files_content_lock WHERE file_id=? AND (expires_at IS NULL OR expires_at>?)")
    .bind(id,d.now()).first<{holder:string;mode:string;version_id:string;token:string}>();
  if(!lock)return;
  if(lock.mode==="checkout"&&p?.kind==="person"&&!p.guest&&p.userId===lock.holder&&base===lock.version_id)return lock.token;
  throw new DriveError("conflict","Unlock the file or check in the current revision first");
}

export async function startUpload(
  d: Drive,
  p: Principal,
  input: { space?: DriveSpace; folderId?: string | null; name: string; bytes: number; mediaType?: string | undefined; replaceFileId?: string | undefined; baseVersionId?: string; checkoutToken?: string; resumable?: boolean; startIntent?: string; drop?:import("@admetos/contracts").DropApproval; sync?:import("@admetos/contracts").SyncUpload; product?: import("@admetos/contracts").FileCreationApproval },
): Promise<DriveUploadTicket> {
  const name = DriveName.safeParse(input.name);
  if (!name.success) throw new DriveError("invalid", "A file needs a name without slashes");
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) throw new DriveError("invalid", "bytes must be a whole number");
  checkSize(d,input.bytes);
  await ensureOrg(d, p.orgId, p.kind !== "agent" && p.personal);
  if(input.mediaType==="application/x-age"&&(p.kind!=="person"||p.guest||input.product||
     !await d.db.prepare("SELECT 1 FROM files_accept_encrypted WHERE org_id=?").bind(p.orgId).first()))
    throw new DriveError("forbidden","Encrypted uploads are disabled in this workspace");
  if(p.kind==="app"&&p.selection&&(!input.baseVersionId||input.replaceFileId!==p.selection.file))throw new DriveError("forbidden","Select a current file to replace");
  if(p.kind==="person"&&p.guest&&(!input.replaceFileId||!input.baseVersionId||input.replaceFileId!==p.guest.item))throw new DriveError("forbidden","An invited editor may replace only the selected revision");
  let place: { kind: FileRow["space_kind"]; ref: string; folderId: string | null };
  let fileId: string;
  let checkoutToken:string|undefined;
  if (input.checkoutToken!==undefined && (!input.baseVersionId || !/^lck_[0-9a-f]{32}$/.test(input.checkoutToken)))
    throw new DriveError("invalid","Check-in needs a valid check-out and base version");
  if (input.baseVersionId && !input.replaceFileId) throw new DriveError("invalid", "Only replacements can name a base version");
  if (input.replaceFileId) {
    const { file } = await fileFor(d, p, input.replaceFileId, CONTRIBUTE);
    if (input.baseVersionId && file.version_id !== input.baseVersionId) throw new DriveError("conflict", "The file has changed");
    checkoutToken=await checkContentLock(d,file.id,p,input.baseVersionId);
    if(input.checkoutToken!==undefined && checkoutToken!==input.checkoutToken)
      throw new DriveError("conflict","The check-out changed. Review the file again");
    if (file.trashed_at !== null) throw new DriveError("conflict", "That file is in the trash");
    place = { kind: file.space_kind, ref: file.space_ref, folderId: file.folder_id };
    fileId = file.id;
  } else {
    place = await placeFor(d, p, input.space, input.folderId ?? null);
    fileId = newId("fil");
  }
  if(input.product&&(input.replaceFileId||p.kind!=="person"))throw new DriveError("forbidden","Create a new file as a person");
  if(input.sync&&(input.product||p.kind!=="person"||p.guest||input.folderId!==place.folderId))throw new DriveError("forbidden","Choose a sync folder");
  if(input.drop&&(input.sync||input.product||input.checkoutToken||(input.replaceFileId&&!input.baseVersionId)))
    throw new DriveError("invalid","A reviewed drop needs a destination and current version");
  const drop=input.drop?await beginDrop(d,p,place,input.drop,input.replaceFileId?{id:input.replaceFileId,version:input.baseVersionId!}:undefined,"file"):undefined;
  const sync=input.sync&&p.kind==="person"?await beginSync(d,p,input.sync,{...input,name:name.data,folderId:place.folderId}):undefined;
  const product=input.product&&p.kind==="person"?await beginProduct(d,p,input.product,place,name.data,input.bytes,input.mediaType):undefined;
  const excerpts=input.drop?.sources?await beginExcerpts(d,p,input.drop.sources):undefined;
  const resumable =
    !excerpts && !sync && !product && input.mediaType !== "application/x-age" && !!input.resumable && p.kind === "person" && !p.guest && !p.consent && !input.replaceFileId;
  if(input.drop?.tree&&(!resumable||!input.startIntent))throw new DriveError("invalid","Use a new resumable folder entry");
  let startKey: string | undefined;
  if (input.startIntent !== undefined) {
    if (
      !resumable ||
      p.kind !== "person" ||
      p.guest ||
      typeof input.startIntent !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.startIntent)
    ) {
      throw new DriveError("invalid", "Only a new personal upload can retry its initial request");
    }
    startKey = await sha256Hex(canonicalJson(["files.upload.start.v1", p.orgId, p.userId, input.startIntent, ...(input.drop?.tree ? [input.drop.tree]:[])]));
  }
  return openUpload(
    d,
    p.orgId,
    place,
    fileId,
    {
      name: name.data,
      bytes: input.bytes,
      mediaType: input.mediaType,
      replaceFileId: input.replaceFileId,
      baseVersionId: input.baseVersionId,
      ...(checkoutToken ? { checkoutToken } : {}),
      ...(drop ? { dropReview: drop.stamp } : {}),
      ...(input.drop?.tree ? { tree:input.drop } : {}),
      ...(excerpts ? { excerpts } : {}),
      ...(startKey ? { startKey } : {}),
      resumable,
    },
    actorOf(p),
    `${d.publicUrl}/v1/uploads`,
    p.kind === "person" ? p.role : null,
    p.kind === "person" ? p.guest?.invitation : undefined,
    p.kind === "app" ? p.selection?.id : undefined,
    product,
    sync,
  );
}

/**
 * Opening a ticket commits all holds together, including any limited link.
 * R2 reaps abandoned multiparts independently. A stored ticket is resumable
 * or expired by the sweep even after a lost response.
 */
async function openUpload(
  d: Drive,
  orgId: string,
  place: { kind: FileRow["space_kind"]; ref: string; folderId: string | null },
  fileId: string,
  input: { name: string; bytes: number; mediaType?: string | undefined; replaceFileId?: string | undefined; baseVersionId?: string; checkoutToken?: string; resumable?: boolean; startKey?: string; dropReview?:string; excerpts?:string; tree?:import("@admetos/contracts").DropApproval },
  actor: Actor,
  urlBase: string,
  role: "owner" | "admin" | "member" | null = null,
  guestInvite?:string,
  appGrant?:string,
  product?:{review:string;request:string},
  sync?:string,
  incoming?:{review:string;expires:number},
): Promise<DriveUploadTicket> {
  // An initial response can be lost after the quota hold commits. Repeat the
  // same ticket only *before* any part or handle rotation. Authentication,
  // destination, role, drop review and limits were checked before reaching
  // this point. A different file or a retired ticket must never start over.
  const tokenFor = async (id: string, key: string) =>
    "dut_" + (await hmacSha256Hex(d.urlSecret, canonicalJson(["files.upload.ticket.v1", id, key]))).slice(0, 40);
  const replay = async (key: string): Promise<DriveUploadTicket | null> => {
    const row = await d.db.prepare("SELECT * FROM upload WHERE start_key=?").bind(key).first<UploadRow>();
    if (!row) return null;
    const token = await tokenFor(row.id, key);
    if (
      row.org_id !== orgId ||
      row.by_type !== "user" ||
      actor.type !== "user" ||
      row.by_id !== actor.id ||
      row.by_role !== role ||
      row.status !== "open" ||
      row.expires_at <= d.now() ||
      row.parts_revision !== 0 ||
      row.replace_file_id !== null ||
      row.name !== input.name ||
      row.bytes !== input.bytes ||
      row.declared_type !== (input.mediaType?.slice(0, 100) ?? null) ||
      row.folder_id !== place.folderId ||
      row.space_kind !== place.kind ||
      row.space_ref !== place.ref ||
      row.drop_review !== (input.dropReview ?? null) ||
      !constantTimeEqual(row.token_hash, await sha256Hex(token)) ||
      (await d.db.prepare("SELECT 1 FROM upload_part WHERE upload_id=? LIMIT 1").bind(row.id).first())
    )
      throw new DriveError("conflict", "Review the earlier upload before sending this file again");
    return {
      uploadId: row.id,
      url: `${urlBase}/${row.id}`,
      token,
      parts: row.parts,
      partBytes: DRIVE_PART_BYTES,
      expiresAt: iso(row.expires_at),
    };
  };
  if (input.startKey) {
    const ticket = await replay(input.startKey);
    if (ticket) return ticket;
  }
  const id = newId("upl");
  const token = input.startKey ? await tokenFor(id, input.startKey) : `dut_${randomText(40)}`;
  const expires = incoming?.expires ?? d.now() + DRIVE_UPLOAD_TTL_SECONDS * 1000;
  const versionId = newId("ver");
  const key = objectKey(orgId, fileId, versionId);
  const parts = Math.max(1, Math.ceil(input.bytes / DRIVE_PART_BYTES));
  let storeUpload: string | null = null;
  try {
    if (parts > 1) {
      await checkRoom(d,orgId,input.bytes);
      storeUpload = await d.blobs.createMultipart(key, "application/octet-stream");
    }
    await d.db.batch([
      ...treeSlotWrites(d,input.tree,"file",id,input.name),
      d.db.prepare("INSERT INTO files_upload_hold(org_id,bytes,included,share_id,link_role,started) VALUES(?,?,?,?,?,?)")
        .bind(orgId,input.bytes,DRIVE_FREE_BYTES,actor.type==="link"?actor.id:null,actor.type==="link"?(input.replaceFileId?"editor":"upload"):null,d.now()),
      d.db.prepare(
        `INSERT INTO upload (id, org_id, token_hash, space_kind, space_ref, folder_id, name, declared_type, bytes, parts, replace_file_id, base_version_id, file_id, version_id, object_key, store_upload_id, status, by_type, by_id, by_role, trace_id, created_at, expires_at,web_resume,guest_invite,app_grant,product_review,product_request,sync_review,account_copy,checkout_token,drop_review,start_key,excerpt_refs)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .bind(id, orgId, await sha256Hex(token), place.kind, place.ref, place.folderId, input.name, input.mediaType?.slice(0, 100) ?? null, input.bytes, parts, input.replaceFileId ?? null, input.baseVersionId ?? null, fileId, versionId, key, storeUpload, actor.type, actor.id, role, outboundTraceparent() ?? null, d.now(), expires, input.resumable ? 1 : 0,guestInvite??null,appGrant??null,product?.review??null,product?.request??null,sync??null,incoming?.review??null,input.checkoutToken??null,input.dropReview??null,input.startKey??null,input.excerpts??null)
    ]);
  } catch (err) {
    if (storeUpload) await d.blobs.abortMultipart(key, storeUpload).catch(() => undefined);
    // A racing attempt may already have taken the last available bytes.
    // The failed batch rolled back its holds and its R2 upload was aborted.
    if (input.startKey) {
      const ticket=await replay(input.startKey);
      if(ticket)return ticket;
    }
    if(String(err).includes("files_content_locked"))throw new DriveError("conflict","The check-out changed. Review the file again");
    if(input.tree&&isTreeConflict(err))throw new DriveError("conflict","Check this folder upload in Storage");
    if(String(err).includes("incoming_copy"))throw new DriveError("conflict","This copy has already started");
    if(String(err).includes("upload.product_request"))throw new DriveError("conflict","This request has already started");
    throw budgetError(err);
  }
  return { uploadId: id, url: `${urlBase}/${id}`, token, partBytes: DRIVE_PART_BYTES, parts, expiresAt: iso(expires) };
}

/**
 * The upload this credential opens. One begun through a file request is reached only with the request's token
 * too (`requestUploadFor`), so a request that has ended stops its uploads at their next call, and its
 * credential alone never reads back the file it made.
 */
async function uploadFor(d: Drive, id: string, token: string): Promise<UploadRow> {
  const row = await anyUpload(d, id, token);
  if (row.by_type === "link") throw new DriveError("not_found", "No such upload");
  return row;
}
async function anyUpload(d: Drive, id: string, token: string): Promise<UploadRow> {
  const row = /^upl_[A-Za-z0-9]{16,40}$/.test(id) ? await d.db.prepare("SELECT * FROM upload WHERE id = ?").bind(id).first<UploadRow>() : null;
  // The same answer for a wrong id and a wrong token.
  if (!row || !constantTimeEqual(row.token_hash, await sha256Hex(token))) throw new DriveError("not_found", "No such upload");
  return row;
}

function hex(b: Uint8Array): string {
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function unhex(s: string): Uint8Array {
  return new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));
}
async function sha256Bytes(b: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>)));
}

/** Store part `n`. Sending a part again replaces it, which is what makes an upload resumable. */
export async function putPart(d: Drive, id: string, token: string, n: number, bytes: Uint8Array): Promise<{ n: number; bytes: number }> {
  return storePart(d, await uploadFor(d, id, token), n, bytes);
}

async function storePart(d: Drive, u: UploadRow, n: number, bytes: Uint8Array): Promise<{ n: number; bytes: number }> {
  const id = u.id;
  if (u.status !== "open" || u.expires_at <= d.now()) throw new DriveError("upload_closed", "This upload is closed");
  if (!Number.isInteger(n) || n < 1 || n > u.parts) throw new DriveError("invalid", `Parts are numbered 1 to ${u.parts}`);
  const want = n < u.parts ? DRIVE_PART_BYTES : u.bytes - DRIVE_PART_BYTES * (u.parts - 1);
  if (bytes.length !== want) throw new DriveError("invalid", `Part ${n} must be exactly ${want} bytes`);
  const claim = newId("wrt");
  const now = d.now();
  // Claim before touching R2. Retrying a previously acknowledged part makes
  // it incomplete again until the new bytes, digest and first bytes agree.
  // Only a crashed writer needs the lease to expire. Failed writes release it.
  const result = await d.db.batch([
    d.db.prepare(`INSERT INTO upload_part (upload_id,n,etag,bytes,sha256,writing,claimed_at)
      SELECT id,?2,'',0,'',?3,?4 FROM upload WHERE id=?1 AND status='open' AND expires_at>?4 AND token_hash=?6
      ON CONFLICT(upload_id,n) DO UPDATE SET etag='',bytes=0,sha256='',writing=?3,claimed_at=?4
      WHERE writing IS NULL OR claimed_at<=?5`).bind(id, n, claim, now, now - STRANDED_MS, u.token_hash),
    d.db.prepare(`UPDATE upload SET parts_revision=parts_revision+1 WHERE id=?1 AND
      EXISTS (SELECT 1 FROM upload_part WHERE upload_id=?1 AND n=?2 AND writing=?3)`).bind(id, n, claim),
  ]);
  if (!result[0]?.meta.changes) throw new DriveError("conflict", "This part is busy or its upload has closed");
  try {
    const etag = u.parts === 1 ? "single" : await d.blobs.uploadPart(u.object_key, u.store_upload_id!, n, bytes);
    if (u.parts === 1) await d.blobs.put(u.object_key, bytes, "application/octet-stream");
    const stmts = [];
    stmts.push(d.db.prepare(`UPDATE upload SET parts_revision=parts_revision+1,head_hex=coalesce(?,head_hex)
      WHERE id=? AND status='open' AND EXISTS (SELECT 1 FROM upload_part WHERE upload_id=? AND n=? AND writing=?)`)
      .bind(n === 1 ? hex(bytes.subarray(0, 512)) : null, id, id, n, claim));
    stmts.push(d.db.prepare(`UPDATE upload_part SET etag=?,bytes=?,sha256=?,writing=NULL,claimed_at=NULL
      WHERE upload_id=? AND n=? AND writing=? AND EXISTS (SELECT 1 FROM upload WHERE id=? AND status='open')`)
      .bind(etag, bytes.length, await sha256Bytes(bytes), id, n, claim, id));
    const stored = await d.db.batch(stmts);
    if (!stored.at(-1)?.meta.changes) {
      // Cancel may have deleted the object while R2 was still receiving it.
      // Only an aborted upload can release its key. Never delete a winner's.
      if (u.parts === 1 && await d.db.prepare("SELECT 1 FROM upload WHERE id=? AND status='aborted'").bind(id).first()) {
        await d.db.prepare("INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id) VALUES ('object',?,?)").bind(u.object_key, u.org_id).run();
        await releaseObjects(d, [u.object_key]).catch(() => undefined);
      }
      throw new DriveError("upload_closed", "This upload is closed");
    }
    return { n, bytes: bytes.length };
  } catch (err) {
    await d.db.prepare("DELETE FROM upload_part WHERE upload_id=? AND n=? AND writing=?").bind(id, n, claim).run();
    throw err;
  }
}

/** Where an upload stands. A completed one names its file and version: completing it again answers the same file. */
export async function uploadStatus(d: Drive, id: string, token: string): Promise<{ status: string; parts: number; received: number[]; expiresAt: string; fileId?: string; versionId?: string }> {
  const u = await uploadFor(d, id, token);
  if (waitingForCheck(u)) throw heldCheck();
  return { ...(await statusOf(d, u)), ...(u.status === "completed" ? { fileId: u.file_id, versionId: u.version_id } : {}) };
}

async function statusOf(d: Drive, u: UploadRow): Promise<{ status: string; parts: number; received: number[]; expiresAt: string }> {
  const { results } = await d.db.prepare("SELECT n FROM upload_part WHERE upload_id = ? AND writing IS NULL ORDER BY n").bind(u.id).all<{ n: number }>();
  return { status: u.status, parts: u.parts, received: results.map((r) => r.n), expiresAt: iso(u.expires_at) };
}

export async function abortUpload(d: Drive, id: string, token: string): Promise<void> {
  const u=await uploadFor(d,id,token);
  if (waitingForCheck(u)) await abort(d,u,"completing",u.parts_revision);
  else await abort(d,u);
}

// These server-side jobs never return an upload token, R2 key or part
// credential to either account. Each step follows a fresh identity, policy
// and version check in transfers.ts. Stored parts are resumable by receipt.
const copyRow = (d:Drive,id:string) => d.db.prepare(`SELECT * FROM upload WHERE
  account_copy IS NOT NULL AND status IN ('open','completing','completed')
  AND json_extract(account_copy,'$.id')=?`).bind(id).first<UploadRow>();

export async function abortCopy(d:Drive,id:string) {
  const row=await copyRow(d,id);
  if(row?.status==="open")await abort(d,row);
}

export async function advanceCopy(d:Drive,p:Extract<Principal,{kind:"person"}>,job:{
  id:string;review:string;expires:number;name:string;bytes:number;mediaType:string;sourceKey:string
}):Promise<import("@admetos/contracts").CopyProgress> {
  let u=await copyRow(d,job.id);
  if(!u){
    checkSize(d,job.bytes);
    const space:DriveSpace=p.personal?{kind:"workspace"}:{kind:"private",userId:p.userId};
    const place=await placeFor(d,p,space,null);
    await openUpload(d,p.orgId,place,newId("fil"),{name:job.name,bytes:job.bytes,mediaType:job.mediaType},
      actorOf(p),"",p.role,undefined,undefined,undefined,undefined,job);
    u=await copyRow(d,job.id);
  }
  const changed=()=>new DriveError("conflict","Check the receiving session and review the copy again");
  if(!u || u.org_id!==p.orgId || u.by_id!==p.userId || u.account_copy!==job.review || u.status!=="open" ||
     u.bytes!==job.bytes || u.expires_at<=d.now())throw changed();
  const done=new Set((await statusOf(d,u)).received);
  const size=(n:number)=>Math.min(DRIVE_PART_BYTES,job.bytes-(n-1)*DRIVE_PART_BYTES);
  let remaining=4;
  for(let n=1;n<=u.parts&&remaining>0;n++) {
    if(done.has(n))continue;
    const object=await d.blobs.get(job.sourceKey,job.bytes?{offset:(n-1)*DRIVE_PART_BYTES,length:size(n)}:undefined);
    if(!object)throw changed();
    await storePart(d,u,n,new Uint8Array(await new Response(object.body).arrayBuffer()));
    done.add(n);
    remaining--;
  }
  if(done.size!==u.parts)return {transferred:[...done].reduce((sum,n)=>sum+size(n),0)};
  const latest=await copyRow(d,job.id);
  if(!latest || latest.id!==u.id)throw changed();
  const saved=await finishOpen(d,latest,"reject");
  return {transferred:saved.bytes,file:saved.id};
}

async function abort(d: Drive, u: UploadRow, from: "open" | "completing" = "open", revision?: number): Promise<void> {
  // Gate every statement on the same state in one transaction. A competing
  // cancellation or a retried request can give back this reservation only once.
  const where = "id=? AND status=? AND token_hash=?" + (revision !== undefined ? " AND parts_revision=?" : "") +
    (from === "completing" && revision !== undefined ? " AND scan_wait=1" : "");
  const match = [u.id, from, u.token_hash, ...(revision !== undefined ? [revision] : [])];
  const expected = "EXISTS (SELECT 1 FROM upload WHERE " + where + ")";
  const remove = u.parts === 1 || from === "completing";
  const writes = [
    d.db.prepare(`UPDATE org_usage SET reserved_bytes=max(0,reserved_bytes-?) WHERE org_id=? AND ${expected}`)
      .bind(u.bytes, u.org_id, ...match),
    d.db.prepare(`DELETE FROM upload_part WHERE upload_id=? AND ${expected}`).bind(u.id, ...match),
  ];
  if (u.by_type === "link") writes.push(
    d.db.prepare(`UPDATE share SET used_files=max(0,used_files-1),
      used_bytes=CASE WHEN role='upload' THEN max(0,used_bytes-?) ELSE used_bytes END
      WHERE id=? AND role IN ('upload','editor') AND ${expected}`).bind(u.bytes, u.by_id, ...match),
  );
  if (remove) writes.push(d.db.prepare(`INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id)
    SELECT 'object',object_key,org_id FROM upload WHERE ${where}`).bind(...match));
  writes.push(d.db.prepare("UPDATE upload SET status='aborted' WHERE " + where).bind(...match));
  const result = await d.db.batch(writes);
  if (!result.at(-1)?.meta.changes) {
    if (revision !== undefined) throw new DriveError("conflict", "This transfer has changed");
    return;
  }
  if (u.store_upload_id) await releaseMultipart(d, u);
  if (remove) await releaseObjects(d, [u.object_key]).catch(() => undefined);
}

/** A failed abort keeps its R2 upload id for the next sweep. */
async function releaseMultipart(d: Drive, u: UploadRow) {
  if (!u.store_upload_id) return;
  try {
    await d.blobs.abortMultipart(u.object_key, u.store_upload_id);
  } catch (err) {
    if (!(err instanceof Error && /missing|no such|does not exist|NoSuchUpload/i.test(err.message))) return;
  }
  await d.db.prepare("UPDATE upload SET store_upload_id=NULL WHERE id=? AND status='aborted'").bind(u.id).run();
}

// ---- recovery for signed-in browser transfers ------------------------------------

// Only new resumable uploads from the signed-in queue can wait on the
// uploader. Replacement, integration and link flows keep their own rules.
const heldWeb = "web_resume=1 AND by_type='user' AND start_key IS NOT NULL AND replace_file_id IS NULL AND status='completing' AND scan_wait=1";
const openWeb = "web_resume=1 AND by_type='user' AND replace_file_id IS NULL AND status='open'";
const pendingOwner = "by_id=?1 AND org_id=?2 AND expires_at>?3";
function waitingForCheck(u: UploadRow) {
  return u.status === "completing" && u.scan_wait === 1 && u.web_resume === 1 && u.by_type === "user" && !!u.start_key && !u.replace_file_id;
}
function heldCheck() {
  return new DriveError("inspection_held", "All parts received. Review the safety check in Storage.");
}
function nextCheck(u: UploadRow) {
  if (u.scan_attempts < 1 || u.scan_attempts >= 6 || u.completing_at === null) return;
  const next = u.completing_at + 15_000 * 2 ** (u.scan_attempts - 1);
  return next < u.expires_at ? next : undefined;
}

async function recoverable(d: Drive, p: Principal, id: string, revision: number) {
  if (p.kind !== "person" || p.guest || p.consent || !canWrite(p)) throw new DriveError("forbidden", "A signed-in person is required");
  const u = await d.db.prepare(`SELECT * FROM upload WHERE ${pendingOwner} AND id=?4 AND ((${openWeb}) OR (${heldWeb}))`).bind(p.userId, p.orgId, d.now(), id).first<UploadRow>();
  if (!u) throw new DriveError("not_found", "No unfinished upload");
  if (revision !== u.parts_revision) throw new DriveError("conflict", "This upload has changed");
  return u;
}

/** Describe only destinations the uploader can still write to. No folder
 * names or parent paths from expired grants are returned to a former editor. */
async function transferDestination(d: Drive, p: Principal, u: UploadRow) {
  if (p.kind !== "person" || p.guest || p.consent || u.space_kind === "app") return null;
  try {
    const place = { kind: u.space_kind, ref: u.space_ref, folderId: u.folder_id };
    let destination: string;
    if (u.folder_id) {
      const { folder } = await folderFor(d, p, u.folder_id, CONTRIBUTE);
      if (folder.trashed_at !== null || folder.org_id !== u.org_id ||
          folder.space_kind !== u.space_kind || folder.space_ref !== u.space_ref) return null;
      destination = folder.name;
    } else {
      await placeFor(d, p, spaceOf(u.space_kind, u.space_ref), null);
      destination = u.space_kind === "private" ? "Only me" : u.space_kind === "team" ? "Team files" : p.personal ? "My files" : "Workspace";
    }
    const result = await recoveryAudience(d, p, place, destination, u);
    return { destination, ...result };
  } catch (e) {
    if (e instanceof DriveError) return null;
    throw e;
  }
}

/** An old tab may still have a person-bound upload from before Files.
 * Its sealed Web handle is not proof of the current workspace. Read the
 * original reservation on every use without exposing its metadata, adding
 * it to recovery lists or issuing a new credential. Never adopt an old
 * replacement, which lacks a reviewed base revision. */
export async function confirmLegacyUpload(d: Drive, p: Principal, id: string, token: string): Promise<boolean> {
  if (p.kind !== "person" || !p.filesSession || p.guest || p.consent || !canWrite(p)) return false;
  const u = await uploadFor(d, id, token);
  if (
    u.org_id !== p.orgId ||
    u.by_type !== "user" ||
    u.by_id !== p.userId ||
    u.expires_at <= d.now() ||
    u.status === "aborted" ||
    u.space_kind === "app" ||
    u.web_resume !== 0 ||
    u.start_key ||
    u.replace_file_id ||
    u.base_version_id ||
    u.account_copy ||
    u.sync_review ||
    u.drop_review ||
    u.excerpt_refs ||
    u.product_review ||
    u.proposal_id ||
    u.app_grant ||
    u.guest_invite ||
    u.scan_wait
  )
    return false;
  if (!(await mayFinish(d, u))) return false;
  if (u.status === "completed") {
    const file = await fileRow(d, u.file_id);
    return (
      !!file &&
      file.org_id === p.orgId &&
      file.trashed_at === null &&
      file.version_id === u.version_id &&
      (await levelOn(d, p, fileNode(file))) >= VIEWER
    );
  }
  checkSize(d, u.bytes);
  return !!(await transferDestination(d, p, u));
}

export async function pendingTransfers(d: Drive, p: Principal): Promise<FilesTransfers> {
  if (p.kind !== "person" || p.guest || p.consent || !canWrite(p)) throw new DriveError("forbidden", "A signed-in person is required");
  // Keep both branches on scoped indexes instead of scanning the global expiry queue.
  const rows = await d.db.prepare(`SELECT * FROM upload INDEXED BY upload_pending_person WHERE ${pendingOwner} AND ${openWeb}
    UNION ALL SELECT * FROM upload INDEXED BY held_uploads WHERE ${pendingOwner} AND ${heldWeb}
    ORDER BY created_at DESC,id LIMIT 21`)
    .bind(p.userId, p.orgId, d.now()).all<UploadRow>();
  const selected = rows.results.slice(0, 20);
  if (!selected.length) return { items: [], more: false };
  const parts = await d.db.prepare(`SELECT upload_id,n,bytes,writing IS NOT NULL AS writing,claimed_at FROM upload_part
    WHERE upload_id IN (SELECT value FROM json_each(?)) ORDER BY upload_id,n`)
    .bind(JSON.stringify(selected.map(r => r.id))).all<{ upload_id: string; n: number; bytes: number; writing: number; claimed_at: number | null }>();
  const items: FilesTransfers["items"] = [];
  for (const u of selected) {
    const own = parts.results.filter(row => row.upload_id === u.id);
    const received = own.filter(r => !r.writing);
    const target = await transferDestination(d, p, u);
    const retry = nextCheck(u);
    items.push({
      ...(waitingForCheck(u) && { inspection: { attempts: u.scan_attempts, ...(retry && { retryAt: iso(retry) }) } }),
      id: u.id, name: u.name, bytes: u.bytes, revision: u.parts_revision, expiresAt: iso(u.expires_at), partBytes: DRIVE_PART_BYTES,
      received: received.map(row => row.n), receivedBytes: received.reduce((n, row) => n + row.bytes, 0),
      busy: own.some(row => row.writing && (row.claimed_at ?? 0) > d.now() - STRANDED_MS),
      destination: target?.destination ?? null,
      ...(target && { review: target.review }),
      ...(target && !u.folder_id && u.space_kind === "team" && { teamRoot: u.space_ref }),
    });
  }
  return { items, more: rows.results.length > selected.length };
}

/** Require the same user, workspace, destination permission, part snapshot,
 * and matching bytes for all acknowledged parts. Rotate the upload handle
 * inside the compare-and-set so an older tab cannot send or cancel it. */
export async function resumeTransfer(d: Drive, p: Principal, input: ResumeTransfer): Promise<DriveUploadTicket> {
  const u = await recoverable(d, p, input.id, input.revision);
  if (waitingForCheck(u)) throw heldCheck();
  const target = await transferDestination(d, p, u);
  if (!target || p.kind !== "person") throw new DriveError("forbidden", "The destination is unavailable");
  if (typeof input.review !== "string" || !constantTimeEqual(target.review.proof, input.review))
    throw new DriveError("conflict", "Review the current upload destination and sharing");
  const parts = await d.db.prepare("SELECT n,sha256 FROM upload_part WHERE upload_id=? AND writing IS NULL ORDER BY n")
    .bind(u.id).all<{ n: number; sha256: string }>();
  const expected = await sha256Hex(parts.results.map(row => row.n + "=" + row.sha256).join(","));
  if (!constantTimeEqual(expected, input.proof)) throw new DriveError("invalid", "Select the original file");
  const token = "dut_" + randomText(40);
  const claimed = await d.db.prepare(`UPDATE upload SET token_hash=?,by_role=?,drop_review=?,parts_revision=parts_revision+1
    WHERE id=? AND token_hash=? AND parts_revision=? AND status='open' AND expires_at>?
    AND NOT EXISTS (SELECT 1 FROM upload_part WHERE upload_id=? AND writing IS NOT NULL AND claimed_at>?)`)
    .bind(await sha256Hex(token), p.role, target.stamp, u.id, u.token_hash, input.revision, d.now(), u.id, d.now() - STRANDED_MS).run();
  if (!claimed.meta.changes) throw new DriveError("conflict", "This transfer is already active or has changed");
  return { uploadId: u.id, token, url: d.publicUrl + "/v1/uploads/" + u.id, parts: u.parts, partBytes: DRIVE_PART_BYTES, expiresAt: iso(u.expires_at) };
}

export async function discardTransfer(d: Drive, p: Principal, id: string, revision: number) {
  const u = await recoverable(d, p, id, revision);
  await abort(d, u, waitingForCheck(u) ? "completing" : "open", revision);
}

/** Only the uploader can release a sealed object, after reviewing its
 * destination again. No part can change and there is no second R2 completion. */
export async function retryUploadCheck(d: Drive, p: Principal, input: Pick<ResumeTransfer, "id" | "revision" | "review">) {
  const u = await recoverable(d, p, input.id, input.revision);
  if (p.kind !== "person" || !waitingForCheck(u) || !u.requires_engine)
    throw new DriveError("conflict", "This upload is not waiting for a safety check");
  const retry = nextCheck(u);
  if (!retry || retry > d.now()) throw new DriveError("rate_limited", "Check the retry time in Storage");
  if (!d.scanner?.managed) throw heldCheck();
  const target = await transferDestination(d, p, u);
  if (!target || !constantTimeEqual(target.review.proof, input.review)) throw new DriveError("conflict", "Review the destination again");
  await throttle(d, p, "upload.retryCheck", 60);
  const claimed = await d.db.prepare(`UPDATE upload SET scan_wait=2, completing_at=?, by_role=?, drop_review=?,
      parts_revision=parts_revision+1, token_hash=?
    WHERE id=? AND org_id=? AND by_id=? AND parts_revision=? AND expires_at>? AND ${heldWeb} RETURNING *`)
    .bind(d.now(), p.role, target.stamp, await sha256Hex(randomText(40)), u.id, p.orgId, p.userId, u.parts_revision, d.now())
    .first<UploadRow>();
  if (!claimed) throw new DriveError("conflict", "The upload changed during review");
  const { results } = await d.db.prepare(`SELECT n,etag,bytes,sha256 FROM upload_part
    WHERE upload_id=? AND writing IS NULL ORDER BY n`).bind(u.id).all<{ n: number; etag: string; bytes: number; sha256: string }>();
  if (results.length !== u.parts || results.reduce((n, part) => n + part.bytes, 0) !== u.bytes || !(await mayFinish(d, claimed))) {
    await abort(d, claimed, "completing");
    throw new DriveError("conflict", "The upload or destination is no longer available");
  }
  const file = await finish(d, claimed, results, "reject");
  return { id: file.id, version: file.versionId };
}

// The search budget is independent of bounded agent and memory reads.
export const SEARCH_TEXT_BYTES=firstTextBytes;
async function readText(d: Drive, key: string, mediaType: string, bytes: number): Promise<string | null> {
  return (await textOf(d, key, mediaType, bytes, DRIVE_INDEX_TEXT_BYTES))?.text ?? null;
}

/**
 * The text of the object at `key`, at most `max` bytes of it: a text file's own bytes, or the text extracted
 * from a PDF and stored beside it. Null for anything else, and for a PDF with no text (yet).
 */
export async function textOf(d: Drive, key: string, mediaType: string, bytes: number, max: number): Promise<{ text: string; truncated: boolean } | null> {
  if (isText(mediaType) && bytes === 0) return { text: "", truncated: false };
  const derived=mediaType==="application/pdf" || mediaType==="application/zip" || (isImage(mediaType) && !!d.ocr);
  const from = isText(mediaType) ? key : derived ? previewKey(key, "text") : null;
  const o = from ? await d.blobs.get(from, { offset: 0, length: max }) : null;
  if (!o) return null;
  return { text: new TextDecoder().decode(await new Response(o.body).arrayBuffer()), truncated: o.size > max };
}

/** Finish an upload: the file (or its new version) exists after this, scanned and indexed. A repeat answers the same file. */
export async function completeUpload(
  d: Drive, id: string, token: string, blocked: "reject" | "retain" = "retain", via: "api" | "web" = "api",
): Promise<DriveFile> {
  const u = await uploadFor(d, id, token);
  if (waitingForCheck(u)) throw heldCheck();
  if (u.status === "completed") {
    const current = await fileRow(d, u.file_id);
    if (!current) throw new DriveError("not_found", "The completed upload no longer exists");
    if((d.filePrincipal || u.guest_invite || u.app_grant) && !(await mayFinish(d,u))) throw new DriveError("not_found","File unavailable");
    if((u.guest_invite||u.app_grant)&&current.version_id!==u.version_id)throw new DriveError("not_found","File unavailable");
    return (u.guest_invite||u.app_grant)?{...fileView(current),folderId:null}:fileView(current);
  }
  const saved = await finishOpen(d, u, blocked, via);
  return (u.guest_invite||u.app_grant)?{...saved,folderId:null}:saved;
}

/** Win the right to finish an open upload with all its parts, then finish it. */
async function finishOpen(d: Drive, u: UploadRow, blocked: "reject" | "retain" = "retain", via: "api" | "web" = "api"): Promise<DriveFile> {
  if (u.status !== "open" || u.expires_at <= d.now()) throw new DriveError("upload_closed", "This upload is closed");
  const { results: parts } = await d.db.prepare("SELECT n, etag, bytes, sha256 FROM upload_part WHERE upload_id = ? AND writing IS NULL ORDER BY n").bind(u.id).all<{ n: number; etag: string; bytes: number; sha256: string }>();
  if (parts.length !== u.parts || parts.reduce((s, x) => s + x.bytes, 0) !== u.bytes) throw new DriveError("invalid", `Send all ${u.parts} parts first`);
  // Access is asked again as it is now, before the claim: an upload whose uploader may no longer write there
  // is ended, its space given back and its bytes deleted.
  if (!(await mayFinish(d, u))) {
    await abort(d, u);
    throw u.by_type === "link" ? new DriveError("not_found", "No such upload") : new DriveError("forbidden", "You may no longer add this file there");
  }
  const won = await d.db.prepare("UPDATE upload SET status = 'completing', completing_at = ? WHERE id = ? AND status = 'open' AND parts_revision = ?").bind(d.now(), u.id, u.parts_revision).run();
  if (!won.meta.changes) throw new DriveError("conflict", "This upload is being completed");
  return finish(d, u, parts, blocked, via);
}

/**
 * Whether the upload may land now: its uploader, as Drive knows them now, still reaches its target at editor
 * or better through `levelOn` (the file a replacement versions, else the folder or the space's top it goes
 * into). A person is held to the role Accounts last handed over and reaches nothing once they left; an upload
 * through a file request has no principal and lands while its request stands. Asked when an upload is
 * completed and when the cron finishes one a crash left.
 */
async function mayFinish(d: Drive, u: UploadRow): Promise<boolean> {
  if(u.app_grant)return !!u.replace_file_id && u.by_type==="app" && appMayFinish(d,u.app_grant,u.org_id,u.by_id,u.replace_file_id,u.head_hex===null?undefined:sniff(unhex(u.head_hex),u.declared_type));
  if(u.guest_invite)return !!u.replace_file_id && stillInvited(d,u.guest_invite,u.by_id,u.replace_file_id,u.org_id);
  if (u.by_type === "link") return uploadStands(d, u);
  let p: Principal;
  if (u.by_type === "user") {
    if (await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(u.org_id, u.by_id).first()) return false;
    p = { kind: "person", orgId: u.org_id, userId: u.by_id, role: u.by_role ?? "member", personal: false, scopes: [DRIVE_WRITE_SCOPE] };
  } else if (u.by_type === "agent") p = { kind: "agent", orgId: u.org_id, agentId: u.by_id, scopes: [DRIVE_WRITE_SCOPE] };
  else p = { kind: "app", orgId: u.org_id, appId: u.by_id, personal: false };
  const current = await currentActor(d, p);
  if (!current) return false;
  p = current;
  let node: Node | null;
  if (u.replace_file_id) {
    const file = await fileRow(d, u.replace_file_id);
    node = file ? fileNode(file) : null;
  } else if (u.folder_id) {
    const folder = await folderRow(d, u.folder_id);
    node = folder ? folderNode(folder) : null;
  } else node = { kind: "folder", id: `root:${u.space_kind}:${u.space_ref}`, org_id: u.org_id, space_kind: u.space_kind, space_ref: u.space_ref, parent: null };
  return node !== null && (await levelOn(d, p, node)) >= CONTRIBUTE;
}

class PendingScan extends DriveError {}

/** Account managers see names only for destinations they manage. Private
 * items of other members stay invisible, even in a moderation queue. */
export async function quarantine(d:Drive,p:Principal) {
  if(p.kind!=="person")throw new DriveError("forbidden","People only");
  const items:HeldSubmission[]=[];
  for(const kind of ["held","blocked"] as const) {
    const held=kind==="held";
    const rows=await d.db.prepare(`SELECT id,name,bytes,${held?"completing_at":"updated_at"} AS stamp,
        ${held?"scan_attempts":"1"} AS attempts,space_kind,space_ref,folder_id,org_id
      FROM ${held?"upload":"file"} WHERE org_id=? AND ${held?"status='completing' AND scan_wait=1 AND by_type='link'":"scan='blocked' AND trashed_at IS NULL"}
        AND ((space_kind='private' AND space_ref=?) OR (space_kind<>'private' AND ?)) ORDER BY stamp DESC LIMIT 50`)
      .bind(p.orgId,p.userId,p.role==="member"?0:1).all<FileRow & {stamp:number;attempts:number}>();
    for(const row of rows.results){
      if((await levelOn(d,p,fileNode(row)))<MANAGER)continue;
      items.push({id:row.id,name:row.name,bytes:row.bytes,state:held?"waiting":"blocked",attempts:row.attempts,at:iso(row.stamp)});
    }
  }
  return {items,engine:d.scanner?.managed?"managed":d.requireScanner?"required":"basic"} as const;
}
export async function inspectUpload(d:Drive,p:Principal,id:string,action:"discard"|"retry") {
  if(p.kind!=="person")throw new DriveError("forbidden","Only people can review submissions");
  if(id.startsWith("fil_")){
    const {file}=await fileFor(d,p,id,MANAGER);
    if(file.scan!=="blocked" || file.trashed_at!==null || action!=="discard")throw new DriveError("conflict","Submission no longer blocked");
    await purgeFile(d,file,actorOf(p),"purged");
    return null;
  }
  const u=await d.db.prepare("SELECT * FROM upload WHERE id=? AND org_id=? AND scan_wait=1 AND status='completing' AND by_type='link' AND replace_file_id IS NULL")
    .bind(id,p.orgId).first<UploadRow>();
  if (!u || !u.folder_id)throw new DriveError("not_found","No such submission");
  await folderFor(d,p,u.folder_id,MANAGER);
  const won=await d.db.prepare("UPDATE upload SET scan_wait=2,completing_at=? WHERE id=? AND scan_wait=1 AND status='completing'")
    .bind(d.now(),id).run();
  if(!won.meta.changes)throw new DriveError("conflict","Already being reviewed");
  if(action==="discard" || u.expires_at<=d.now() || !(await mayFinish(d,u))){
    await abort(d,u,"completing");
    await auditStmt(d,p.orgId,actorOf(p),"upload.discarded",u.folder_id).run();
    return null;
  }
  const {results}=await d.db.prepare("SELECT n,etag,sha256 FROM upload_part WHERE upload_id=? ORDER BY n").bind(id)
    .all<{n:number;etag:string;sha256:string}>();
  await finish(d,u,results,"retain");
  return null;
}

async function finish(
  d: Drive, u: UploadRow, parts: { n: number; etag: string; sha256: string }[],
  blocked: "reject" | "retain", via: "api" | "web" | "recovery" = "api",
): Promise<DriveFile> {
  if (u.parts > 1 && !u.scan_wait) await d.blobs.completeMultipart(u.object_key, u.store_upload_id!, parts.map((p) => ({ n: p.n, etag: p.etag }))).catch((err: unknown) => {
    // Completed already by an earlier attempt that lost its answer: the object is there.
    if (!(err instanceof Error && /missing|no such/i.test(err.message))) throw err;
  });
  // One part: its own digest. Several: the digest of the part digests, the way an R2 multipart ETag is formed.
  const digests = parts.map((p) => p.sha256).join("");
  const sha256 = parts.length === 1 ? digests : await sha256Bytes(unhex(digests));
  const head = unhex(u.head_hex ?? "");
  const mediaType = sniff(head, u.declared_type);
  // An inspector can check the encrypted envelope only. Keep it out of
  // public intake and never silently downgrade an explicit encrypted job.
  if((u.declared_type==="application/x-age"&&mediaType!=="application/x-age")||
   (mediaType==="application/x-age"&&(u.by_type!=="user"||u.guest_invite||u.product_review||
    !await d.db.prepare("SELECT 1 FROM files_accept_encrypted WHERE org_id=?").bind(u.org_id).first()))){
    await abort(d,u,"completing");
    throw new DriveError("forbidden","Check encrypted uploads under Devices and transfers");
  }
  const text = await readText(d, u.object_key, mediaType, u.bytes);
  const external=u.by_type==="link"||!!u.guest_invite||!!u.app_grant||!!u.product_review||!!u.account_copy;
  const required=u.requires_engine===1 || !!d.scanner?.managed || !!d.requireScanner;
  let verdict:"clean"|"blocked";
  try {
    if(required && !d.scanner?.managed)throw new Error("Scanner required");
    const open=async()=>{
      const o=await d.blobs.get(u.object_key);
      if(!o || o.size!==u.bytes)throw new Error("Uploaded bytes unavailable");
      return o.body;
    };
    verdict=await (d.scanner??builtinScanner).scan({head,mediaType,bytes:u.bytes,text,...(external || d.scanner ? {open}:{})});
    if(verdict!=="blocked" && verdict!=="clean")throw new Error("Unknown verdict");
  } catch {
    const web = required && !external && u.web_resume === 1 && !!u.start_key && u.by_type === "user" && !u.replace_file_id;
    if(web || (external && !u.replace_file_id && !u.product_review && !u.account_copy)){
      await d.db.batch([
        d.db.prepare(`UPDATE upload SET scan_wait=1, scan_attempts=scan_attempts+1, requires_engine=?,completing_at=?,parts_revision=parts_revision+?
          WHERE id=? AND status='completing'`).bind(required?1:0,d.now(),web?1:0,u.id),
        auditStmt(d,u.org_id,{type:"system",id:DRIVE_APP},"upload.held",u.folder_id??u.file_id,{attempt:u.scan_attempts+1}),
      ]);
      if (web) throw new PendingScan("inspection_held", "Review the safety check in Storage");
      throw new PendingScan("unavailable","The submission is awaiting inspection");
    }
    await abort(d,u,"completing");
    throw new DriveError("unavailable","File inspection could not be completed");
  }
  // A grant or upload-only link can expire while a managed scanner streams.
  if (!(await mayFinish(d,u))) {
    await abort(d,u,"completing");
    throw new DriveError("forbidden","Access changed while the upload was being checked");
  }
  const excerpt = text === null || verdict!=="clean" ? null : text.slice(0, 500);
  const by: Actor = { type: u.by_type, id: u.by_id };
  const now = d.now();
  const replacing = u.replace_file_id !== null;
  // A rejected version must never hide a clean original. Browser and SDK
  // uploads have no quarantine UI: release their space immediately. Requests
  // retain their original, content-free receipt and moderation contract.
  if (verdict === "blocked" && (blocked === "reject" || replacing || !!u.product_review || !!u.account_copy)) {
    await abort(d, u, "completing");
    await d.db.batch([
      auditStmt(d, u.org_id, by, "upload.blocked", u.file_id, { version: u.version_id, space: u.space_kind, ref: u.space_ref }),
      eventStmt(d, u.org_id, DRIVE_EVENT_TYPES.fileBlocked, driveUrn("file", u.file_id),
        { org: u.org_id, fileId: u.file_id, space: u.space_kind, by: evActor(by), versionId: u.version_id }),
    ]);
    throw new DriveError("blocked", "The file was blocked by the scan");
  }
  const key = u.object_key;
  const stmts: D1PreparedStatement[] = [d.db.prepare("INSERT INTO file_upload_guard(id) VALUES (?)").bind(u.id)];
  if(u.account_copy){
    try{stmts.push(...await publishCopy(d,u,sha256));}
    catch(e){await abort(d,u,"completing");throw e;}
  }
  if(u.drop_review){
    try{stmts.push(...await publishDrop(d,u));}
    catch(e){await abort(d,u,"completing");throw e;}
  } else if (
    (via !== "api" || u.web_resume === 1) && u.by_type === "user" && u.folder_id && !replacing &&
    !u.product_review && !u.account_copy && !u.sync_review && !u.excerpt_refs
  ) {
    // A stranded completion may come from an earlier Web tab. That client
    // had no web_resume flag, so recovery must apply the same protection.
    stmts.push(guardEarlierDestination(d, u.id));
  }
  if(u.excerpt_refs){
    try{stmts.push(...await publishExcerpts(d,u));}
    catch(e){await abort(d,u,"completing");throw e;}
  }
  if(u.sync_review){
    try{stmts.push(...await publishSync(d,u,sha256));}
    catch(e){await abort(d,u,"completing");throw e;}
  }
  if(u.product_review){
    try{
      stmts.push(...await publishProduct(d,{...u,product_review:u.product_review},sha256,mediaType));
    }catch(e){
      await abort(d,u,"completing");
      throw e;
    }
  }
  if (replacing) {
    stmts.push(
      d.db
        .prepare("INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at) SELECT ?, id, org_id, version + 1, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM file WHERE id = ?")
        .bind(u.version_id, key, u.bytes, 1, sha256, mediaType, verdict, by.type, by.id, now, u.file_id),
      d.db
        .prepare("UPDATE file SET version = version + 1, version_id = ?, media_type = ?, bytes = ?, sha256 = ?, scan = ?, excerpt = ?, thumbnail = 0, updated_at = ?, revision = revision + 1 WHERE id = ?")
        .bind(u.version_id, mediaType, u.bytes, sha256, verdict, excerpt, now, u.file_id),
    );
  } else {
    stmts.push(
      d.db
        .prepare(
          "INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, created_by_type, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(u.file_id, u.org_id, u.space_kind, u.space_ref, u.folder_id, u.name, u.version_id, mediaType, u.bytes, sha256, verdict, excerpt, by.type, by.id, now, now),
      d.db
        .prepare("INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(u.version_id, u.file_id, u.org_id, key, u.bytes, 1, sha256, mediaType, verdict, by.type, by.id, now),
    );
  }
  // Choose a live same-space backing object inside the publication
  // transaction. The final physical byte count is what reaches the meter.
  const reuse=verdict==="clean"?stmts.length:-1;
  if(reuse>=0)stmts.push(
    d.db.prepare(`WITH existing AS MATERIALIZED (
        SELECT v.object_key FROM file f JOIN file_version v ON (v.id=f.version_id OR (f.id=?8 AND v.file_id=f.id AND v.sha256=?4 AND v.bytes=?5))
        WHERE f.org_id=?1 AND f.space_kind=?2 AND f.space_ref=?3 AND f.sha256=?4 AND f.bytes=?5
         AND f.trashed_at IS NULL AND f.scan='clean' AND v.scan='clean' AND v.object_key<>?6
         AND EXISTS(SELECT 1 FROM file_version responsible WHERE responsible.object_key=v.object_key AND responsible.counted=1)
        LIMIT 1)
       UPDATE file_version SET object_key=(SELECT object_key FROM existing), counted=0
       WHERE id=?7 AND object_key=?6 AND EXISTS(SELECT 1 FROM existing)`)
      .bind(u.org_id,u.space_kind,u.space_ref,sha256,u.bytes,key,u.version_id,u.file_id),
    d.db.prepare(`INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id)
       SELECT 'object',?1,?2 WHERE NOT EXISTS(SELECT 1 FROM file_version WHERE object_key=?1)`).bind(key,u.org_id),
    auditStmt(d,u.org_id,by,"file.deduplicated",u.file_id,{version:u.version_id},
      {when:"EXISTS(SELECT 1 FROM file_version WHERE id=? AND counted=0)",args:[u.version_id]})
  );
  // After deduplication, pin the original ordered part digests to the
  // retained bytes. Copies and later versions sharing them use one map.
  if (verdict === "clean" && parts.length > 1) {
    stmts.push(d.db.prepare(`INSERT INTO files_download_parts(org_id,object_key,digests)
      SELECT org_id,object_key,? FROM file_version WHERE id=? AND org_id=? AND scan='clean'
      ON CONFLICT(org_id,object_key) DO NOTHING`).bind(digests,u.version_id,u.org_id));
  }
  stmts.push(
    d.db.prepare(`UPDATE org_usage SET reserved_bytes=max(0,reserved_bytes-?1),
      used_bytes=used_bytes+COALESCE((SELECT bytes FROM file_version WHERE id=?2 AND counted=1),0)
      WHERE org_id=?3`).bind(u.bytes,u.version_id,u.org_id),
    peakStmt(d, u.org_id),
    d.db.prepare("UPDATE file_version SET inspection=? WHERE id=?").bind(d.scanner?.managed?"managed":external?"basic-stream":"basic",u.version_id),
    d.db.prepare("UPDATE upload SET status = 'completed',scan_wait=0 WHERE id = ?").bind(u.id),
    d.db.prepare("DELETE FROM upload_part WHERE upload_id = ?").bind(u.id),
    auditStmt(d, u.org_id, by, replacing ? "file.versioned" : "file.created", u.file_id, { version: u.version_id, scan: verdict }),
  );
  const subject = driveUrn("file", u.file_id);
  const base = { org: u.org_id, fileId: u.file_id, space: u.space_kind, by: evActor(by) };
  if(u.proposal_id)stmts.push(auditStmt(d,u.org_id,by,"suggestion.accepted",u.file_id,{version:u.version_id,source:u.base_version_id,proposal:u.proposal_id}));
  if (verdict === "blocked") stmts.push(eventStmt(d, u.org_id, DRIVE_EVENT_TYPES.fileBlocked, subject, { ...base, versionId: u.version_id }));
  else {
    const version = replacing ? ((await fileRow(d, u.file_id))?.version ?? 0) + 1 : 1;
    stmts.push(eventStmt(d, u.org_id, replacing ? DRIVE_EVENT_TYPES.fileVersioned : DRIVE_EVENT_TYPES.fileCreated, subject, { ...base, versionId: u.version_id, version }));
  }
  let shared=false;
  try {
    const published=await d.db.batch(stmts);
    shared=reuse>=0&&!!published[reuse]?.meta.changes;
  } catch (err) {
    if(String(err).includes("files_encrypted_disabled")){
      await abort(d,u,"completing");
      throw new DriveError("forbidden","Encrypted uploads are disabled in this workspace");
    }
    if (String(err).includes("files_content_locked")) {
      await abort(d,u,"completing");
      lockConflict(err);
    }
    if (String(err).includes("upload_target_unavailable") || String(err).includes("files_product_changed")) {
      await abort(d, u, "completing");
      throw new DriveError("conflict", "The destination is no longer available");
    }
    if (!u.base_version_id || !String(err).includes("stale_file_version")) throw err;
    await abort(d, u, "completing");
    throw new DriveError("conflict", "This file changed while you were editing it");
  }
  if(shared)await releaseObjects(d,[key]).catch(()=>undefined);
  if (verdict === "clean") await indexSaved(d, u.file_id, u.version_id);
  await pruneVersions(d, u.file_id, by.type === "link");
  return fileView((await fileRow(d, u.file_id))!);
}

/**
 * Bring what is derived from a file's current version up to date: its excerpt and thumbnail flag, and the
 * search indexes, which find what the file says now. Run after anything changes the current version, its
 * name, or the preview of its bytes.
 */
export async function indexFile(d: Drive, fileId: string, retry=false): Promise<void> {
  // A pass reads the file's version and name and the preview of its bytes, and every write is made only while
  // all of those are still what it read. Anything that changes while it runs (a newer version or name, or the
  // preview finishing) is detected before and after each write, and the pass is made again from the newest
  // state, so what the indexes hold always ends as the newest. Writing the same thing twice is harmless.
  for (let pass = 0; pass < 4; pass++) {
    const f = await fileRow(d, fileId);
    if (!f) return;
    const v = await d.db
      .prepare(`SELECT v.object_key, v.media_type, v.bytes, COALESCE(p.thumbnail, 0) AS thumbnail, ${PREVIEW_STAMP} AS stamp FROM file_version v LEFT JOIN preview p ON p.object_key = v.object_key WHERE v.id = ?`)
      .bind(f.version_id)
      .first<{ object_key: string; media_type: string; bytes: number; thumbnail: number; stamp: string }>();
    const same = async () => {
      const now = await fileRow(d, fileId);
      if (now === null || now.version_id !== f.version_id || now.name !== f.name || now.scan !== f.scan) return false;
      return !v || (await previewStamp(d, v.object_key)) === v.stamp;
    };
    const body = v && f.scan==="clean" ? (await textOf(d,v.object_key,v.media_type,v.bytes,SEARCH_TEXT_BYTES))?.text ?? null : null;
    const r = await d.db
      .prepare(`UPDATE file SET excerpt = ?, thumbnail = ? WHERE id = ? AND version_id = ? AND name = ? AND COALESCE((SELECT ${PREVIEW_STAMP} FROM file_version v LEFT JOIN preview p ON p.object_key = v.object_key WHERE v.id = file.version_id), '') = ?`)
      .bind(body === null ? null : body.slice(0, 500), v?.thumbnail ?? 0, f.id, f.version_id, f.name, v?.stamp ?? "")
      .run();
    if (!r.meta.changes) continue;
    if (f.scan === "clean") {
      if (!(await same())) continue;
      if(!v || (isText(f.media_type) && body===null))throw new Error("File text not available");
      await d.text.put(f.org_id, f.id, f.name, body ?? "", {version:f.version_id,stamp:v.stamp});
      await d.db.prepare(`UPDATE file SET indexed_version=version_id,indexed_bytes=? WHERE id=? AND version_id=? AND name=? AND scan='clean'
        AND EXISTS(SELECT 1 FROM file_version v LEFT JOIN preview p ON p.object_key=v.object_key WHERE v.id=file.version_id AND ${PREVIEW_STAMP}=?)`)
        .bind(isText(f.media_type)?Math.min(v.bytes,firstTextBytes):body ? new TextEncoder().encode(body).length:0,f.id,f.version_id,f.name,v.stamp).run();
      if (d.semantic && body) {
        if (!(await same())) continue;
        await d.semantic.put(f.org_id, f.id, `${f.name}\n${body}`);
      }
    }
    if (await same()) {
      if(f.scan==="clean" && isText(f.media_type) && f.bytes>firstTextBytes && f.trashed_at===null){
        const work=indexSections(d,f.id,f.version_id,8,retry);
        if(d.defer)d.defer(work);else await work;
      }
      return;
    }
  }
}

// These calls follow a successful publication. A derived index is not
// part of that transaction. Report the saved file, keep its marker pending
// and let the scheduled sweep continue. Never log text or a storage key.
// Preview workers call indexFile directly to keep their own retry semantics.
export async function indexSaved(d:Drive,id:string,version?:string,attempt?:"scheduled"|"manual") {
  try {
    await indexFile(d,id,attempt==="manual");
    if(version)await queuePreview(d,version);
    if(attempt)await d.db.prepare(`UPDATE file SET index_failures=0,index_retry_at=0
      WHERE id=? AND version_id=? AND indexed_version=version_id AND index_failures>0`).bind(id,version??null).run();
  } catch {
    log.warn("Files search update delayed");
    await d.db.prepare(`UPDATE file SET index_failures=min(3,index_failures+1),index_retry_at=?3,indexed_version=NULL
      WHERE id=?1 AND (?2 IS NULL OR version_id=?2) AND scan='clean'`)
      .bind(id,version??null,d.now()+300000).run().catch(()=>undefined);
  }
}

/** Everything about a preview that changes what a file's index says: its state and what it made ("" when there is none). */
async function previewStamp(d: Drive, objectKey: string): Promise<string> {
  const r = await d.db.prepare(`SELECT ${PREVIEW_STAMP} AS stamp FROM preview p WHERE p.object_key = ?`).bind(objectKey).first<{ stamp: string }>();
  return r?.stamp ?? "";
}

// ---- previews ------------------------------------------------------------------

const log = createLogger("drive");
const PREVIEW_ATTEMPTS = 3;
const PREVIEW_RETRY_MS = 10 * 60_000;

/**
 * Ask for a preview of a clean version's bytes: a thumbnail for an image (when a thumbnailer is bound), the
 * text of a PDF. Made after the answer is sent, never in the upload's way; anything too big has none.
 */
async function queuePreview(d: Drive, versionId: string, immediate=true): Promise<void> {
  const v = await d.db.prepare("SELECT v.org_id,v.object_key,v.media_type,v.bytes,v.created_at,f.name,f.id FROM file_version v JOIN file f ON f.id=v.file_id WHERE v.id=? AND v.scan='clean' AND f.scan='clean'").bind(versionId).first<{org_id:string;object_key:string;media_type:string;bytes:number;created_at:number;name:string;id:string}>();
  if (!v || v.bytes === 0 || v.bytes > PREVIEW_MAX_BYTES) return;
  const cover=!!d.renderer?.poster && !!posterExtension(v.media_type,v.name);
  if (v.media_type !== "application/pdf" && !(v.media_type==="application/zip" && officePackage(v.name)) && !(isImage(v.media_type) && (d.thumbnailer || d.ocr)) && !cover) return;
  const r = await d.db
    .prepare(`INSERT INTO preview (object_key, org_id, media_type, bytes, state, created_at, cover_checked,recognition)
              VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?6,
               CASE WHEN ?7 AND EXISTS(SELECT 1 FROM files_recognition WHERE org_id=?2 AND automatic=1 AND changed_at<=?8) THEN 'automatic' END)
              ON CONFLICT(object_key) DO UPDATE SET
              state='pending', attempts=0, claimed_at=NULL, created_at=?5, cover_checked=1
              WHERE ?6=1 AND preview.cover_checked=0 AND preview.thumbnail=0 AND preview.state<>'pending'`)
    .bind(v.object_key, v.org_id, v.media_type, v.bytes, d.now(), cover ? 1 : 0, +(!!d.ocr && supportedScan(v.media_type,v.bytes)),v.created_at)
    .run();
  if (cover) await d.db.prepare("UPDATE file SET cover_checked=1 WHERE version_id=? AND id=? AND cover_checked=0").bind(versionId,v.id).run();
  if (immediate && r.meta.changes) d.defer?.(makePreviews(d, v.object_key));
}

/** Visit a handful of clean current revisions on each sweep, even when there
 * was already a text-only preview or another reference to the same object. */
async function queueEarlierCovers(d:Drive){
  if(!d.renderer?.poster)return;
  const files=await d.db.prepare(`SELECT id,version_id,media_type,name FROM file
    WHERE cover_checked=0 AND thumbnail=0 AND trashed_at IS NULL AND scan='clean'
      AND bytes BETWEEN 1 AND 20971520
      AND (media_type IN ('application/pdf','application/zip') OR media_type GLOB 'image/*' OR media_type GLOB 'video/*')
    ORDER BY id LIMIT 4`).all<{id:string;version_id:string;media_type:string;name:string}>();
  for(const row of files.results){
    if(posterExtension(row.media_type,row.name))await queuePreview(d,row.version_id,false);
    else await d.db.prepare("UPDATE file SET cover_checked=1 WHERE id=? AND version_id=?").bind(row.id,row.version_id).run();
  }
}

/**
 * Make the previews still waiting: one object's, or a bounded batch (the cron). Each is claimed first, and the
 * claim counts the attempt in its own write before any work starts, so two runs never make the same one, and a
 * run the Worker never finished (killed for time or memory, which no catch sees) still used up an attempt. A
 * failure is tried again later; after three attempts, however they ended, it has none. Never throws.
 */
export async function makePreviews(d: Drive, objectKey?: string): Promise<number> {
  let made = 0;
  try {
    const now = d.now();
    const stale = now - PREVIEW_RETRY_MS;
    // Spent: every attempt was claimed and none finished.
    await d.db
      .prepare("UPDATE preview SET state = 'none' WHERE state = 'pending' AND attempts >= ? AND (claimed_at IS NULL OR claimed_at <= ?)")
      .bind(PREVIEW_ATTEMPTS, stale)
      .run();
    const { results } = objectKey
      ? await d.db.prepare("SELECT * FROM preview WHERE object_key = ? AND state = 'pending' AND attempts < ?").bind(objectKey, PREVIEW_ATTEMPTS).all<PreviewRow>()
      : await d.db
          .prepare("SELECT * FROM preview WHERE state = 'pending' AND attempts < ? AND (claimed_at IS NULL OR claimed_at <= ?) ORDER BY created_at LIMIT 20")
          .bind(PREVIEW_ATTEMPTS, stale)
          .all<PreviewRow>();
    for (const p of results) {
      const won = await d.db
        .prepare("UPDATE preview SET claimed_at = ?, attempts = attempts + 1 WHERE object_key = ? AND state = 'pending' AND attempts < ? AND (claimed_at IS NULL OR claimed_at <= ?)")
        .bind(now, p.object_key, PREVIEW_ATTEMPTS, stale)
        .run();
      if (!won.meta.changes) continue;
      try {
        await makePreview(d, p);
        made++;
      } catch (err) {
        log.warn("could not make a preview", { mediaType: p.media_type, attempt: p.attempts + 1, ...fileDiagnostic(err) });
        if (p.attempts + 1 >= PREVIEW_ATTEMPTS) await d.db.prepare("UPDATE preview SET state = 'none' WHERE object_key = ? AND state = 'pending'").bind(p.object_key).run();
      }
    }
  } catch (err) {
    log.warn("previews failed", fileDiagnostic(err));
  }
  return made;
}

interface PreviewRow {
  created_at:number;
  recognition:"manual"|"automatic"|"done"|"empty"|null;
  recognized_pages:number;
  needs_recognition:number|null;
  places_ready:number;
  thumbnail:number;
  text_bytes:number|null;
  object_key: string;
  org_id: string;
  media_type: string;
  bytes: number;
  attempts: number;
}

async function makePreview(d: Drive, p: PreviewRow): Promise<void> {
  const o = await d.blobs.get(p.object_key);
  if (!o || o.size !== p.bytes) throw new Error("Original unavailable");
  const bytes = o.size <= PREVIEW_MAX_BYTES ? new Uint8Array(await new Response(o.body).arrayBuffer()) : null;
  let thumb: Uint8Array | null = null;
  let retryThumbnail = false;
  let text: Uint8Array | null = null;
  const mapped=p.media_type==="application/pdf"||p.media_type==="application/zip";
  let places:MappedText|undefined;
  const pages:string[]=[];
  let state=p.recognition, recognized=p.recognized_pages,needs=p.needs_recognition;
  const requested=state==="manual"||state==="automatic";
  if (p.text_bytes && (!mapped||p.places_ready) && !requested) {
    // Extraction finished earlier. Keep those bytes and retry indexing below.
  } else if (bytes && p.media_type === "application/pdf") {
    const t = await pdfText(bytes, PREVIEW_TEXT_CHARS,undefined,pages);
    needs=+(!t||pages.slice(0,8).some(value=>!value.trim()));
    if(t){
      places=pageMap(pages,PREVIEW_TEXT_CHARS);
      if(pages.length>=500||t.length>=PREVIEW_TEXT_CHARS)places.clipped=true;
      text=new TextEncoder().encode(places.text);
    }
  } else if(bytes && p.media_type==="application/zip") {
    places=(await officeParts(bytes,SEARCH_TEXT_BYTES))??emptyMap();
    // A refreshed package may now contain no visible text. Replace stale
    // derived bytes as part of the same retryable indexing job.
    text=places.text||p.text_bytes ? new TextEncoder().encode(places.text):null;
  } else if (bytes && isImage(p.media_type)) {
    needs=+supportedScan(p.media_type,bytes.length);
    if (d.thumbnailer&&!p.thumbnail) {
      try { thumb = await d.thumbnailer.thumbnail(bytes); }
      catch (err) {
        // A codec unsupported by the Images binding may be readable by the
        // private renderer. Preserve the ordinary retry if both are unavailable.
        if (!requested) {
          if (!d.renderer?.poster || !posterExtension(p.media_type)) throw err;
          retryThumbnail = true;
        }
      }
    }
    if (thumb && (thumb.length === 0 || thumb.length > THUMBNAIL_MAX_BYTES)) thumb = null;
  }
  if(requested){
    // A setting enabled during a cover backfill or after a previous opt-out
    // cannot authorize earlier uploads. Ignore abandoned/trashed revisions.
    const allowed=await d.db.prepare(`SELECT 1 FROM file_version v JOIN file f ON f.version_id=v.id
       WHERE v.object_key=?1 AND f.org_id=?2 AND f.trashed_at IS NULL AND v.scan='clean' AND f.scan='clean'
       AND (?3 OR EXISTS (SELECT 1 FROM files_recognition r WHERE r.org_id=f.org_id AND r.automatic=1
         AND r.changed_at<=v.created_at AND r.changed_at<=?4)) LIMIT 1`)
      .bind(p.object_key,p.org_id,+(state==="manual"),p.created_at).first();
    state=null;
    if(allowed&&needs&&bytes&&d.ocr&&supportedScan(p.media_type,p.bytes)){
      let t:string|null=null;
      try { t=await d.ocr.extract(bytes,p.media_type); }
      catch {
        // After the bounded retries publish any native text and cover.
        // Editors can choose to retry the recognition independently.
        if(p.attempts+1<PREVIEW_ATTEMPTS)throw new Error("Text recognition unavailable");
      }
      if(t?.trim()&&p.media_type==="application/pdf"){
        const scans=t.split("\f",9);
        // Keep embedded text intact. A failed extraction without any
        // readable page cannot contribute speculative native content.
        const merged=text?pages.slice():[];
        const added=new Set<number>();
        for(const [i,scan] of scans.slice(0,8).entries()){
          if(merged[i]?.trim()||!scan.trim())continue;
          while(merged.length<=i)merged.push("");
          merged[i]=scan;
          added.add(i+1);
        }
        places=pageMap(merged,PREVIEW_TEXT_CHARS,added);
        recognized=places.sections.filter(part=>part[4]==='recognized').length;
        if(scans.length>8||pages.slice(8).some(value=>!value.trim())||t.length>=PREVIEW_TEXT_CHARS||pages.length>=500)places.clipped=true;
        text=places.text?new TextEncoder().encode(places.text):null;
      }else if(t?.trim()){
        text=new TextEncoder().encode(t.slice(0,PREVIEW_TEXT_CHARS));
        recognized=1;
      }
      state=recognized?"done":"empty";
      if(recognized)needs=0;
    }
  }
  if(mapped&&!p.places_ready&&!places)places=emptyMap();
  if (!thumb && !p.thumbnail && bytes && d.renderer?.poster) {
    // Only the sniffed type or a supported Office extension crosses this
    // boundary. No name, object key, account or public location is supplied.
    const source=p.media_type==="application/zip"?await d.db.prepare(
      "SELECT f.name FROM file f JOIN file_version v ON v.id=f.version_id WHERE v.object_key=?1 AND f.scan='clean' AND v.scan='clean' AND f.org_id=?2 AND f.trashed_at IS NULL LIMIT 1"
    ).bind(p.object_key,p.org_id).first<{name:string}>():null;
    const ext=posterExtension(p.media_type,source?.name);
    if (ext) {
      try {
        const poster=await d.renderer.poster(new Blob([bytes]).stream(),bytes.length,ext);
        if(poster && poster.length<=THUMBNAIL_MAX_BYTES)thumb=poster;
      } catch {
        // A failed optional cover must not cost a successfully extracted index.
        if (!p.text_bytes && !text && p.attempts+1<PREVIEW_ATTEMPTS) throw new Error("Cover processing unavailable");
      }
    }
  }
  if (retryThumbnail && !thumb) throw new Error("Cover processing unavailable");
  if (thumb) await d.blobs.put(previewKey(p.object_key, "thumbnail"), thumb, THUMBNAIL_TYPE);
  if (text) await d.blobs.put(previewKey(p.object_key, "text"), text, "text/plain; charset=utf-8");
  // What was made is recorded while the row stays pending: indexing the files that read these bytes is part of
  // finishing, so a failure there leaves the preview to be tried again, and only success marks it done.
  const [made] = await d.db.batch([
    d.db.prepare(`UPDATE preview SET thumbnail = MAX(thumbnail,?), text_bytes = COALESCE(?,text_bytes),
      places_ready=max(places_ready,?),recognition=?,recognized_pages=?,needs_recognition=? WHERE object_key = ? AND state = 'pending'`)
      .bind(thumb ? 1 : 0, text ? text.length : null, places?(p.media_type==="application/zip"?2:1):0,state,recognized,needs,p.object_key),
    ...(places?[d.db.prepare(`INSERT OR REPLACE INTO files_text_map(object_key,sections,cells,clipped)
      SELECT ?,?,?,? WHERE changes()=1`)
      .bind(p.object_key,JSON.stringify(places.sections),JSON.stringify(places.cells),Number(places.clipped))]:[])
  ]);
  if (!made?.meta.changes) {
    // The bytes were deleted while this ran: so is what was made from them.
    await d.blobs.delete([previewKey(p.object_key, "thumbnail"), previewKey(p.object_key, "text")]);
    return;
  }
  if (thumb || p.thumbnail || text || p.text_bytes) {
    // Every file whose current version reads these bytes now shows them. Indexing again is idempotent.
    const { results } = await d.db.prepare("SELECT f.id FROM file f JOIN file_version v ON v.id = f.version_id WHERE v.object_key = ?").bind(p.object_key).all<{ id: string }>();
    for (const f of results) await indexFile(d, f.id);
    // A PDF under a remembered folder joins Stored's memory now that its text exists.
    if (text || p.text_bytes) for (const f of results) await rememberExtracted(d, f.id, p.object_key);
  }
  await d.db.prepare("UPDATE preview SET state = ? WHERE object_key = ? AND state = 'pending'").bind(thumb || p.thumbnail || text || p.text_bytes ? "done" : "none", p.object_key).run();
}

export async function indexStatus(d:Drive,p:Principal,id:string,retry=false) {
  const {file,level}=await fileFor(d,p,id,retry?CONTRIBUTE:VIEWER);
  if (file.scan!=="clean" || file.trashed_at!==null)throw new DriveError("not_found","Unavailable");
  if(retry){
    await d.db.prepare(`UPDATE preview SET state='pending',attempts=0,claimed_at=NULL,created_at=?
      WHERE object_key=(SELECT object_key FROM file_version WHERE id=?) AND state='none' AND created_at<?`)
      .bind(d.now(),file.version_id,d.now()-60000).run();
    await indexSaved(d,file.id,file.version_id,"manual");
  }
  const row=await d.db.prepare(`SELECT v.inspection,f.indexed_bytes AS bytes, f.indexed_version=f.version_id AS fresh,p.state,p.text_bytes,
      f.index_failures,s.through,s.goal,s.attempts,s.next_at,m.clipped,p.needs_recognition,p.recognition,p.recognized_pages
    FROM file f JOIN file_version v ON v.id=f.version_id LEFT JOIN preview p ON p.object_key=v.object_key
    LEFT JOIN files_text_map m ON m.object_key=v.object_key
    LEFT JOIN files_search_tail s ON s.file_id=f.id AND s.version_id=f.version_id WHERE f.id=? AND f.version_id=?`)
    .bind(id,file.version_id).first<{inspection:string;bytes:number|null;fresh:number;state:string|null;text_bytes:number|null;
      needs_recognition:number|null;recognition:string|null;recognized_pages:number|null;
      clipped:number|null;index_failures:number;through:number|null;goal:number|null;attempts:number;next_at:number}>();
  const plain=isText(file.media_type);
  const max=plain?searchableBytes:SEARCH_TEXT_BYTES;
  const bytes=!row?.fresh?0:row.through??row.bytes??0;
  const extending=!!row?.goal&&bytes<row.goal;
  const stalled=!row?.fresh && (row?.index_failures??0)>=3;
  const interrupted=stalled || (extending&&row.attempts>=3&&row.next_at<=d.now());
  const truncated=(plain?file.bytes:row?.text_bytes??0)>max || (row?.clipped ?? ((row?.text_bytes??0)>=PREVIEW_TEXT_CHARS));
  const status=stalled ? "name" : !row?.fresh || row.state==="pending" || (extending&&!interrupted) ? "pending" : !bytes ? "name" : truncated||interrupted?"partial":"text";
  const canRecognize=!!(d.ocr && row && status!=="pending" && !row.recognized_pages && row.needs_recognition!==0 &&
    p.kind==="person" && !p.guest && !p.consent && p.orgId===file.org_id && canWrite(p) && level>=CONTRIBUTE && supportedScan(file.media_type,file.bytes));
  return {inspection:row?.inspection??"basic",status,bytes,max,ocr:!!d.ocr,
    ...(row?.recognized_pages?{recognizedPages:row.recognized_pages}:{}),...(canRecognize?{canRecognize:true}:{}),
    ...(row?.recognition==="empty" || (row?.state==="none" && row.recognition)?{recognitionFailed:true}:{}),
    ...(row?.goal?{goal:row.goal,interrupted}:stalled?{interrupted}:{})} as const;
}

/** A file's thumbnail, under exactly the check its bytes are under: someone who cannot read the file is told there is no such file. */
export async function readThumbnail(d: Drive, p: Principal, id: string, version?:string): Promise<{ file: FileRow; object: BlobObject }> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  if(version!==undefined && file.version_id!==version)throw new DriveError("not_found","No current thumbnail");
  const v = await d.db
    .prepare("SELECT v.object_key FROM file_version v JOIN preview p ON p.object_key = v.object_key AND p.thumbnail = 1 WHERE v.id = ?")
    .bind(file.version_id)
    .first<{ object_key: string }>();
  const object = v ? await d.blobs.get(previewKey(v.object_key, "thumbnail")) : null;
  if (!object) throw new DriveError("not_found", "This file has no thumbnail");
  return { file, object };
}

/** A file's text for a reader (agents' `read_file`): a text file's bytes or a PDF's extracted text, under the check its bytes are under. */
export async function readFileText(d: Drive, p: Principal, id: string, max: number): Promise<{ file: DriveFile; text: string; truncated: boolean } | null> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  await enforce(d,p,file.org_id,id,p.kind==="person"?["download"]:["download","apps"]);
  const v = await d.db.prepare("SELECT object_key, media_type, bytes FROM file_version WHERE id = ?").bind(file.version_id).first<{ object_key: string; media_type: string; bytes: number }>();
  const t = v ? await textOf(d, v.object_key, v.media_type, v.bytes, max) : null;
  return t ? { file: fileView(file), ...t } : null;
}

/**
 * Delete the objects no version reads any more. Safe after the check: a reference is only ever copied from a
 * row that exists inside the same transaction (a restore, a shared upload), so an object nothing reads can
 * never be read again.
 */
async function releaseObjects(d: Drive, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const rows = await d.db.prepare(`SELECT DISTINCT value AS key,
    EXISTS(SELECT 1 FROM files_hold_archive WHERE object_key=value) held FROM json_each(?)
    WHERE NOT EXISTS (SELECT 1 FROM file_version WHERE object_key=value)`).bind(JSON.stringify(keys)).all<{ key: string;held:number }>();
  const gone = rows.results.map(r => r.key);
  if (!gone.length) return;
  const originals=rows.results.filter(r=>!r.held).map(r=>r.key);
  // Previews go with their bytes. The rows first: a preview being made right now then sees its row gone and deletes what it wrote.
  await d.db.prepare("DELETE FROM preview WHERE object_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(gone)).run();
  await d.blobs.delete([...originals, ...gone.flatMap((k) => [previewKey(k, "thumbnail"), previewKey(k, "text")])]);
  // A release racing the preview cleanup must keep its new delete job.
  await d.db.prepare(`DELETE FROM file_cleanup WHERE kind='object' AND ref IN (SELECT value FROM json_each(?))
    AND (ref IN (SELECT value FROM json_each(?)) OR EXISTS(SELECT 1 FROM files_hold_archive WHERE object_key=ref))`)
    .bind(JSON.stringify(gone),JSON.stringify(originals)).run();
}

/**
 * Forget the versions matched by `mine` (one version, or one file) inside the batch that deletes them, with
 * every object key read from their rows in that same transaction, never from a read made before it, so a
 * version that moved to other bytes a moment ago is forgotten where it now points. In order: the keys they
 * read (for the clean-up after commit); the bytes of every key they count that nothing else reads, out of the
 * count; and, for a key another version still reads, the oldest of those now carries its bytes. One version
 * per key counts its bytes, so summing the counted rows counts each key once.
 */
// Check the pin and current version *inside* every statement of the D1
// transaction, including accounting. A simultaneous pin wins if committed first.
const preserved = () => new DriveError("preserved","An active preservation hold prevents permanent deletion");
function holdConflict(err:unknown):never {
 if(String(err).includes("files_preserved"))throw preserved();
 throw err;
}
const releasable = (now:number) => `EXISTS (SELECT 1 FROM file_version r JOIN file f ON f.id=r.file_id
  WHERE r.id=?1 AND NOT EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=r.file_id) AND r.retained_at IS NULL AND COALESCE(r.undo_until,0)<=${now} AND f.version_id<>r.id AND f.trashed_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM files_app_grant g WHERE g.file_id=r.file_id AND g.version_id=r.id AND g.revoked_at IS NULL AND g.expires_at>${now}))`;
function forgetStmts(d: Drive, orgId: string, mine: { col: "id"; value: string; eligible: string } | { col: "file_id"; value: string }): D1PreparedStatement[] {
  const c = mine.col;
  const guard = mine.col === "id" ? " AND " + mine.eligible : "";
  return [
    d.db.prepare(`SELECT DISTINCT object_key FROM file_version WHERE ${c} = ?1${guard}`).bind(mine.value),
    // Capture opening usage on a day whose first operation is a purge.
    peakStmt(d,orgId),
    d.db
      .prepare(
        `UPDATE org_usage SET used_bytes = max(0, used_bytes - (SELECT COALESCE(SUM(v.bytes), 0) FROM file_version v WHERE v.${c} = ?1 AND v.counted = 1${guard}
           AND NOT EXISTS (SELECT 1 FROM file_version o WHERE o.object_key = v.object_key AND o.${c} <> ?1))) WHERE org_id = ?2`,
      )
      .bind(mine.value, orgId),
    d.db
      .prepare(
        `UPDATE file_version SET counted = 1 WHERE id IN (SELECT (SELECT o.id FROM file_version o WHERE o.object_key = v.object_key AND o.${c} <> ?1 ORDER BY o.created_at, o.id LIMIT 1)
           FROM file_version v WHERE v.${c} = ?1 AND v.counted = 1${guard})`,
      )
      .bind(mine.value),
  ];
}

/** The keys the first statement of `forgetStmts` read, from a batch's results. */
const forgottenKeys = (out: D1Result[]): string[] => (out[0]?.results as { object_key: string }[] | undefined ?? []).map((r) => r.object_key);

/** Each author class gets its own rolling history. Retained versions
 * survive outside that window and still count towards physical storage. */
async function pruneVersions(d: Drive, fileId: string, byLink = false, limit=-1): Promise<void> {
  const { results } = await d.db
    .prepare(`SELECT id,org_id FROM (SELECT id,org_id,retained_at,undo_until FROM file_version WHERE file_id = ? AND NOT EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=file_version.file_id) AND created_by_type ${byLink ? "=" : "<>"} 'link' ORDER BY version DESC LIMIT -1 OFFSET ?) WHERE retained_at IS NULL AND COALESCE(undo_until,0)<=? LIMIT ?`)
    .bind(fileId, DRIVE_MAX_VERSIONS,d.now(),limit)
    .all<{ id: string; org_id: string }>();
  for (const v of results) await dropVersion(d, v);
}

async function dropVersion(d: Drive, v: { id: string; org_id: string }, audit?:D1PreparedStatement) {
  // Hold one cutoff across object discovery, quota accounting and deletion.
  const eligible = releasable(Math.trunc(d.now()));
  const out = await d.db.batch([
    ...forgetStmts(d, v.org_id, { col: "id", value: v.id, eligible }),
    d.db.prepare("DELETE FROM file_version WHERE id = ?1 AND "+eligible).bind(v.id),
    ...(audit ? [audit] : []),
  ]);
  await releaseObjects(d, forgottenKeys(out));
  return !!out[4]?.meta.changes;
}

export async function versionAction(d:Drive,p:Principal,id:string,version:string,action:VersionAction,app?:string) {
  if (p.kind!=="person") throw new DriveError("forbidden","Only people manage history");
  const {file,level}=await fileFor(d,p,id,CONTRIBUTE);
  if (file.org_id!==p.orgId || file.trashed_at!==null || file.scan!=="clean") throw new DriveError("not_found","No such file");
  if (app && (!/^[a-z][a-z0-9-]{1,39}$/.test(app) || action!=="keep")) throw new DriveError("invalid","Invalid recipient");
  if (app) await enforce(d, p, file.org_id, id, ["apps"], true);
  const record=await d.db.prepare("SELECT retained_at,retained_by,created_by_type FROM file_version WHERE org_id=? AND file_id=? AND id=? AND scan='clean'")
    .bind(file.org_id,id,version).first<{retained_at:number|null;retained_by:string|null;created_by_type:string}>();
  if (!record) throw new DriveError("not_found","This version is no longer available");
  const manager=level>=LIBRARIAN || (file.created_by_type==="user" && file.created_by===p.userId);
  const audit=auditStmt(d,file.org_id,actorOf(p),"version."+action,id,{version,app:app??null},{when:"changes()=1",args:[]});
  if (action==="delete") {
    if (!manager || level<REMOVE) throw new DriveError("forbidden","Only the file creator or manager with removal rights may remove history");
    if(await d.db.prepare("SELECT 1 FROM files_hold_item WHERE file_id=?").bind(id).first())throw preserved();
    if (file.version_id===version || record.retained_at!==null || !(await dropVersion(d,{id:version,org_id:file.org_id},audit)))
      throw new DriveError("conflict","Current and retained versions cannot be deleted");
    return;
  }
  if (action!=="release" && action!=="keep") throw new DriveError("invalid","Unknown version action");
  if (action==="release" && !manager && record.retained_by!==p.userId) throw new DriveError("forbidden","Only the person who retained it or a manager can release it");
  if (action==="release" && await d.db.prepare("SELECT 1 FROM files_app_grant WHERE file_id=? AND version_id=? AND revoked_at IS NULL AND expires_at>?").bind(id,version,d.now()).first())
    throw new DriveError("conflict","End app access to this version before releasing it");
  const keep=action==="keep";
  const [changed]=await d.db.batch([
    d.db.prepare(`UPDATE file_version SET retained_at=${keep?"COALESCE(retained_at,?)":"?"},retained_by=${keep?"COALESCE(retained_by,?)":"?"},retained_for=${keep?"COALESCE(retained_for,?)":"?"}
      ,retain_until=NULL ${keep?"":",retain_reason=NULL"}
      WHERE id=? AND file_id=? AND scan='clean' AND EXISTS(SELECT 1 FROM file WHERE id=? AND trashed_at IS NULL AND scan='clean'${app?" AND version_id=?":""})
      ${keep?"":`AND retained_at IS NOT NULL AND retained_by=?
       AND NOT EXISTS(SELECT 1 FROM files_app_grant g WHERE g.file_id=file_version.file_id AND g.version_id=file_version.id AND g.revoked_at IS NULL AND g.expires_at>?)
       AND NOT EXISTS(SELECT 1 FROM files_record WHERE version_id=file_version.id AND kind='signature' AND state='completed')
       AND NOT EXISTS(SELECT 1 FROM files_approval a
       WHERE a.version_id=file_version.id AND (a.state='approved' OR (a.state='pending' AND a.due_at>?)))`}`)
      .bind(keep ? d.now():null,keep?p.userId:null,app??null,version,id,id,...(app?[version]:[]),...(keep?[]:[record.retained_by,d.now(),d.now()])),
    audit,
  ]);
  if (!changed?.meta.changes) throw new DriveError("conflict","The version changed");
  if (!keep) await pruneVersions(d,id,record.created_by_type==="link");
}

/** One call for small content (agents' `create_file`, products' attachments): start, one part, complete. */
export async function writeFile(d: Drive, p: Principal, input: { space?: DriveSpace; folderId?: string | null; name: string; bytes: Uint8Array; mediaType?: string; replaceFileId?: string }): Promise<DriveFile> {
  const t = await startUpload(d, p, { ...(input.space ? { space: input.space } : {}), folderId: input.folderId ?? null, name: input.name, bytes: input.bytes.length, mediaType: input.mediaType, replaceFileId: input.replaceFileId });
  for (let n = 1; n <= t.parts; n++) await putPart(d, t.uploadId, t.token, n, input.bytes.subarray((n - 1) * DRIVE_PART_BYTES, n * DRIVE_PART_BYTES));
  return completeUpload(d, t.uploadId, t.token);
}

// ---- reading ---------------------------------------------------------------

export async function getFile(d: Drive, p: Principal, id: string): Promise<{ file: DriveFile; level: number; versions: FileVersionInfo[]; shares: DriveShare[] }> {
  const { file, level } = await fileFor(d, p, id, VIEWER);
  const { results } = await d.db.prepare(`SELECT id, version, bytes, media_type, created_at,retained_at,retained_by,retained_for,created_by_type,created_by,change_note,note_revision,undo_until,retain_until,retain_reason,
    EXISTS(SELECT 1 FROM files_app_grant g WHERE g.file_id=file_version.file_id AND g.version_id=file_version.id AND g.revoked_at IS NULL AND g.expires_at>?)
    OR EXISTS(SELECT 1 FROM files_record WHERE version_id=file_version.id AND kind='signature' AND state='completed')
    OR EXISTS(SELECT 1 FROM files_approval a WHERE a.version_id=file_version.id AND (a.state='approved' OR (a.state='pending' AND a.due_at>?))) AS protected
    FROM file_version WHERE file_id = ? AND scan='clean' ORDER BY version DESC`)
    .bind(d.now(),d.now(),file.id).all<{ id: string; version: number; bytes: number; media_type: string; created_at: number;retained_at:number|null;retained_by:string|null;retained_for:string|null;created_by_type:"user"|"agent"|"app"|"link";created_by:string;change_note:string|null;note_revision:number;protected:number;undo_until:number|null;retain_until:number|null;retain_reason:string|null }>();
  const invited=p.kind==="person"&&!!p.guest;
  const shares = !invited && level >= EDITOR ? await sharesOf(d, "file", file.id) : [];
  const manager=p.kind==="person" && level>=REMOVE && (level>=LIBRARIAN || (file.created_by_type==="user" && file.created_by===p.userId));
  const versions=results.map((v) => ({
    id: v.id, version: v.version, bytes: v.bytes, mediaType: v.media_type, createdAt: iso(v.created_at),
    ...(p.kind==="person" && !invited && p.orgId===file.org_id ? {
      editor:{type:v.created_by_type,...(v.created_by_type==="user"?{id:v.created_by}:{})},
      note:{text:v.change_note??"",revision:v.note_revision,editable:level>=CONTRIBUTE&&canWrite(p)&&(level>=LIBRARIAN||(v.created_by_type==="user"&&v.created_by===p.userId))}
    }:{}),
    ...(v.retained_at!==null && p.kind==="person" ? {retained:{at:iso(v.retained_at),canRelease:!v.protected&&(manager || (level>=CONTRIBUTE && v.retained_by===p.userId)),...(level>=CONTRIBUTE && v.retained_for?{forApp:v.retained_for}:{}),...(v.retain_until?{until:iso(v.retain_until)}:{}),...(v.retain_reason?{reason:v.retain_reason}:{})}}
     :p.kind==="person"&&v.undo_until&&v.undo_until>d.now()?{retained:{at:iso(v.created_at),until:iso(v.undo_until),canRelease:false,undo:true}}:{}),
    ...(v.retained_at===null && !v.protected && manager && v.id!==file.version_id && (v.undo_until??0)<=d.now() ? {removable:true}:{}),
  }));
  if(invited)return {file:{...fileView(file),folderId:null},level,versions:versions.filter(v=>v.id===file.version_id).map(({id,version,bytes,mediaType,createdAt})=>({id,version,bytes,mediaType,createdAt})),shares:[]};
  return { file: fileView(file), level, versions, shares };
}

function roomSummary(file: Pick<FileRow, "trashed_at">, level: number): Pick<DriveRoomSummary,"role"|"trashed"> {
  return {
    role: level >= LIBRARIAN ? "manager" : level >= CONTRIBUTE ? "editor" : level === COMMENTER ? "commenter" : "viewer",
    trashed: file.trashed_at !== null || level === KEEPER,
  };
}

/** Collab can list hundreds of file rooms. Check one page against current
 * file state and membership in a single D1 snapshot, with no version lists,
 * content, names or share details. This is only for same-workspace people.
 * An individual join, write, or access by an agent uses roomAccess. */
export async function roomAccessPage(d: Drive, p: Principal, ids: string[]): Promise<DriveRoomSummary[]> {
  if (p.kind !== "person" || p.guest || !canRead(p)) throw new DriveError("forbidden", "File access required");
  if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => typeof id !== "string" || !/^fil_[A-Za-z0-9]{16,40}$/.test(id)))
    throw new DriveError("invalid","Choose up to 200 files");
  if (!ids.length) return [];
  const picked = JSON.stringify([...new Set(ids)]);
  const [files, grants] = await d.db.batch([
    d.db.prepare(`SELECT f.id,f.org_id,f.folder_id,f.space_kind,f.space_ref,f.trashed_at
      FROM json_each(?2) j CROSS JOIN file f WHERE f.id=j.value AND f.org_id=?1
      AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)`).bind(p.orgId,picked),
    d.db.prepare(pageAccess).bind(p.orgId,p.userId,d.now(),picked)
  ]);
  const rights = new Map((grants!.results as unknown as PageAccess[]).map(row=>[row.id,row]));
  const result: DriveRoomSummary[] = [];
  for (const file of files!.results as unknown as Pick<FileRow,"id"|"org_id"|"folder_id"|"space_kind"|"space_ref"|"trashed_at">[]) {
    const level = await levelOn(d,p,fileNode(file),undefined,undefined,rights.get(file.id));
    if (level >= VIEWER) result.push({id:file.id,...roomSummary(file,level)});
  }
  return result;
}

/**
 * How far `p` reaches a file, for its room in the collab service (ADR 0073): the same check as reading it,
 * whether it is in the trash (its room then takes no new comments), and its versions newest first (a comment
 * anchors to one). A file `p` cannot read is "not found", as everywhere else.
 */
export async function roomAccess(d: Drive, p: Principal, id: string): Promise<{ role: "viewer" | "commenter" | "editor" | "manager"; trashed: boolean; versionIds: string[] }> {
  const { file, level } = await fileFor(d, p, id, VIEWER);
  const { results } = await d.db.prepare("SELECT id FROM file_version WHERE file_id = ? ORDER BY version DESC").bind(file.id).all<{ id: string }>();
  // An archive's room is read only, as a trashed file's is: `trashed` is what the room reads that from.
  return { ...roomSummary(file, level), versionIds: results.map((v) => v.id) };
}

/** A folder `p` may see, trashed or not, with how many live files and folders sit directly in it, and its shares for an editor. */
export async function getFolder(d: Drive, p: Principal, id: string): Promise<{ folder: DriveFolder; level: number; items: number; shares: DriveShare[] }> {
  const { folder, level } = await folderFor(d, p, id, VIEWER);
  const n = await d.db
    .prepare("SELECT (SELECT COUNT(*) FROM folder WHERE parent_id = ? AND trashed_at IS NULL) + (SELECT COUNT(*) FROM file WHERE folder_id = ? AND trashed_at IS NULL) AS n")
    .bind(folder.id, folder.id)
    .first<{ n: number }>();
  const shares = level >= EDITOR ? await sharesOf(d, "folder", folder.id) : [];
  return { folder: folderView(folder), level, items: n?.n ?? 0, shares };
}

async function sharesOf(d: Drive, kind: "file" | "folder", id: string): Promise<DriveShare[]> {
  const { results } = await d.db.prepare("SELECT * FROM share WHERE target_kind = ? AND target_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at").bind(kind, id, d.now()).all<{ id: string; target_kind: "file" | "folder"; target_id: string; grantee_kind: string; grantee_id: string; role: DriveShareRole; expires_at: number | null; created_at: number }>();
  return results.map((s) => ({
    id: s.id,
    target: { kind: s.target_kind, id: s.target_id },
    grantee: (s.grantee_kind === "team" ? { kind:"team",teamId:s.grantee_id } : s.grantee_kind === "person" ? { kind: "person", userId: s.grantee_id } : s.grantee_kind === "agent" ? { kind: "agent", agentId: s.grantee_id } : s.grantee_kind === "workspace" ? { kind: "workspace", orgId: s.grantee_id } : { kind: "link" }) as DriveGrantee,
    role: s.role,
    expiresAt: s.expires_at === null ? null : iso(s.expires_at),
    createdAt: iso(s.created_at),
  }));
}

/** Whether `p` may have this file's bytes: never when blocked; while a scan is pending, only its uploader. */
function servable(p: Principal, f: FileRow): void {
  if (f.scan === "blocked") throw new DriveError("blocked", "This file was blocked by the scan");
  const a = actorOf(p);
  if (f.scan === "pending" && !(a.type === f.created_by_type && a.id === f.created_by)) throw new DriveError("blocked", "This file is still being scanned");
}

export async function readContent(d: Drive, p: Principal, id: string, opts: { versionId?: string; range?: { offset: number; length: number } } = {}): Promise<{ file: FileRow; object: BlobObject; mediaType: string; bytes: number }> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  await enforce(d,p,file.org_id,id,p.kind==="person"?["download"]:["apps","download"]);
  return contentOf(d, file, opts);
}

async function contentOf(d: Drive, file: FileRow, opts: { versionId?: string | undefined; range?: { offset: number; length: number } | undefined }): Promise<{ file: FileRow; object: BlobObject; mediaType: string; bytes: number }> {
  const v = await d.db
    .prepare("SELECT object_key, media_type, bytes, scan FROM file_version WHERE file_id = ? AND id = ?")
    .bind(file.id, opts.versionId ?? file.version_id)
    .first<{ object_key: string; media_type: string; bytes: number; scan: string }>();
  if (!v || v.scan === "blocked") throw new DriveError("not_found", "No such version");
  const object = await d.blobs.get(v.object_key, opts.range);
  if (!object) throw new DriveError("unavailable", "The file's bytes are not readable right now");
  return { file, object, mediaType: v.media_type, bytes: v.bytes };
}

/** Keep the version fixed while a media player seeks. The app checks the
 * session and we check the file grant on every request, even after a long pause.
 * Read only the requested R2 range and stream it across the Worker binding. */
export async function streamContent(d: Drive, p: Principal, id: string, opts: DriveReadOptions): Promise<Response> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  await enforce(d,p,file.org_id,id,p.kind!=="person"?["apps","download"]:opts.offline?["offline","download"]:["download"]);
  if(p.kind==="person"&&p.guest&&opts.versionId&&opts.versionId!==file.version_id)throw new DriveError("not_found","No such version");
  const v = await d.db.prepare("SELECT object_key, media_type, bytes FROM file_version WHERE file_id = ? AND id = ? AND scan = 'clean'")
    .bind(id, opts.versionId ?? file.version_id)
    .first<{ object_key: string; media_type: string; bytes: number }>();
  if (!v) throw new DriveError("not_found", "No such version");
  if (opts.rendition) {
    if (!d.renderer || p.kind!=="person" || p.guest || opts.download || !opts.versionId || !renditionFormat.safeParse(opts.rendition).success)
      throw new DriveError("not_found","Preview unavailable");
    const preview=await d.db.prepare("SELECT object_key,bytes FROM files_rendition WHERE version_id=? AND org_id=? AND format=? AND bytes>0 AND expires_at>?")
      .bind(opts.versionId,p.orgId,opts.rendition,d.now()).first<{object_key:string;bytes:number}>();
    if(!preview)throw new DriveError("not_found","Preview unavailable");
    const types = {
      paper:["Preview.pdf","application/pdf"],
      mobile:["Preview.mp4","video/mp4"],
      compact:["Preview.mp4","video/mp4"],
      photo:["Preview.webp","image/webp"],
    } as const satisfies Record<NonNullable<DriveReadOptions["rendition"]>, readonly [string, string]>;
    const [name, media_type] = types[opts.rendition];
    return streamVersion(d,{name},{...preview,media_type},opts);
  }
  return streamVersion(d, file, v, opts);
}

/** Called only after authorizing this exact version for the current request. */
export async function streamVersion(d: Drive, file: { name: string }, v: { bytes: number; media_type: string; object_key: string }, opts: DriveReadOptions) {
  const range = parseRange(opts.range, v.bytes);
  if (opts.range && !range)
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${v.bytes}`, "accept-ranges": "bytes", "cache-control": "no-store" } });
  // A browser can ask for an entire video just to read its metadata. Let
  // the store start small for playback. Explicit downloads keep one GET.
  const playback = !opts.download && v.bytes > 0 && /^(audio|video)\//.test(v.media_type);
  const span = playback ? { offset: range?.offset ?? 0, length: range?.length ?? v.bytes, playback: true } : range ?? undefined;
  const object = await d.blobs.get(v.object_key, span);
  if (!object) throw new DriveError("unavailable", "File content unavailable");
  return contentResponse({ file, object, mediaType: v.media_type, bytes: v.bytes }, range, { cache: "private, no-store", download: opts.download });
}

/** A URL anyone holding it may read for five minutes: `<img src>`, a download button, a product's page. */
export async function signedUrl(d: Drive, p: Principal, id: string, opts: { download?: boolean } = {}): Promise<{ url: string; expiresAt: string }> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  if(await isLimited(d,id))throw new DriveError("forbidden","Use the signed-in viewer for limited files");
  await enforce(d,p,file.org_id,id,["download","external"],true);
  const exp = Math.floor(d.now() / 1000) + DRIVE_SIGNED_URL_SECONDS;
  const disp = opts.download ? "a" : "i";
  const sig = await hmacSha256Hex(d.urlSecret, `${file.id}.${file.version_id}.${exp}.${disp}`+(file.delivery_epoch?"."+file.delivery_epoch:""));
  return { url: `${d.publicUrl}/c/${file.id}/${file.version_id}?exp=${exp}&d=${disp}&sig=${sig}`, expiresAt: iso(exp * 1000) };
}

export async function readSigned(d: Drive, fileId: string, versionId: string, exp: number, disp: string, sig: string, range?: { offset: number; length: number }) {
  const file = await fileRow(d,fileId);
  const want = await hmacSha256Hex(d.urlSecret, `${fileId}.${versionId}.${exp}.${disp}`+(file?.delivery_epoch?"."+file.delivery_epoch:""));
  if (!constantTimeEqual(want, sig) || exp * 1000 < d.now()) throw new DriveError("not_found", "This link has expired");
  if (!file || file.scan === "blocked" || await isLimited(d,fileId)) throw new DriveError("not_found", "No such file");
  await enforce(d,null,file.org_id,file.id,["download","external"]);
  return { ...(await contentOf(d, file, { versionId, range })), download: disp === "a" };
}

/** Bound the two kinds of children independently. Callers that only browse
 * folders can stop as soon as a page has fewer than 100 folders. Internal
 * consumers that need the complete set retain their existing unpaged read. */
async function childrenOf(d: Drive, where: string, args: string[], page?: { cursor?: string }) {
  if (page?.cursor && !/^\d{1,9}$/.test(page.cursor)) throw new DriveError("invalid", "Invalid folder cursor");
  const offset = Number(page?.cursor || 0);
  const limit = page ? " LIMIT 101 OFFSET ?" : "";
  where += " AND id NOT IN (SELECT target_id FROM file_deletion)";
  const values = page ? [...args, offset] : args;
  const [fo, fi] = await Promise.all([
    d.db.prepare(`SELECT * FROM folder WHERE ${where.replace("PARENT", "parent_id")} ORDER BY name COLLATE NOCASE, id${limit}`).bind(...values).all<FolderRow>(),
    d.db.prepare(`SELECT * FROM file WHERE ${where.replace("PARENT", "folder_id")}${page ? " AND scan = 'clean'" : ""} ORDER BY name COLLATE NOCASE, id${limit}`).bind(...values).all<FileRow>(),
  ]);
  return {
    folders: (page ? fo.results.slice(0, 100) : fo.results).map(folderView),
    files: (page ? fi.results.slice(0, 100) : fi.results).map(fileView),
    ...(page && (fo.results.length > 100 || fi.results.length > 100) ? { cursor: String(offset + 100) } : {}),
  };
}

async function visibleToTool<T extends {files:DriveFile[];folders:DriveFolder[]}>(d:Drive,p:Principal,org:string,children:T):Promise<T>{
  if(p.kind==="person"&&p.orgId===org)return children;
  const ids=[...children.files,...children.folders].map(item=>item.id);
  const hidden=await restricted(d,p,org,ids,p.kind==="person"?["external"]:["apps"],true);
  return {...children,files:children.files.filter(row=>!hidden.has(row.id)),folders:children.folders.filter(row=>!hidden.has(row.id))};
}
export async function listFolder(d: Drive, p: Principal, at: { space?: DriveSpace; folderId?: string | null; trashed?: boolean }, page?: { cursor?: string; read?: (scope: { parent: string } | { kind: string; ref: string }) => Promise<Omit<DriveListing, "folder">> }): Promise<DriveListing> {
  if (!canRead(p)) throw new DriveError("not_found", "No such folder");
  await ensureOrg(d, p.orgId, p.kind !== "agent" && p.personal);
  const trashed = at.trashed ? "IS NOT NULL" : "IS NULL";
  if (at.folderId) {
    const { folder, level } = await folderFor(d, p, at.folderId, VIEWER);
    const [children, path] = await Promise.all([
      page?.read ? page.read({ parent: folder.id }) : childrenOf(d, `PARENT = ? AND trashed_at ${trashed}`, [folder.id], page),
      pathTo(d, p, folder),
    ]);
    const visible: Omit<DriveListing,"folder"> = await visibleToTool(d,p,folder.org_id,children);
    const role = folder.space_kind === "team" ? libraryRoleOf(level) : undefined;
    return { folder: folderView(folder), writable: canWrite(p) && level >= CONTRIBUTE && folder.trashed_at === null, path,
      ...visible, ...(role ? {libraryRoles:{...visible.libraryRoles,[folder.id]:role}} : {}) };
  }
  const s = p.kind === "app" ? ({ kind: "app", appId: p.appId } as const) : (at.space ?? ({ kind: "workspace" } as const));
  const key = spaceKey(s);
  const level = await levelOn(d, p, { kind: "folder", id: `root:${key.kind}:${key.ref}`, org_id: p.orgId, space_kind: key.kind, space_ref: key.ref, parent: null });
  // The trash lists everything trashed in the space, wherever it was.
  const where = at.trashed ? `trashed_at IS NOT NULL AND trashed_via IS NULL` : `trashed_at IS NULL AND PARENT IS NULL`;
  // A team's space someone cannot reach is not found, the same whether or not the team exists.
  if (level < VIEWER && key.kind === "team") throw new DriveError("not_found", "No such space");
  if (level < VIEWER) {
    // No standing in the space: only what was shared with `p` directly, at the root of their view.
    return { folder: null, folders: [], files: at.trashed ? [] : await sharedWith(d, p) };
  }
  const children = page?.read ? await page.read(key) : await childrenOf(d, `org_id = ? AND space_kind = ? AND space_ref = ? AND ${where}`, [p.orgId, key.kind, key.ref], page);
  return { folder: null, writable: canWrite(p) && level >= CONTRIBUTE, ...await visibleToTool(d,p,p.orgId,children) };
}

/**
 * The folders above `folder`, outermost first, as far up as `p` may see: a member of the space sees the whole
 * chain, someone reaching a folder only through a share sees it from the shared folder down.
 */
async function pathTo(d: Drive, p: Principal, folder: FolderRow): Promise<DriveFolder[]> {
  const chain = await ancestors(d, folder.parent_id);
  if (!chain.length) return [];
  const root: Node = { kind: "folder", id: `root:${folder.space_kind}:${folder.space_ref}`, org_id: folder.org_id, space_kind: folder.space_kind, space_ref: folder.space_ref, parent: null };
  const seen: FolderRow[] = [];
  if ((await levelOn(d, p, root)) >= VIEWER) seen.push(...chain);
  else for (const f of chain) {
    if ((await levelOn(d, p, folderNode(f))) < VIEWER) break;
    seen.push(f);
  }
  return seen.reverse().map(folderView);
}

/** Recheck a candidate (including one from personal history) before displaying it.
 * This uses the content authority, including inherited grants, teams and archives. */
export async function visibleItem(d: Drive, p: Principal, id: string) {
  if (!canRead(p)) return null;
  if (id.startsWith("fld_")) {
    const folder = await folderRow(d, id);
    if (!folder || folder.org_id !== p.orgId || folder.trashed_at !== null) return null;
    const level = await levelOn(d, p, folderNode(folder));
    return level >= VIEWER ? { folder: folderView(folder), writable: level >= CONTRIBUTE && canWrite(p) } : null;
  }
  const file = await fileRow(d, id);
  if (!file || file.org_id !== p.orgId || file.trashed_at !== null || file.scan !== "clean") return null;
  const level = await levelOn(d, p, fileNode(file));
  return level >= VIEWER ? { file: fileView(file), writable: level >= CONTRIBUTE && canWrite(p) } : null;
}

/** Resolve a discovery page without a separate D1 round-trip for each
 * workspace item. Re-read live records and rights, including inherited grants
 * and team archives, just as a direct open does. */
export async function visiblePage(d: Drive, p: Principal, ids: string[], trashed = false, levels?: Map<string,number>) {
  const visible = new Map<string, NonNullable<Awaited<ReturnType<typeof visibleItem>>>>();
  if (!canRead(p) || !ids.length) return visible;
  const args = [p.orgId, JSON.stringify(ids)];
  const state = trashed ? "trashed_at IS NOT NULL AND trashed_via IS NULL AND id NOT IN (SELECT target_id FROM file_deletion)" : "trashed_at IS NULL";
  // Keep the bounded ID set on the left. An IN filter plus org_id would
  // otherwise scan the tenant index for every page on a fresh D1 database.
  const picked = "(SELECT DISTINCT value AS picked_id FROM json_each(?2))";
  const [files, folders, grants] = await d.db.batch([
    d.db.prepare(`SELECT f.* FROM ${picked} CROSS JOIN file f WHERE f.id=picked_id AND f.org_id=?1 AND ${state} AND f.scan='clean'`).bind(...args),
    d.db.prepare(`SELECT f.* FROM ${picked} CROSS JOIN folder f WHERE f.id=picked_id AND f.org_id=?1 AND ${state}`).bind(...args),
    ...(p.kind==="person"&&!p.guest ? [d.db.prepare(pageAccess).bind(p.orgId,p.userId,d.now(),args[1])]
      :p.kind==="agent"?[d.db.prepare(agentPageAccess).bind(p.orgId,p.agentId,d.now(),args[1])]:[]),
  ]);
  const facts=new Map(((grants?.results??[]) as unknown as PageAccess[]).map(row=>[row.id,row]));
  const rows = [...files!.results as unknown as FileRow[], ...folders!.results as unknown as FolderRow[]];
  const denied=new Set<string>();
  if(p.kind!=="person"){
    for(let start=0;start<rows.length;start+=100){
      const chunk=rows.slice(start,start+100).map(r=>r.id);
      for(const id of await restricted(d,p,p.orgId,chunk,["apps"],true))denied.add(id);
    }
  }
  for (let start = 0; start < rows.length; start += 5) {
    await Promise.all(rows.slice(start, start + 5).map(async row => {
      if (denied.has(row.id)) return;
      const access = facts.get(row.id);
      // Recheck the Trash itself when reopening a search or an exact
      // selection. A surviving file grant alone is insufficient after
      // a library departure. Use the same snapshot as the content rows.
      if (trashed && p.kind === "person") {
        if (p.guest || (row.space_kind === "team" && (!access?.known || (p.role === "member" && !access.member)))) return;
        if (row.space_kind === "app" && p.role === "member") return;
        if (row.space_kind === "private" && row.space_ref !== p.userId && (p.role === "member" || !access?.departed)) return;
      }
      const level = await effectiveLevel(d, p, "folder_id" in row ? fileNode(row) : folderNode(row),undefined,undefined,access);
      if (level < VIEWER) return;
      levels?.set(row.id,level);
      const writable = level >= CONTRIBUTE && canWrite(p);
      visible.set(row.id, "folder_id" in row ? { file: fileView(row), writable } : { folder: folderView(row), writable });
    }));
  }
  return visible;
}

/** Files shared with this person or agent directly (the "Shared with me" view). */
export async function sharedWith(d: Drive, p: Principal): Promise<DriveFile[]> {
  if (p.kind === "app") return [];
  const [kind, gid] = p.kind === "person" ? ["person", p.userId] : ["agent", p.agentId];
  const { results } = await d.db
    .prepare(`SELECT DISTINCT file.* FROM share JOIN file ON file.id = share.target_id WHERE share.target_kind = 'file'
      AND ((share.grantee_kind = ? AND share.grantee_id = ?) OR (share.grantee_kind='team' AND EXISTS(
        SELECT 1 FROM team_member m JOIN team t ON t.org_id=m.org_id AND t.team_id=m.team_id
        WHERE m.user_id=? AND m.org_id=share.org_id AND m.team_id=share.grantee_id AND t.deleted_at IS NULL))) AND share.org_id = ? AND file.trashed_at IS NULL AND NOT ${archivedSql("file")} AND (share.expires_at IS NULL OR share.expires_at > ?) ORDER BY file.name LIMIT 200`)
    .bind(kind, gid, p.kind==="person"?p.userId:"",p.orgId, d.now())
    .all<FileRow>();
  if(p.kind==="agent")return (await visibleToTool(d,p,p.orgId,{files:results.map(fileView),folders:[]})).files;
  return results.map(fileView);
}

export async function search(d: Drive, p: Principal, query: string, opts: { semantic?: boolean; limit?: number } = {}): Promise<DriveFile[]> {
  if (!canRead(p)) return [];
  const limit = Math.max(0,Math.min(opts.limit ?? 20, 50));
  const seen=new Set<string>();
  const out:DriveFile[]=[];
  const accept=async (ids:string[])=>{
    const next=[...new Set(ids)].filter(id=>!seen.has(id));
    if(!next.length)return false;
    const visible=await visiblePage(d,p,next);
    for(const id of next) {
      seen.add(id);
      const file=visible.get(id)?.file;
      if(file)out.push(file);
      if(out.length>=limit)break;
    }
    return true;
  };
  // Directory filters run in the index and each page is reauthorized
  // here against the live file and delivery policy. A rejected page
  // doesn't truncate the following matches.
  const pageSize=p.kind==="person"?80:32;
  for(let offset=0;out.length<limit;offset+=pageSize){
    const page=await d.text.query(p.orgId,query,pageSize,{actor:p,now:d.now(),offset});
    if(!await accept(page)||page.length<pageSize)break;
  }
  if (out.length<limit && opts.semantic!==false && d.semantic)
    await accept(await d.semantic.query(p.orgId,query,limit*2).catch(()=>[]));
  return out;
}

// ---- changes ---------------------------------------------------------------

export async function renameFile(d: Drive, p: Principal, id: string, name: string): Promise<void> {
  const n = DriveName.safeParse(name);
  if (!n.success) throw new DriveError("invalid", "A name without slashes");
  const { file } = await fileFor(d, p, id, ARRANGE);
  await d.db.batch([d.db.prepare("UPDATE file SET name = ?, updated_at = ?, revision = revision + 1 WHERE id = ?").bind(n.data, d.now(), file.id), auditStmt(d, file.org_id, actorOf(p), "file.renamed", file.id)]);
  await indexSaved(d, file.id, file.version_id);
}

export async function moveFile(d: Drive, p: Principal, id: string, folderId: string | null): Promise<void> {
  await (await prepareFileMove(d, p, id, folderId)).commit();
}

function relocationSpace(row: FileRow | FolderRow, p: Principal) {
  if (row.space_kind === "workspace") return "workspace";
  if (row.space_kind === "team") return "team:" + row.space_ref;
  if (row.space_kind === "private" && p.kind === "person" && row.space_ref === p.userId) return "private";
  return null;
}

// Reuse the transaction guard so a changed path aborts the update,
// audit and notification together. No grantee data is persisted.
function moveGuard(d: Drive, seal: MoveSeal, check: string, values: unknown[]) {
  const path = reviewedWhen(seal, d.now());
  return d.db.prepare(`INSERT INTO files_upload_guard(valid) SELECT (${path.when}) AND EXISTS (${check})`).bind(...path.args, ...values);
}

export function prepareMove(d: Drive, p: Principal, id: string, folder: string | null) {
  return id.startsWith("fld_") ? prepareFolderMove(d, p, id, folder) : prepareFileMove(d, p, id, folder);
}

async function prepareFileMove(d: Drive, p: Principal, id: string, folderId: string | null) {
  const { file } = await fileFor(d, p, id, ARRANGE);
  if (folderId) {
    const { folder } = await folderFor(d, p, folderId, ARRANGE);
    // Moving never changes a file's space: that would change who sees it behind its owner's back.
    if (folder.org_id !== file.org_id || folder.space_kind !== file.space_kind || folder.space_ref !== file.space_ref)
      throw new DriveError("invalid", "A file moves within its own space");
    if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
  }
  await checkRelocation(d, file.org_id, id, folderId);
  if (!(await sameBoundary(d, file.folder_id, folderId))) throw new DriveError("invalid", "Use a copy to cross a limited folder boundary");
  const actor = actorOf(p);
  return {
    org: file.org_id,
    space: relocationSpace(file, p),
    name: file.name,
    parent: file.folder_id,
    version: file.version_id,
    revision: file.revision,
    trashed: file.trashed_at !== null,
    commit: async (review?: MoveSeal) => {
      const guard = review
        ? [
            moveGuard(
              d,
              review,
              "SELECT 1 FROM file WHERE id=? AND org_id=? AND space_kind=? AND space_ref=? AND folder_id IS ? AND revision=? AND version_id=? AND name=? AND trashed_at IS NULL",
              [id, file.org_id, file.space_kind, file.space_ref, file.folder_id, file.revision, file.version_id, file.name],
            ),
          ]
        : [];
      await d.db.batch([
        ...guard,
        d.db
          .prepare("UPDATE file SET folder_id = ?, updated_at = ?, revision = revision + 1 WHERE id = ?")
          .bind(folderId, d.now(), file.id),
        eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileMoved, driveUrn("file", file.id), {
          org: file.org_id,
          fileId: file.id,
          space: file.space_kind,
          by: evActor(actor),
          folderId,
        }),
        auditStmt(d, file.org_id, actor, "file.moved", file.id, { folder: folderId, ...(review ? { reviewed: 1 } : {}) }),
      ]);
      return file.revision + 1;
    },
  };
}

export async function renameFolder(d: Drive, p: Principal, id: string, name: string): Promise<void> {
  const n = DriveName.safeParse(name.trim());
  if (!n.success) throw new DriveError("invalid", "Choose a valid folder name");
  const { folder } = await folderFor(d, p, id, ARRANGE);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "Restore this folder first");
  await d.db.batch([
    d.db.prepare("UPDATE folder SET name = ?, updated_at = ? WHERE id = ?").bind(n.data, d.now(), id),
    auditStmt(d, folder.org_id, actorOf(p), "folder.renamed", id),
  ]);
}

/** A move preserves the space. D1 checks cycles and total subtree depth at
 * mutation time, including concurrent moves and descendants in the trash. */
export async function moveFolder(d: Drive, p: Principal, id: string, parent: string | null): Promise<void> {
  const move = await prepareFolderMove(d, p, id, parent);
  if (move) await move.commit();
}
async function prepareFolderMove(d: Drive, p: Principal, id: string, parent: string | null) {
  const { folder } = await folderFor(d, p, id, ARRANGE);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "Restore this folder first");
  if (folder.parent_id === parent) return;
  await checkRelocation(d, folder.org_id, id, parent);
  const space = spaceOf(folder.space_kind, folder.space_ref);
  const into = await placeFor(d, p, space, parent);
  if (folder.limited_id === id || !(await sameBoundary(d, folder.parent_id, parent)))
    throw new DriveError("invalid", "Move only within the same limited folder");
  if (p.orgId !== folder.org_id || into.kind !== folder.space_kind || into.ref !== folder.space_ref || id === parent)
    throw new DriveError("invalid", "Move a folder within its own space");
  return {
    org: folder.org_id,
    space: relocationSpace(folder, p),
    name: folder.name,
    parent: folder.parent_id,
    version: null,
    revision: folder.updated_at ?? null,
    trashed: false,
    commit: async (review?: MoveSeal) => {
      const guard = review
        ? [
            moveGuard(
              d,
              review,
              "SELECT 1 FROM folder WHERE id=? AND org_id=? AND space_kind=? AND space_ref=? AND parent_id IS ? AND updated_at IS ? AND name=? AND limited_id IS ? AND trashed_at IS NULL",
              [
                id,
                folder.org_id,
                folder.space_kind,
                folder.space_ref,
                folder.parent_id,
                folder.updated_at ?? null,
                folder.name,
                folder.limited_id,
              ],
            ),
          ]
        : [];
      // Folders predate file revisions. Advance the instant even when the
      // previous move used this same clock tick.
      const at = Math.max(d.now(), (folder.updated_at ?? 0) + 1);
      try {
        await d.db.batch([
          ...guard,
          d.db.prepare("UPDATE folder SET parent_id = ?, updated_at = ? WHERE id = ?").bind(parent, at, id),
          auditStmt(d, folder.org_id, actorOf(p), "folder.moved", id, { folder: parent, ...(review ? { reviewed: 1 } : {}) }),
        ]);
      } catch (err) {
        if (String(err).includes("invalid_folder_move"))
          throw new DriveError("invalid", "This move would create a loop or exceed the folder depth limit");
        throw err;
      }
      return at;
    },
  };
}

/** Trash a file, or a folder with everything in it. Reversible for 30 days. */
export async function trash(d: Drive, p: Principal, id: string): Promise<void> {
  const actor = actorOf(p);
  const now = d.now();
  if (id.startsWith("fld_")) {
    const { folder } = await folderFor(d, p, id, KEEPER);
    if (folder.trashed_at !== null) return;
    const sub = `WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT f.id FROM folder f JOIN t ON f.parent_id = t.id) `;
    await d.db.batch([
      d.db.prepare(`${sub}UPDATE folder SET trashed_at = ?, trashed_via = ? WHERE id IN (SELECT id FROM t) AND id <> ? AND trashed_at IS NULL`).bind(folder.id, now, folder.id, folder.id),
      d.db.prepare(`${sub}UPDATE file SET trashed_at = ?, trashed_via = ?, revision = revision + 1 WHERE folder_id IN (SELECT id FROM t) AND trashed_at IS NULL`).bind(folder.id, now, folder.id),
      d.db.prepare("UPDATE folder SET trashed_at = ? WHERE id = ?").bind(now, folder.id),
      auditStmt(d, folder.org_id, actor, "folder.trashed", folder.id),
      ...endEditLinksStmts(d, folder.org_id, actor, { sql: "SELECT id FROM file WHERE trashed_via = ?", args: [folder.id] }),
    ]).catch(lockConflict);
    await afterTrash(d, folder.org_id, actor);
    return;
  }
  const { file } = await fileFor(d, p, id, KEEPER);
  if (file.trashed_at !== null) return;
  await d.db.batch([
    d.db.prepare("UPDATE file SET trashed_at = ?, trashed_via = NULL, revision = revision + 1 WHERE id = ? AND trashed_at IS NULL").bind(now, file.id),
    eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileTrashed, driveUrn("file", file.id), { org: file.org_id, fileId: file.id, space: file.space_kind, by: evActor(actor) }),
    auditStmt(d, file.org_id, actor, "file.trashed", file.id),
    ...endEditLinksStmts(d, file.org_id, actor, { sql: "SELECT ?", args: [file.id] }),
  ]).catch(lockConflict);
  await afterTrash(d, file.org_id, actor);
}

export async function restore(d: Drive, p: Principal, id: string): Promise<void> {
  const actor = actorOf(p);
  if (id.startsWith("fld_")) {
    const { folder } = await folderFor(d, p, id, REMOVE);
    if (folder.trashed_at === null) return;
    if(folder.limited_id && folder.parent_id && (await folderRow(d,folder.parent_id))?.trashed_at!==null) throw new DriveError("conflict","Restore the limited parent folder first");
    await d.db.batch([
      d.db.prepare("UPDATE folder SET parent_id = NULL WHERE id = ? AND parent_id IN (SELECT id FROM folder WHERE trashed_at IS NOT NULL)").bind(folder.id),
      d.db.prepare("UPDATE folder SET trashed_at = NULL, trashed_via = NULL WHERE id = ? OR trashed_via = ?").bind(folder.id, folder.id),
      d.db.prepare("UPDATE file SET trashed_at = NULL, trashed_via = NULL, revision = revision + 1 WHERE trashed_via = ?").bind(folder.id),
      auditStmt(d, folder.org_id, actor, "folder.restored", folder.id),
    ]);
    return;
  }
  const { file } = await fileFor(d, p, id, REMOVE);
  if (file.trashed_at === null) return;
  // A file trashed with its folder comes back to the root of its space if the folder stays in the trash.
  const parentTrashed = file.folder_id ? (await folderRow(d, file.folder_id))?.trashed_at !== null : false;
  if(parentTrashed&&await isLimited(d,id))throw new DriveError("conflict","Restore the limited parent folder first");
  await d.db.batch([
    d.db.prepare("UPDATE file SET trashed_at = NULL, trashed_via = NULL, folder_id = ?, revision = revision + 1 WHERE id = ?").bind(parentTrashed ? null : file.folder_id, file.id),
    eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileRestored, driveUrn("file", file.id), { org: file.org_id, fileId: file.id, space: file.space_kind, by: evActor(actor) }),
    auditStmt(d, file.org_id, actor, "file.restored", file.id),
  ]);
}

/**
 * Delete forever, from the trash only, by a person (or the app in its own space). Agents never purge.
 * `lastCopy`: no other live file the caller can see in the workspace holds the same bytes, so these bytes are
 * gone for them. Asked only about files the caller reaches, so it says nothing about a space they cannot see.
 */
export async function purge(d: Drive, p: Principal, id: string): Promise<{ lastCopy: boolean }> {
  if (p.kind === "agent") throw new DriveError("forbidden", "Only people empty the trash");
  const { file } = await fileFor(d, p, id, KEEPER);
  if (file.trashed_at === null) throw new DriveError("conflict", "Move it to the trash first");
  const lastCopy = !(await sameBytesVisible(d, p, file));
  await purgeFile(d, file, actorOf(p), "purged");
  return { lastCopy };
}

/** Whether a live file other than `file` that `p` can see holds its bytes. At most 50 candidates are checked; past them it answers no, which warns. */
async function sameBytesVisible(d: Drive, p: Principal, file: FileRow): Promise<boolean> {
  const { results } = await d.db
    .prepare("SELECT * FROM file WHERE org_id = ? AND sha256 = ? AND trashed_at IS NULL AND id <> ? AND scan <> 'blocked' LIMIT 50")
    .bind(file.org_id, file.sha256, file.id)
    .all<FileRow>();
  for (const f of results) if ((await levelOn(d, p, fileNode(f))) >= VIEWER) return true;
  return false;
}

async function purgeFile(d: Drive, file: FileRow, actor: Actor, reason: "purged" | "trash_expired" | "organization_deleted"): Promise<void> {
  // An object another file's version still reads (same bytes, stored once) stays, and that version now carries
  // its bytes. Decided in the same transaction as the delete, from the rows as they stand then.
  const out = await d.db.batch([
    d.db.prepare("INSERT INTO file_purge_guard(id,revision,trashed_at) VALUES (?,?,?)").bind(file.id, file.revision, file.trashed_at),
    ...(file.scan==="blocked" && file.trashed_at===null ? [d.db.prepare("UPDATE file SET trashed_at=? WHERE id=? AND scan='blocked'").bind(d.now(),file.id)] : []),
    ...forgetStmts(d, file.org_id, { col: "file_id", value: file.id }),
    d.db.prepare("DELETE FROM share WHERE target_kind = 'file' AND target_id = ?").bind(file.id),
    d.db.prepare("DELETE FROM file_version WHERE file_id = ?").bind(file.id),
    d.db.prepare("DELETE FROM file WHERE id = ?").bind(file.id),
    eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileDeleted, driveUrn("file", file.id), { org: file.org_id, fileId: file.id, space: file.space_kind, by: evActor(actor), reason }),
    auditStmt(d, file.org_id, actor, "file.deleted", file.id, { reason, space: file.space_kind, ref: file.space_ref }),
  ]).catch(err => {
    if (String(err).includes("files_preserved")) throw preserved();
    if (String(err).includes("file_changed_before_purge")) throw new DriveError("conflict", "The item changed before deletion");
    throw err;
  });
  await releaseObjects(d, forgottenKeys(out.slice(file.scan==="blocked"&&file.trashed_at===null?2:1)));
  await removeSearch(d, file.org_id, [file.id]);
}

/** Make an earlier version current again, as a new version pointing at the same bytes: nothing is copied, nothing lost. */
export async function restoreVersion(d: Drive, p: Principal, id: string, versionId: string, recovery?:{plan:string;expected:string;revision:number;until:number}): Promise<{ version: number; previousVersion: string }> {
  const { file } = await fileFor(d, p, id, CONTRIBUTE);
  if(recovery&&(file.version_id!==recovery.expected||file.revision!==recovery.revision||file.trashed_at!==null||file.scan!=="clean"))throw new DriveError("conflict","This file changed since the preview");
  await checkContentLock(d,file.id);
  const v = await d.db.prepare("SELECT * FROM file_version WHERE file_id = ? AND id = ?").bind(file.id, versionId).first<{ object_key: string; bytes: number; sha256: string; media_type: string; scan: "clean" | "pending" | "blocked" }>();
  if (!v || v.scan === "blocked") throw new DriveError("not_found", "No such version");
  const actor = actorOf(p);
  const newVersion = newId("ver");
  const now = d.now();
  // The new version copies its object from the old version's row inside the transaction: if that version was
  // pruned a moment ago, nothing is written and nothing ever reads an object that may be gone.
  await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at)
         SELECT ?, f.id, f.org_id, f.version + 1, v.object_key, v.bytes, 0, v.sha256, v.media_type, v.scan, ?, ?, ?
          FROM file f JOIN file_version v ON v.id = ? AND v.file_id = f.id WHERE f.id = ? AND f.version_id=? AND f.revision=?
          ${recovery?`AND v.scan='clean' AND f.trashed_at IS NULL AND EXISTS(SELECT 1 FROM files_rewind WHERE id=? AND expires_at>? AND started_at IS NOT NULL AND applied_at IS NULL)
            AND NOT EXISTS(SELECT 1 FROM files_rewind_item WHERE plan_id=? AND file_id=f.id)
            AND NOT EXISTS(SELECT 1 FROM files_approval WHERE file_id=f.id AND state='pending' AND due_at>?)`:""}`,
      )
      .bind(newVersion, actor.type, actor.id, now, versionId, file.id,file.version_id,file.revision,...(recovery?[recovery.plan,now,recovery.plan,now]:[])),
    d.db
      .prepare("UPDATE file SET version = version + 1, version_id = ?, media_type = ?, bytes = ?, sha256 = ?, scan = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM file_version WHERE id = ?)")
      .bind(newVersion, v.media_type, v.bytes, v.sha256, v.scan, now, file.id, newVersion),
    eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileVersioned, driveUrn("file", file.id), { org: file.org_id, fileId: file.id, space: file.space_kind, by: evActor(actor), versionId: newVersion, version: file.version + 1 }, newVersion),
    auditStmt(d, file.org_id, actor, "file.version_restored", file.id, { from: versionId, version: newVersion }, newVersion),
    ...(recovery?[
      d.db.prepare("UPDATE file_version SET undo_until=max(COALESCE(undo_until,0),?) WHERE id=? AND EXISTS(SELECT 1 FROM file_version WHERE id=?)")
        .bind(recovery.until,file.version_id,newVersion),
      d.db.prepare("UPDATE file_version SET change_note=?,note_by=?,note_revision=1 WHERE id=?").bind("Recovered an earlier version",actor.id,newVersion),
      d.db.prepare(`INSERT INTO files_rewind_item(plan_id,file_id,prior_id,new_id,revision)
       SELECT ?,id,?,version_id,revision FROM file WHERE id=? AND version_id=?`).bind(recovery.plan,file.version_id,file.id,newVersion)
    ]:[]),
  ]).catch(lockConflict);
  if (!(await d.db.prepare("SELECT 1 AS x FROM file_version WHERE id = ?").bind(newVersion).first())) throw new DriveError("not_found", "No such version");
  if (v.scan === "clean") await indexSaved(d, file.id, newVersion);
  await pruneVersions(d, file.id);
  return { version: file.version + 1, previousVersion: file.version_id };
}

// ---- sharing ---------------------------------------------------------------

export async function isLimited(d:Drive,id:string) {
  return !!await d.db.prepare("SELECT 1 FROM files_limited WHERE id=?").bind(id).first();
}

async function sameBoundary(d:Drive,a:string|null,b:string|null){
  if(a===b)return true;
  return !!await d.db.prepare("SELECT 1 WHERE (SELECT limited_id FROM folder WHERE id=?) IS (SELECT limited_id FROM folder WHERE id=?)").bind(a,b).first();
}

async function shareState(d:Drive,id:string){
  const row=await d.db.prepare(`WITH RECURSIVE path(id) AS (
   SELECT ?1 UNION SELECT folder_id FROM file WHERE id=?1 AND folder_id IS NOT NULL
   UNION SELECT f.parent_id FROM folder f JOIN path x ON f.id=x.id WHERE f.parent_id IS NOT NULL
  ) SELECT EXISTS(SELECT 1 FROM files_limited WHERE id=?1) limited,
    EXISTS(SELECT 1 FROM files_share_lock WHERE target_id=?1) direct,
    EXISTS(SELECT 1 FROM files_share_lock WHERE target_id<>?1 AND target_id IN (SELECT id FROM path)) inherited`)
    .bind(id).first<{limited:number;direct:number;inherited:number}>();
  if(!row)throw new DriveError("unavailable","Sharing settings unavailable");
  return {limited:!!row.limited,locked:!!(row.limited||row.direct||row.inherited),inherited:!!row.inherited};
}

export async function requireShare(d:Drive,p:Principal,id:string,level:number,audience?:DriveGrantee["kind"]){
  const rule=await shareState(d,id);
  if(rule.locked&&(p.kind!=="person"||level<LIBRARIAN))throw new DriveError("forbidden","Only managers can change sharing here");
  if(rule.limited&&audience&&audience!=="team"&&audience!=="person")throw new DriveError("forbidden","Choose a workspace member or team for this limited folder");
}

export async function sharingControls(d:Drive,p:Principal,id:string,editorsCanShare?:boolean){
  if(p.kind!=="person"||p.guest)throw new DriveError("forbidden","Only people can manage sharing");
  const {level}=id.startsWith("fld_")?await folderFor(d,p,id,VIEWER):await fileFor(d,p,id,VIEWER);
  const manager=level>=LIBRARIAN&&canWrite(p);
  let rule=await shareState(d,id);
  if(editorsCanShare!==undefined){
    if(!manager||rule.limited||rule.inherited)throw new DriveError("forbidden","Sharing is controlled by a manager or a parent folder");
    await d.db.batch([
      editorsCanShare?d.db.prepare("DELETE FROM files_share_lock WHERE target_id=? AND org_id=?").bind(id,p.orgId):
        d.db.prepare("INSERT OR IGNORE INTO files_share_lock(target_id,org_id,created_by,created_at) VALUES (?,?,?,?)").bind(id,p.orgId,p.userId,d.now()),
      auditStmt(d,p.orgId,actorOf(p),"share.control",id,{editorsCanShare:editorsCanShare?1:0}),
    ]);
    rule=await shareState(d,id);
  }
  const audience = (await permissions(d,p,id,p.orgId,true)).denied;
  return {...rule,manager,canShare:manager||(!rule.locked&&level>=EDITOR&&canWrite(p)),...(audience.length?{audience}:{})};
}

/** Resolve an agent's Files permissions without issuing a token, changing the
 * audience, or implying that Chat can grant the agent an execution scope.
 * A pinned link may point to an older revision. The caller cannot use this
 * to discover the names or rights of agents on an inaccessible file. */
export async function agentAccess(d:Drive,p:Principal,id:string,agentId:string,version?:string){
  if(p.kind!=="person"||p.guest)throw new DriveError("forbidden","Only workspace members can attach files");
  const {file,level}=await fileFor(d,p,id,VIEWER);
  copyable(p,file,file.scan);
  const rule=await shareState(d,id);
  if(rule.limited||file.space_kind==="app")throw new DriveError("forbidden","This file cannot be attached here");
  if(version&&version!==file.version_id&&!await d.db.prepare(
    "SELECT 1 FROM file_version WHERE id=? AND file_id=? AND scan='clean'").bind(version,id).first())
    throw new DriveError("not_found","This revision is unavailable");
  const subject:Principal={kind:"agent",orgId:p.orgId,agentId,scopes:[DRIVE_READ_SCOPE]};
  const role=roleFor(await levelOn(d,subject,fileNode(file)));
  const edit=canWrite(p)&&level>=EDITOR;
  const audience = (await permissions(d,p,id,p.orgId,true)).denied;
  const connect=edit&&!audience.includes("apps"), grant=connect&&!audience.includes("share")&&(!rule.locked||level>=MANAGER);
  return {role, versionId:file.version_id, canShare:grant, canPin:connect, canCopy:grant&&!audience.includes("copy")};
}

/** Resolve the same grants used by fileFor, without the fast path that stops
 * at the first editor. The session verifies membership. Accounts checks
 * agents independently, and only editors may review another recipient. */
export async function accessReport(d:Drive,p:Principal,id:string,member?:{userId:string;role:DriveCaller["role"]},explain=false,agentId?:string):Promise<FileAccess>{
  if (p.kind!=="person" || p.guest || (member && agentId)) throw new DriveError("forbidden","Only members can review access");
  const need=agentId || (member && member.userId!==p.userId) ? EDITOR:VIEWER;
  const node=id.startsWith("fld_")?folderNode((await folderFor(d,p,id,need)).folder):fileNode((await fileFor(d,p,id,need)).file);
  if (node.org_id!==p.orgId) throw new DriveError("not_found","Unavailable");
  const subject = agentId
    ? await currentActor(d,{kind:"agent",agentId,orgId:p.orgId,scopes:[DRIVE_READ_SCOPE]})
    : member ? {...p,...member} : p;
  if(!subject) throw new DriveError("not_found","Recipient unavailable");
  const sources:FileAccessSource[]=[];
  const inherited=new Map<number,string>();
  const level=await levelOn(d,subject,node,sources,inherited);
  const locations:FileAccess["locations"]={};
  if(explain&&inherited.size){
    // A direct editor of a file need not be able to open its parent. Resolve
    // the locations against the reviewer, independently of the grantee.
    const parents=await visiblePage(d,p,[...new Set(inherited.values())]);
    for(const [index,parent] of inherited){
      const f=parents.get(parent)?.folder;
      if(f)locations[index]={id:f.id,name:f.name};
    }
  }
  const without:FileAccess["without"]={};
  for (const grant of sources) if (grant.grant) {
    without[grant.grant]=roleFor(Math.min(level,Math.max(NONE,...sources.filter(s=>s.grant!==grant.grant).map(s=>ROLE_LEVEL[s.role]))));
  }
  const ceiling = level<EDITOR && sources.some(s=>s.via==="team") ? roleFor(level) : "none";
  return {...(ceiling!=="none"?{ceiling}:{}),...libraryHint(node.space_kind,level),role:roleFor(level),manager:level>=LIBRARIAN,sources,without,...(Object.keys(locations).length?{locations}:{})};
}

/** Update a named grant in place. Public, upload and cross-workspace links
 * use their own consent and expiry paths, and cannot be promoted here. */
export async function updateGrant(d:Drive,p:Principal,id:string,role:DriveRole,expiresAt:string|null,expected?:{role:DriveRole;expiresAt:string|null}) {
  const grant=await d.db.prepare("SELECT target_id,grantee_kind,grantee_id,role,expires_at FROM share WHERE id=? AND org_id=? AND grantee_kind<>'link' AND (expires_at IS NULL OR expires_at>?)")
    .bind(id,p.orgId,d.now()).first<{target_id:string;grantee_kind:string;grantee_id:string;role:DriveRole;expires_at:number|null}>();
  if (!grant || p.kind!=="person") throw new DriveError("not_found","Share unavailable");
  if(expected && (expected.role!==grant.role || (expected.expiresAt===null?null:Date.parse(expected.expiresAt))!==grant.expires_at))
    throw new DriveError("conflict","Access changed. Review the latest role and expiration.");
  if (grant.grantee_kind==="workspace" && grant.grantee_id!==p.orgId) throw new DriveError("forbidden","Share belongs to another workspace");
  if (grant.grantee_kind==="agent" && !await currentActor(d,{kind:"agent",orgId:p.orgId,agentId:grant.grantee_id,scopes:[DRIVE_READ_SCOPE]}))
    throw new DriveError("not_found","Agent no longer available");
  const target=grant.target_id;
  const access=target.startsWith("fld_")?await folderFor(d,p,target,EDITOR):await fileFor(d,p,target,EDITOR);
  await requireShare(d,p,target,access.level);
  await enforce(d,p,p.orgId,target,grant.grantee_kind==="agent"?["share","apps"]:["share"],grant.grantee_kind==="agent");
  const node="folder" in access?access.folder:access.file;
  if (node.trashed_at!==null || node.org_id!==p.orgId) throw new DriveError("conflict","Restore this item first");
  const exp=expiresAt===null?null:Date.parse(expiresAt);
  if (exp!==null && (!Number.isFinite(exp)||exp<=d.now())) throw new DriveError("invalid","Choose a future date");
  const [updated]=await d.db.batch([
    d.db.prepare("UPDATE share SET role=?, expires_at=? WHERE id=? AND org_id=? AND role=? AND expires_at IS ? AND (expires_at IS NULL OR expires_at>?)")
      .bind(role,exp,id,p.orgId,grant.role,grant.expires_at,d.now()),
    auditStmt(d,p.orgId,actorOf(p),"share.updated",target,{share:id,role,expiresAt:exp},{when:"changes()=1",args:[]}),
  ]);
  if (!updated?.meta.changes) throw new DriveError("conflict","Share changed");
  return null;
}

export async function share(d: Drive, p: Principal, id: string, input: { grantee: DriveGrantee; role: DriveRole; expiresAt?: string | undefined;message?:string }): Promise<{ shareId: string; linkUrl?: string }> {
  if (p.kind === "app") throw new DriveError("forbidden", "Apps do not share files");
  const isFolder = id.startsWith("fld_");
  const target = isFolder ? await folderFor(d, p, id, EDITOR) : await fileFor(d, p, id, EDITOR);
  const node = "folder" in target ? folderNode(target.folder) : fileNode(target.file);
  const g = input.grantee;
  await requireShare(d,p,node.id,target.level,g.kind);
  await enforce(d,p,node.org_id,node.id,["share"]);
  if(g.kind==="link"||(g.kind==="workspace"&&g.orgId!==node.org_id))await enforce(d,p,node.org_id,node.id,["external","download"],true);
  if(g.kind==="agent") {
    await enforce(d,p,node.org_id,node.id,["apps"],true);
    if(!await currentActor(d,{kind:"agent",orgId:node.org_id,agentId:g.agentId,scopes:[DRIVE_READ_SCOPE]}))
      throw new DriveError("not_found","Select an active agent in this workspace");
  }
  const exp = input.expiresAt ? Date.parse(input.expiresAt) : null;
  if (exp !== null && (!Number.isFinite(exp) || exp <= d.now())) throw new DriveError("invalid", "expiresAt must be in the future");
  // Out of the workspace (a link, another workspace) needs a manager; never an agent across workspaces.
  if (g.kind === "workspace" && g.orgId !== node.org_id) {
    if (p.kind !== "person" || target.level < MANAGER) throw new DriveError("forbidden", "Only an owner or admin shares with another workspace");
    if (input.role !== "viewer") throw new DriveError("invalid", "Another workspace may only view");
  }
  if(g.kind==="team" && (p.kind!=="person" || p.orgId!==node.org_id || p.personal ||
    !await d.db.prepare("SELECT 1 FROM team WHERE org_id=? AND team_id=? AND deleted_at IS NULL").bind(node.org_id,g.teamId).first()))
    throw new DriveError("forbidden","Choose an active team in this workspace");
  if(g.kind==="link")await requireLinks(d,node.org_id);
  const viewFolder = g.kind === "link" && isFolder && input.role === "viewer";
  if (viewFolder && (p.kind !== "person" || node.space_kind === "app" || !("folder" in target) || target.folder.trashed_at !== null))
    throw new DriveError("forbidden", "Only people can make view links to active personal, workspace or team folders");
  const editLink = g.kind === "link" && input.role === "editor";
  if (editLink) {
    // An edit link (decision 24): a person who manages the file, in a workspace that turned them on, for 7 days at most.
    if (p.kind !== "person" || node.kind !== "file" || target.level < MANAGER) throw new DriveError("forbidden", "Only a manager of the file makes an edit link");
    if (!(await editLinksOn(d, node.org_id))) throw new DriveError("forbidden", "Edit links are off in this workspace");
    if (exp === null || exp > d.now() + DRIVE_MAX_EDIT_LINK_DAYS * 86_400_000) throw new DriveError("invalid", "An edit link needs an end within 7 days");
  } else if (g.kind === "link") {
    if (input.role !== "viewer") throw new DriveError("invalid", "A link may only view");
    if (exp === null || exp > d.now() + DRIVE_MAX_LINK_DAYS * 86_400_000) throw new DriveError("invalid", "A link needs an end within 90 days");
  }
  if (g.kind === "link" && !mayLink(p.kind, target.level, node.space_kind)) throw new DriveError("forbidden", "Only the space's owner makes links to it");
  const actor = actorOf(p);
  const shareId = newId("shr");
  const linkToken = g.kind === "link" ? `${editLink ? "dle" : viewFolder ? "dfv" : "dlk"}_${randomText(40)}` : null;
  const gid = g.kind==="team" ? g.teamId : g.kind === "person" ? g.userId : g.kind === "agent" ? g.agentId : g.kind === "workspace" ? g.orgId : "";
  // An edit link is written only while the workspace's edit links are on, checked in the insert itself: the check
  // above answers early, and this is what holds if they are turned off in between (their turning off ends every
  // edit link in one transaction, so no link made before it survives and none can be made after it).
  const made: Guard = { when: "EXISTS (SELECT 1 FROM share WHERE id = ?)", args: [shareId] };
  const stmts = [
    d.db
      .prepare(
        `INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at, maker_role, max_files)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE (? = 0 OR EXISTS (SELECT 1 FROM org_usage WHERE org_id = ? AND edit_links = 1))
           AND (? = 0 OR EXISTS (SELECT 1 FROM folder WHERE id = ? AND org_id = ? AND trashed_at IS NULL))
           AND EXISTS (SELECT 1 FROM ${isFolder ? 'folder' : 'file'} WHERE id=? AND org_id=? AND space_kind=? AND space_ref=?)`,
      )
      .bind(shareId, node.org_id, node.kind, node.id, g.kind, gid, input.role, linkToken ? await sha256Hex(linkToken) : null, exp, actor.type, actor.id, d.now(), (editLink || viewFolder) && p.kind === "person" ? p.role : null, editLink ? DRIVE_EDIT_LINK_UPLOADS : null, editLink ? 1 : 0, node.org_id, viewFolder ? 1 : 0, node.id, node.org_id, node.id, node.org_id, node.space_kind, node.space_ref),
    auditStmt(d, node.org_id, actor, `${node.kind}.shared`, node.id, { share: shareId, grantee: g.kind }, made),
  ];
  if(input.message!==undefined&&g.kind==="person"&&p.kind==="person"&&g.userId!==p.userId) {
    const id="ntc_"+crypto.randomUUID().replaceAll("-","");
    stmts.push(d.db.prepare("INSERT INTO files_notice(id,org_id,user_id,target_id,share_id,sender_id,note,created_at) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM share WHERE id=?)").bind(id,node.org_id,g.userId,node.id,shareId,p.userId,input.message.trim().slice(0,500),d.now(),shareId));
  }
  if (node.kind === "file") stmts.push(eventStmt(d, node.org_id, DRIVE_EVENT_TYPES.fileShared, driveUrn("file", node.id), { org: node.org_id, fileId: node.id, space: node.space_kind, by: evActor(actor), shareId, grantee: g.kind, role: input.role }, made));
  const [written] = await d.db.batch(stmts);
  if (editLink && !(await d.db.prepare("SELECT 1 AS x FROM share WHERE id = ?").bind(shareId).first())) throw new DriveError("forbidden", "Edit links are off in this workspace");
  if (viewFolder && !(await d.db.prepare("SELECT 1 FROM share WHERE id = ?").bind(shareId).first())) throw new DriveError("not_found", "Folder unavailable");
  if (!written?.meta.changes) throw new DriveError("conflict", "The location changed. Review sharing again.");
  // Only the Web holder page can browse a folder. Return a Web-relative
  // URL for the session Worker to resolve against its own trusted origin.
  return linkToken ? { shareId, linkUrl: viewFolder ? "/r/" + linkToken : `${d.publicUrl}/l/${linkToken}` } : { shareId };
}

export async function unshare(d: Drive, p: Principal, shareId: string): Promise<void> {
  const s = /^shr_[A-Za-z0-9]{16,40}$/.test(shareId) ? await d.db.prepare("SELECT * FROM share WHERE id = ?").bind(shareId).first<{ id: string; org_id: string; target_kind: "file" | "folder"; target_id: string; role: DriveShareRole }>() : null;
  if (!s) throw new DriveError("not_found", "No such share");
  const target = s.target_kind === "file" ? await fileFor(d, p, s.target_id, EDITOR) : await folderFor(d, p, s.target_id, EDITOR);
  await requireShare(d,p,s.target_id,target.level);
  const node = "folder" in target ? folderNode(target.folder) : fileNode(target.file);
  const actor = actorOf(p);
  const stmts = [d.db.prepare("DELETE FROM share WHERE id = ?").bind(s.id), auditStmt(d, s.org_id, actor, `${s.target_kind}.unshared`, s.target_id, { share: s.id })];
  if (node.kind === "file") stmts.push(eventStmt(d, s.org_id, DRIVE_EVENT_TYPES.fileUnshared, driveUrn("file", node.id), { org: s.org_id, fileId: node.id, space: node.space_kind, by: evActor(actor), shareId: s.id }));
  await d.db.batch(stmts);
  // A file request's uploads still open end with it, and give back the space they reserved now, not in a day.
  if (s.role === "upload" || s.role === "editor") await abortRequestUploads(d, [s.id]);
}

/**
 * End the uploads still open through these file requests, giving back the space they reserved. One being
 * completed is ended too once its completion is stranded (no answer for five minutes), claimed the way the
 * sweep claims it; one still being completed was accepted while its request stood, and lands.
 */
/**
 * A backstop: every trash ends its files' edit links inside its own transaction (`endEditLinksStmts`), and this
 * catches any left over, after every trash and in the sweep, ending them and aborting their uploads still open.
 */
async function endTrashedEditLinks(d: Drive, orgId: string | null, actor: Actor): Promise<void> {
  // Every one, a page at a time, before the trash returns: a link left standing would come back to life on a restore,
  // handing someone outside the workspace write access again. Each page deletes what it read, so the next read moves on.
  for (;;) {
    const { results } = await d.db
      .prepare(
        `SELECT s.id, s.org_id, s.target_id FROM share s JOIN file f ON f.id = s.target_id
         WHERE (? IS NULL OR s.org_id = ?) AND s.target_kind = 'file' AND s.grantee_kind = 'link' AND s.role = 'editor' AND f.trashed_at IS NOT NULL LIMIT ?`,
      )
      .bind(orgId, orgId, END_LINKS_PAGE)
      .all<{ id: string; org_id: string; target_id: string }>();
    if (!results.length) return;
    await d.db.batch(
      results.flatMap((s) => [
        d.db.prepare("DELETE FROM share WHERE id = ?").bind(s.id),
        auditStmt(d, s.org_id, actor, "file.unshared", s.target_id, { share: s.id, reason: "trashed" }, { when: "changes() > 0", args: [] }),
      ]),
    );
    await abortRequestUploads(d, results.map((s) => s.id));
    if (results.length < END_LINKS_PAGE) return;
  }
}
const END_LINKS_PAGE = 100;

/**
 * The statements that end the edit links of the files a trash just trashed, for the trash's own batch: the
 * revocation's audit rows, then the deletes, committed with the trash or not at all, so no restore can land in
 * between and keep a link alive. `files` selects candidate file ids; only those now in the trash count.
 */
function endEditLinksStmts(d: Drive, orgId: string, actor: Actor, files: { sql: string; args: unknown[] }): D1PreparedStatement[] {
  const links = `FROM share WHERE org_id = ? AND target_kind = 'file' AND grantee_kind = 'link' AND role = 'editor'
    AND target_id IN (SELECT id FROM file WHERE trashed_at IS NOT NULL AND id IN (${files.sql}))`;
  return [
    d.db
      .prepare(
        `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
         SELECT 'aud_' || lower(hex(randomblob(12))), ?, org_id, ?, ?, 'file.unshared', target_id, json_object('share', id, 'reason', 'trashed'), ? ${links}`,
      )
      .bind(d.now(), actor.type, actor.id, outboundTraceparent() ?? null, orgId, ...files.args),
    d.db.prepare(`DELETE ${links}`).bind(orgId, ...files.args),
  ];
}

/** After a trash: end the uploads still open through edit links it ended, and catch any link a trash left (the sweep does too). */
async function afterTrash(d: Drive, orgId: string, actor: Actor): Promise<void> {
  const { results } = await d.db
    .prepare("SELECT * FROM upload WHERE org_id = ? AND by_type = 'link' AND status IN ('open', 'completing') AND NOT EXISTS (SELECT 1 FROM share WHERE id = upload.by_id)")
    .bind(orgId)
    .all<UploadRow>();
  for (const u of results) {
    if (u.status === "open") await abort(d, u);
    else if (await claimStranded(d, u)) await abort(d, u, "completing");
  }
  await endTrashedEditLinks(d, orgId, actor);
}

async function abortRequestUploads(d: Drive, shareIds: string[]): Promise<void> {
  for (const id of shareIds) {
    const { results } = await d.db.prepare("SELECT * FROM upload WHERE by_type = 'link' AND by_id = ? AND status IN ('open', 'completing')").bind(id).all<UploadRow>();
    for (const u of results) {
      if (u.status === "open") await abort(d, u);
      else if (await claimStranded(d, u)) await abort(d, u, "completing");
    }
  }
}

/** Claim a completion nobody has answered for five minutes, so only one caller recovers it. */
async function claimStranded(d: Drive, u: UploadRow): Promise<boolean> {
  const now = d.now();
  const won = await d.db.prepare("UPDATE upload SET completing_at = ?,scan_wait=CASE WHEN scan_wait=1 THEN 2 ELSE scan_wait END WHERE id = ? AND status = 'completing' AND completing_at <= ?").bind(now, u.id, now - STRANDED_MS).run();
  return won.meta.changes > 0;
}
const STRANDED_MS = 5 * 60_000;

/**
 * Who may put a link on a node: an editor in the workspace's space, the manager of any other space (a team's
 * included, so a team's members share inside the workspace and its owners and admins outside it). One rule
 * for view links and file requests, asked again of a request's maker on every call it answers.
 */
function mayLink(kind: Principal["kind"], level: number, space: FileRow["space_kind"]): boolean {
  return level >= EDITOR && (kind !== "person" || level >= MANAGER || space === "workspace");
}

// People may review the requests they can still administer. Shared
// workspace editors can see only their own requests. A folder viewer,
// guest, app or agent cannot inspect anonymous activity.
export async function uploadLinkScope(d: Drive, p: Principal, id: string) {
  if (p.kind !== "person" || p.guest || !canRead(p)) throw new DriveError("not_found", "Unavailable");
  const { folder, level } = await folderFor(d, p, id, EDITOR);
  if (folder.trashed_at !== null || folder.space_kind === "app" || !mayLink(p.kind, level, folder.space_kind))
    throw new DriveError("not_found", "Unavailable");
  await requireShare(d, p, id, level, "link");
  const [settings, flags] = await Promise.all([
    sharingPolicy(d, p.orgId),
    restricted(d, null, p.orgId, [id], ["external"]),
  ]);
  return { all: level >= MANAGER, paused: !settings.links || !!flags.size };
}

// ---- file requests ----------------------------------------------------------------

/**
 * SQL true when the file request `s` is one its maker could not make with a role that is (or is not) an owner's
 * or admin's: `mayLink` over `levelOn`, written for a whole set. A person may link where they manage (their own
 * private space, a departed member's as an owner or admin, a standing team's or an app's as an owner or admin)
 * and anywhere in the workspace's space; a share never raises anyone to manager, and an archive never links.
 * `tests/requests.test.ts` holds it to `mayLink(levelOn(...))` over every kind of space and role.
 */
function requestsLostSql(manager: boolean): string {
  const m = manager ? "1" : "0";
  return `NOT EXISTS (SELECT 1 FROM folder lf WHERE lf.id = s.target_id AND (
    lf.space_kind = 'workspace'
    OR (lf.space_kind = 'private' AND (lf.space_ref = s.created_by OR (${m} AND EXISTS (SELECT 1 FROM departed ld WHERE ld.org_id = lf.org_id AND ld.user_id = lf.space_ref))))
    OR (lf.space_kind = 'team' AND ${m} AND EXISTS (SELECT 1 FROM team lt WHERE lt.org_id = lf.org_id AND lt.team_id = lf.space_ref AND lt.deleted_at IS NULL))
    OR (lf.space_kind = 'app' AND ${m})))`;
}

/**
 * A file request (ADR 0053 decision 18): a link on a folder that lets whoever holds it upload into it and
 * learn nothing else. Only a person makes one, and only where they may make a link; an agent never does, as it
 * never deletes, because it opens the workspace to people outside it. It ends within 30 days, its token is
 * shown once and only its digest is kept, and its caps are reserved with compare-and-set like the quota.
 */
export async function requestFiles(
  d: Drive,
  p: Principal,
  folderId: string,
  input: { expiresAt?: string | undefined; note?: string | undefined; maxFiles?: number | undefined; maxBytes?: number | undefined },
): Promise<{ shareId: string; token: string; expiresAt: string }> {
  if (p.kind !== "person") throw new DriveError("forbidden", "Only a person makes a file request");
  const { folder, level } = await folderFor(d, p, folderId, EDITOR);
  await requireShare(d,p,folderId,level,"link");
  await enforce(d,p,folder.org_id,folderId,["share","external"]);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
  if (folder.space_kind === "app") throw new DriveError("forbidden", "A product's files take no file requests");
  await requireLinks(d,folder.org_id);
  if (!mayLink(p.kind, level, folder.space_kind)) throw new DriveError("forbidden", "Only the space's owner makes links to it");
  const exp = input.expiresAt === undefined ? d.now() + DRIVE_REQUEST.defaultDays * 86_400_000 : Date.parse(input.expiresAt);
  if (!Number.isFinite(exp) || exp <= d.now() || exp > d.now() + DRIVE_REQUEST.maxDays * 86_400_000) throw new DriveError("invalid", "A file request needs an end within 30 days");
  const note = input.note?.trim() ? input.note.trim() : null;
  if (note !== null && (note.length > DRIVE_REQUEST.noteChars || /[\u0000-\u001f\u007f]/.test(note))) throw new DriveError("invalid", "A note is one line of at most 200 characters");
  const maxFiles = input.maxFiles ?? DRIVE_REQUEST.files.default;
  const maxBytes = input.maxBytes ?? DRIVE_REQUEST.bytes.default;
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > DRIVE_REQUEST.files.max) throw new DriveError("invalid", `maxFiles is 1 to ${DRIVE_REQUEST.files.max}`);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DRIVE_REQUEST.bytes.max) throw new DriveError("invalid", "maxBytes is at most 10 GiB");
  const actor = actorOf(p);
  const shareId = newId("shr");
  const token = `dfr_${randomText(40)}`;
  const [written] = await d.db.batch([
    d.db
      .prepare(
        "INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at, note, maker_role, max_files, max_bytes) SELECT ?, ?, 'folder', ?, 'link', '', 'upload', ?, ?, ?, ?, ?, ?, ?, ?, ? FROM folder WHERE id=? AND org_id=? AND space_kind=? AND space_ref=? AND trashed_at IS NULL",
      )
      .bind(shareId, folder.org_id, folder.id, await sha256Hex(token), exp, actor.type, actor.id, d.now(), note, p.role, maxFiles, maxBytes, folder.id, folder.org_id, folder.space_kind, folder.space_ref),
    auditStmt(d, folder.org_id, actor, "folder.shared", folder.id, { share: shareId, grantee: "link", role: "upload" }, { when: "changes()=1", args: [] }),
  ]);
  if (!written?.meta.changes) throw new DriveError("conflict", "The folder changed. Review the request again.");
  return { shareId, token, expiresAt: iso(exp) };
}

interface RequestRow {
  id: string;
  org_id: string;
  target_kind: string;
  target_id: string;
  role: string;
  expires_at: number;
  created_by: string;
  maker_role: "owner" | "admin" | "member";
  note: string | null;
}

/**
 * The live request a token names, and its folder, asked afresh on every call: a token that is malformed,
 * unknown, revoked or expired, a folder trashed or deleted, a workspace being deleted, and a maker who has
 * left or may no longer make a link there all answer the same "not found".
 */
async function liveRequest(d: Drive, token: string): Promise<{ request: RequestRow; folder: FolderRow }> {
  const gone = () => new DriveError("not_found", "No such request");
  if (!/^dfr_[A-Za-z0-9]{32,64}$/.test(token)) throw gone();
  const request = await d.db.prepare("SELECT * FROM share WHERE link_hash = ? AND role = 'upload'").bind(await sha256Hex(token)).first<RequestRow>();
  const folder = request ? await requestStands(d, request) : null;
  if (!request || !folder) throw gone();
  return { request, folder };
}

/** A distinct prefix and maker role keep all previously issued file and
 * upload-only capabilities separate from this read-only authority. */
export async function liveFolderLink(d: Drive, token: string) {
  const row = /^dfv_[A-Za-z0-9]{32,64}$/.test(token) ? await d.db.prepare(
    `SELECT * FROM share WHERE link_hash=? AND grantee_kind='link' AND role='viewer'
     AND target_kind='folder' AND created_by_type='user' AND maker_role IS NOT NULL`
  ).bind(await sha256Hex(token)).first<RequestRow>() : null;
  const folder = row ? await requestStands(d, row) : null;
  if (!row || !folder) throw new DriveError("not_found", "This link is unavailable");
  return { share: row.id, root: folder.id, org: folder.org_id, kind: folder.space_kind, ref: folder.space_ref, expiresAt: row.expires_at };
}

/** The request's folder while the request still stands; null once anything that ends it has happened. */
async function requestStands(d: Drive, request: RequestRow): Promise<FolderRow | null> {
  if (request.target_kind !== "folder" || request.expires_at <= d.now()) return null;
  const folder = await folderRow(d, request.target_id);
  if (!folder || folder.trashed_at !== null || folder.org_id !== request.org_id || folder.space_kind === "app") return null;
  if ((await restricted(d,null,folder.org_id,[folder.id],request.role==="upload"?["external"]:["external","download"])).size)return null;
  const org = await d.db.prepare("SELECT deleting FROM org_usage WHERE org_id = ?").bind(folder.org_id).first<{ deleting: number }>();
  if (!org || org.deleting) return null;
  // The maker, held to the rule that let them make it. Leaving ends their requests outright, and a change of
  // role ends those it lowers below that rule (applyAccountsEvent), so a request that stands has a maker in the
  // workspace.
  const maker: Principal = { kind: "person", orgId: folder.org_id, userId: request.created_by, role: request.maker_role, personal: false, scopes: [DRIVE_WRITE_SCOPE] };
  if (!mayLink(maker.kind, await levelOn(d, maker, folderNode(folder)), folder.space_kind)) return null;
  return folder;
}

/** Whether the request an upload came through still stands. Every other upload answers true. */
async function uploadStands(d: Drive, u: UploadRow): Promise<boolean> {
  if (u.by_type !== "link") return true;
  const share = await d.db.prepare("SELECT * FROM share WHERE id = ? AND grantee_kind = 'link' AND role IN ('upload', 'editor')").bind(u.by_id).first<RequestRow & { role: string }>();
  if (!share) return false;
  // An edit link's upload replaces its own file, and only while the link stands (decision 24).
  if (share.role === "editor") return u.replace_file_id === share.target_id && (await editLinkStands(d, share)) !== null;
  return (await requestStands(d, share)) !== null;
}

/** What a request's holder may know before uploading: the folder's name and the request's note, nothing else. */
export async function fileRequest(d: Drive, token: string): Promise<{ folderName: string; note: string | null; expiresAt: string; maxFileBytes?:number }> {
  const { request, folder } = await liveRequest(d, token);
  return { folderName: folder.name, note: request.note, expiresAt: iso(request.expires_at),...(d.scanner?.maxFileBytes?{maxFileBytes:uploadLimit(d)}:{}) };
}

/**
 * Begin an upload through a request: always a new file in the request's folder, attributed to the request.
 * File count, bytes and storage capacity are held together by openUpload.
 */
export async function startRequestUpload(d: Drive, token: string, input: { name: string; bytes: number; mediaType?: string | undefined }): Promise<DriveUploadTicket> {
  const { request, folder } = await liveRequest(d, token);
  const name = DriveName.safeParse(input.name);
  if (!name.success) throw new DriveError("invalid", "A file needs a name without slashes");
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) throw new DriveError("invalid", "bytes must be a whole number");
  checkSize(d,input.bytes);
  return openUpload(
    d,
    folder.org_id,
    { kind: folder.space_kind, ref: folder.space_ref, folderId: folder.id },
    newId("fil"),
    { name: name.data, bytes: input.bytes, mediaType: input.mediaType },
    { type: "link", id: request.id },
    `${d.publicUrl}/r/${token}/uploads`,
  );
}

/** An upload begun through this request, or this edit link (decision 24), while it is live. */
async function requestUploadFor(d: Drive, token: string, id: string, uploadToken: string): Promise<UploadRow> {
  const request = token.startsWith("dle_") ? (await liveEditLink(d, token)).share : (await liveRequest(d, token)).request;
  const u = await anyUpload(d, id, uploadToken);
  if (u.by_type !== "link" || u.by_id !== request.id) throw new DriveError("not_found", "No such upload");
  return u;
}

export async function requestPutPart(d: Drive, token: string, id: string, uploadToken: string, n: number, bytes: Uint8Array): Promise<{ n: number; bytes: number }> {
  return storePart(d, await requestUploadFor(d, token, id, uploadToken), n, bytes);
}

/** Which parts arrived: never the file or version an upload made. */
export async function requestUploadStatus(d: Drive, token: string, id: string, uploadToken: string): Promise<{ status: string; parts: number; received: number[]; expiresAt: string }> {
  return statusOf(d, await requestUploadFor(d, token, id, uploadToken));
}

/**
 * Finish an upload through a request. The answer is what the holder sent and whether the scan refused it;
 * never the file it made, its id, its folder or anything beside it. A repeat answers the same.
 */
export async function completeRequestUpload(d: Drive, token: string, id: string, uploadToken: string): Promise<{ name: string; bytes: number; blocked: boolean; pending?:boolean }> {
  const u = await requestUploadFor(d, token, id, uploadToken);
  const waiting={name:u.name,bytes:u.bytes,blocked:false,pending:true};
  if(u.status==="completing" && u.scan_wait)return waiting;
  if(u.status!=="completed") {
    try{await finishOpen(d,u);}
    catch(error){if(error instanceof PendingScan)return waiting;throw error;}
  }
  const v = await d.db.prepare("SELECT scan FROM file_version WHERE id = ?").bind(u.version_id).first<{ scan: string }>();
  return { name: u.name, bytes: u.bytes, blocked: v?.scan === "blocked" };
}

export async function abortRequestUpload(d: Drive, token: string, id: string, uploadToken: string): Promise<void> {
  await abort(d, await requestUploadFor(d, token, id, uploadToken));
}

/** A link's file, if the link is live. An edit link reads its file too (decision 24). */
export async function readLink(d: Drive, token: string, range?: { offset: number; length: number }) {
  if (token.startsWith("dle_")) {
    const { file } = await liveEditLink(d, token);
    if (file.scan !== "clean") throw new DriveError("not_found", "This link has expired");
    return contentOf(d, file, { range });
  }
  const s = /^dlk_[A-Za-z0-9]{32,64}$/.test(token) ? await d.db.prepare("SELECT target_kind, target_id, expires_at FROM share WHERE link_hash = ? AND role = 'viewer'").bind(await sha256Hex(token)).first<{ target_kind: string; target_id: string; expires_at: number }>() : null;
  if (!s || s.target_kind !== "file" || s.expires_at <= d.now()) throw new DriveError("not_found", "This link has expired");
  const file = await fileRow(d, s.target_id);
  if (!file || file.trashed_at !== null || file.scan !== "clean") throw new DriveError("not_found", "This link has expired");
  // A link reaches no further than a share: nothing in an archive.
  if (await d.db.prepare(`SELECT 1 AS x FROM file WHERE id = ? AND ${archivedSql("file")}`).bind(file.id).first()) throw new DriveError("not_found", "This link has expired");
  await enforce(d,null,file.org_id,file.id,["download","external"]);
  return contentOf(d, file, { range });
}

// ---- usage -----------------------------------------------------------------

export async function usage(d: Drive, p: Principal): Promise<DriveUsage> {
  await ensureOrg(d, p.orgId, p.kind !== "agent" && p.personal);
  const alerts=p.kind==="person"&&!p.guest&&p.role!=="member" ? `(${budgetAlerts})`:"0";
  const team = p.kind === "person" && !p.guest && !p.personal;
  const capacity = !team ? "0" : p.role === "member" ?
    `(SELECT count(*) FROM files_capacity_request WHERE org_id=?1 AND user_id=?3 AND seen=0
      AND state IN ('approved','declined','changed') AND expires>?4-2592000000)` :
    `(SELECT count(*) FROM files_capacity_request WHERE org_id=?1 AND user_id<>?3 AND state='pending' AND expires>?4)`;
  const u = (await d.db.prepare(`SELECT used_bytes, reserved_bytes, quota_bytes, writes_held, edit_links,
     (SELECT peak_bytes FROM storage_day WHERE org_id=?1 AND day=?2) peak_today,
     ${alerts} alerts, ${capacity} requests FROM org_usage WHERE org_id=?1`)
    .bind(p.orgId,utcDay(d.now()),...(team?[p.userId,d.now()]:[]))
    .first<{requests:number;alerts:number; peak_today:number|null;used_bytes: number; reserved_bytes: number; quota_bytes: number; writes_held: number; edit_links: number }>())!;
  // How many edit links turning them off would end: every one still in the table, as `setEditLinks` deletes them.
  const n = await d.db.prepare("SELECT count(*) AS n FROM share WHERE org_id = ? AND grantee_kind = 'link' AND role = 'editor' AND expires_at > ?").bind(p.orgId, d.now()).first<{ n: number }>();
  const scope=d.storageLocation;
  return { ...(scope?{storageLocation:{...scope,current:scope.validThrough>=new Date(d.now()).toISOString().slice(0,10)}}:{}),...(u.alerts?{budgetAlerts:u.alerts}:{}),...(u.requests?{storageRequests:u.requests}:{}),...(d.renderer?{renderer:true}:{}),...(d.ocr?{ocr:true}:{}),bytes: u.used_bytes,...(u.peak_today!==null||u.used_bytes?{peakToday:Math.max(u.peak_today??0,u.used_bytes)}:{}), reservedBytes: u.reserved_bytes, quota: u.quota_bytes, freeBytes: DRIVE_FREE_BYTES, maxFileBytes: uploadLimit(d), writesHeld: u.writes_held === 1, microsPerGiBMonth: DRIVE_MICROS_PER_GIB_MONTH, editLinks: u.edit_links === 1, editLinkCount: n?.n ?? 0 };
}

/** Count shared objects once, in the live category that will retain them longest.
 * Only managers may see this workspace-wide aggregate. No object id, file name,
 * private owner or individual file size leaves the store. */
export async function storageBreakdown(d: Drive, p: Principal) {
  if (p.kind !== "person" || (p.role !== "owner" && p.role !== "admin")) throw new DriveError("forbidden", "Only an owner or admin can review storage");
  const totals = await d.db.prepare(`
    WITH objects AS (
      SELECT v.object_key, MAX(v.bytes) AS bytes,
        MAX(CASE WHEN f.trashed_at IS NOT NULL THEN 0 WHEN f.version_id = v.id THEN 2 ELSE 1 END) AS category
      FROM file f JOIN file_version v ON v.file_id = f.id
      WHERE f.org_id = ?
      GROUP BY v.object_key
    )
    SELECT COALESCE(SUM(bytes) FILTER (WHERE category = 2), 0) AS current,
           COALESCE(SUM(bytes) FILTER (WHERE category = 1), 0) AS history,
           COALESCE(SUM(bytes) FILTER (WHERE category = 0), 0) AS trash
    FROM objects
  `).bind(p.orgId).first<{ current: number; history: number; trash: number }>();
  if (!totals) throw new DriveError("unavailable", "Could not read storage");
  return { ...totals, maxQuota: p.personal ? DRIVE_DEFAULT_QUOTA.personal : DRIVE_DEFAULT_QUOTA.team };
}

/** An owner lowers (or, within the default, raises) the quota. Never below what is stored. */
export async function setQuota(d: Drive, p: Principal, bytes: number, expected?:number): Promise<void> {
  if (p.kind !== "person" || (p.role !== "owner" && p.role !== "admin")) throw new DriveError("forbidden", "Only an owner or admin sets the quota");
  const ceiling = p.personal ? DRIVE_DEFAULT_QUOTA.personal : DRIVE_DEFAULT_QUOTA.team;
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > ceiling) throw new DriveError("invalid", "Out of range");
  await ensureOrg(d, p.orgId, p.personal);
  if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0)) throw new DriveError("invalid","Check the existing limit");
  const [r] = await d.db.batch([
    d.db.prepare(`UPDATE org_usage SET quota_bytes=?1 WHERE org_id=?2 AND used_bytes+reserved_bytes<=?1 AND deleting=0
       AND (?3 IS NULL OR quota_bytes=?3) AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?2 AND user_id=?4)`)
      .bind(bytes,p.orgId,expected??null,p.userId),
    auditStmt(d,p.orgId,actorOf(p),"quota.set",p.orgId,{bytes},{when:"changes()=1",args:[]}),
  ]);
  if (!r?.meta.changes) throw new DriveError("conflict", "The current limit or usage changed. Review storage again.");
}

// ---- activity (decision 23) ----------------------------------------------------

/** Actions about a single record: the audit log's own, newest first. Ids, actions and times only; detail stays here. */
const ACTIVITY_COLUMNS = `a.id, a.at, a.action, a.actor_type, a.actor_id, a.target,
  COALESCE((SELECT name FROM file WHERE id = a.target), (SELECT name FROM folder WHERE id = a.target)) AS target_name`;
type ActivityRow = { id: string; at: number; action: string; actor_type: DriveActivity["actor"]["type"]; actor_id: string; target: string; target_name: string | null };

/**
 * What happened, read from the append-only audit log (ADR 0053 decision 23). A file's own rows for whoever may
 * read the file; a folder's, and those of what sits directly in it, for whoever may read the folder; and, with
 * no target, the workspace's for an owner or admin, without another living member's private space (a private
 * record, or a deleted one the log says was private, stays its owner's) or an app's.
 */
export async function listActivity(d: Drive, p: Principal, at: { filter?:import("@admetos/contracts").AuditFilter; target?: { kind: "file" | "folder"; id: string } | undefined; cursor?: string | undefined; limit?: number | undefined }): Promise<DriveActivityPage> {
  const limit = Math.min(Math.max(at.limit ?? DRIVE_ACTIVITY_PAGE, 1), DRIVE_ACTIVITY_PAGE);
  let after = "";
  const afterArgs: unknown[] = [];
  if (at.cursor !== undefined) {
    const m = /^(\d{1,16})\.([a-z]{3}_[A-Za-z0-9]{8,40})$/.exec(at.cursor);
    if (!m) throw new DriveError("invalid", "Unknown cursor");
    after = "AND (a.at < ? OR (a.at = ? AND a.id < ?))";
    afterArgs.push(Number(m[1]), Number(m[1]), m[2]);
  }
  let where: string;
  // A record's rows are kept by the workspace that owns it, which for one shared from elsewhere is not the reader's.
  const args: unknown[] = [p.orgId];
  if (at.target?.kind === "file") {
    const { file } = await fileFor(d, p, at.target.id, VIEWER);
    where = "a.target = ?";
    args[0] = file.org_id;
    args.push(file.id);
  } else if (at.target?.kind === "folder") {
    const { folder } = await folderFor(d, p, at.target.id, VIEWER);
    args[0] = folder.org_id;
    const { results } = await d.db
      .prepare("SELECT id FROM file WHERE folder_id = ?1 UNION ALL SELECT id FROM folder WHERE parent_id = ?1 LIMIT 500")
      .bind(folder.id)
      .all<{ id: string }>();
    // One bound JSON array, never a placeholder per id: D1 binds at most 100 parameters.
    where = "a.target IN (SELECT value FROM json_each(?))";
    args.push(JSON.stringify([folder.id, ...results.map((r) => r.id)]));
  } else {
    if (p.kind !== "person" || (p.role !== "owner" && p.role !== "admin")) throw new DriveError("forbidden", "Only an owner or admin reads the workspace's activity");
    // The role says whose feed it is; the token still has to be allowed to read Drive at all, as every targeted read asks.
    if (!canRead(p)) throw new DriveError("forbidden", "This token may not read Drive");
    // Another living member's private space, or an app's, whether the record is there now or the log says it was.
    const hidden = (kind: string, ref: string) => `((${kind}) = 'app' OR ((${kind}) = 'private' AND (${ref}) <> ?2 AND NOT EXISTS (SELECT 1 FROM departed WHERE org_id = ?1 AND user_id = (${ref}))))`;
    // A record that is gone is shown only by the space its deletion recorded; a file or folder deleted before
    // deletions recorded one is hidden, failing closed. Targets that are not files or folders (the workspace, a
    // member, an app, a team) are shown.
    where = `(EXISTS (SELECT 1 FROM file f WHERE f.id = a.target AND NOT ${hidden("f.space_kind", "f.space_ref")})
      OR EXISTS (SELECT 1 FROM folder g WHERE g.id = a.target AND NOT ${hidden("g.space_kind", "g.space_ref")})
      OR (NOT EXISTS (SELECT 1 FROM file f WHERE f.id = a.target) AND NOT EXISTS (SELECT 1 FROM folder g WHERE g.id = a.target)
        AND (substr(a.target, 1, 4) NOT IN ('fil_', 'fld_')
          OR EXISTS (SELECT 1 FROM audit_log x WHERE x.org_id = ?1 AND x.target = a.target AND x.action IN ('file.deleted', 'folder.deleted')
            AND json_extract(x.detail, '$.space') IN ('workspace', 'team', 'private') AND NOT ${hidden("json_extract(x.detail, '$.space')", "json_extract(x.detail, '$.ref')")}))))`;
    args.push(p.userId);
    // Admin filters only narrow the normal visibility predicate. Values are
    // bound, including a literal action substring (no LIKE wildcards).
    const filter = at.filter;
    if (filter) {
      const narrow = (sql:string,...values:unknown[])=>{where+=" AND "+sql;args.push(...values)};
      if(filter.kind)narrow("a.actor_type=?",filter.kind);
      if(filter.actor)narrow("a.actor_id=?",filter.actor);
      if(filter.target)narrow("a.target=?",filter.target);
      if(filter.action)narrow("instr(lower(a.action), lower(?))>0",filter.action);
      if(filter.from)narrow("a.at>=?",Date.parse(filter.from));
      if(filter.before)narrow("a.at<?",Date.parse(filter.before));
      if(filter.product)narrow("((a.actor_type='app' AND a.actor_id=?) OR json_extract(a.detail,'$.app')=?)",filter.product,filter.product);
    }
  }
  const bound = [...args, ...afterArgs, limit + 1];
  const rows = await runActivity(d, at.target === undefined, where, after, bound);
  const more = rows.length > limit;
  const items = rows.slice(0, limit).map(
    (r): DriveActivity => ({ id: r.id, at: iso(r.at), action: r.action, actor: { type: r.actor_type, id: r.actor_id }, target: r.target, targetName: r.target_name }),
  );
  const last = rows[limit - 1];
  return { items, cursor: more && last ? `${last.at}.${last.id}` : null };
}

/** Number every placeholder, so the workspace's filter can name the org (?1) and the reader (?2) more than once. */
async function runActivity(d: Drive, workspace: boolean, where: string, after: string, bound: unknown[]): Promise<ActivityRow[]> {
  let n = workspace ? 2 : 1;
  const body = `${where} ${after}`.replace(/\?(\d)?/g, (m, k: string | undefined) => (k ? m : `?${++n}`));
  const sql = `SELECT ${ACTIVITY_COLUMNS} FROM audit_log a WHERE a.org_id = ?1 AND ${body} ORDER BY a.at DESC, a.id DESC LIMIT ?${n + 1}`;
  return (await d.db.prepare(sql).bind(...bound).all<ActivityRow>()).results;
}

// ---- edit links (decision 24) ------------------------------------------------------

async function editLinksOn(d: Drive, orgId: string): Promise<boolean> {
  const r = await d.db.prepare("SELECT edit_links FROM org_usage WHERE org_id = ?").bind(orgId).first<{ edit_links: number }>();
  return r?.edit_links === 1;
}

/** Turn edit links on or off. Off ends every edit link at once, and the uploads still open through them. */
export async function setEditLinks(d: Drive, p: Principal, on: boolean): Promise<void> {
  if (p.kind !== "person" || (p.role !== "owner" && p.role !== "admin")) throw new DriveError("forbidden", "Only an owner or admin turns edit links on");
  await ensureOrg(d, p.orgId, p.personal);
  const actor = actorOf(p);
  const flip = [d.db.prepare("UPDATE org_usage SET edit_links = ? WHERE org_id = ?").bind(on ? 1 : 0, p.orgId), auditStmt(d, p.orgId, actor, "edit_links.set", p.orgId, { on: on ? 1 : 0 })];
  if (on) {
    await d.db.batch(flip);
    return;
  }
  // Off flips the setting and ends every edit link in one transaction, read and all: a link made a moment
  // earlier is ended with the rest, and one made after finds the setting off (`share` checks it in its insert).
  const links = "FROM share WHERE org_id = ? AND grantee_kind = 'link' AND role = 'editor'";
  const out = await d.db.batch([
    ...flip,
    d.db
      .prepare(
        `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
         SELECT 'aud_' || lower(hex(randomblob(12))), ?, org_id, ?, ?, 'file.unshared', target_id, json_object('share', id, 'reason', 'edit_links_off'), ? ${links}`,
      )
      .bind(d.now(), actor.type, actor.id, outboundTraceparent() ?? null, p.orgId),
    d.db.prepare(`SELECT id ${links}`).bind(p.orgId),
    d.db.prepare(`DELETE ${links}`).bind(p.orgId),
  ]);
  await abortRequestUploads(d, ((out[3]?.results ?? []) as { id: string }[]).map((s) => s.id));
}

/** The edit link's file while the link stands: live, in a workspace with edit links on, and its maker still manages the file. */
async function editLinkStands(d: Drive, share: RequestRow): Promise<FileRow | null> {
  if (share.target_kind !== "file" || share.expires_at <= d.now()) return null;
  const file = await fileRow(d, share.target_id);
  if (!file || file.trashed_at !== null || file.org_id !== share.org_id || file.space_kind === "app") return null;
  if((await restricted(d,null,file.org_id,[file.id],["external","download"])).size)return null;
  const org = await d.db.prepare("SELECT deleting, edit_links FROM org_usage WHERE org_id = ?").bind(file.org_id).first<{ deleting: number; edit_links: number }>();
  if (!org || org.deleting || org.edit_links !== 1) return null;
  const maker: Principal = { kind: "person", orgId: file.org_id, userId: share.created_by, role: share.maker_role, personal: false, scopes: [DRIVE_WRITE_SCOPE] };
  if ((await levelOn(d, maker, fileNode(file))) < MANAGER) return null;
  return file;
}

async function liveEditLink(d: Drive, token: string): Promise<{ share: RequestRow; file: FileRow }> {
  const gone = () => new DriveError("not_found", "This link has expired");
  if (!/^dle_[A-Za-z0-9]{32,64}$/.test(token)) throw gone();
  const share = await d.db.prepare("SELECT * FROM share WHERE link_hash = ? AND grantee_kind = 'link' AND role = 'editor'").bind(await sha256Hex(token)).first<RequestRow>();
  const file = share ? await editLinkStands(d, share) : null;
  if (!share || !file) throw gone();
  return { share, file };
}

/** All an edit link's holder learns before replacing the file. */
export async function editLink(d: Drive, token: string): Promise<DriveEditLink> {
  const { share, file } = await liveEditLink(d, token);
  return { name: file.name, bytes: file.bytes, mediaType: file.media_type, expiresAt: iso(share.expires_at),...(d.scanner?.maxFileBytes?{maxFileBytes:uploadLimit(d)}:{}) };
}

/**
 * A new version of the link's file, uploaded by whoever holds the link. It replaces the file only: it never
 * shares, moves, renames, trashes or deletes, and it counts against the workspace's quota like any upload.
 */
export async function startEditUpload(d: Drive, token: string, input: { bytes: number; mediaType?: string | undefined }): Promise<DriveUploadTicket> {
  const { share, file } = await liveEditLink(d, token);
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) throw new DriveError("invalid", "bytes must be a whole number");
  checkSize(d,input.bytes);
  await checkContentLock(d,file.id);
  return openUpload(
    d,
    file.org_id,
    { kind: file.space_kind, ref: file.space_ref, folderId: file.folder_id },
    file.id,
    { name: file.name, bytes: input.bytes, mediaType: input.mediaType, replaceFileId: file.id },
    { type: "link", id: share.id },
    `${d.publicUrl}/r/${token}/uploads`,
    share.maker_role,
  );
}

// ---- memory (decision 26) ----------------------------------------------------------

const MEMORY_TREE_MAX = 1000;
const memoryText = (mediaType: string) => isText(mediaType) || mediaType === "application/pdf";
/** Whether a file can be remembered now: a text file at once, a PDF once its text exists. */
const memoryReady = (mediaType: string, hasText: boolean) => isText(mediaType) || (mediaType === "application/pdf" && hasText);

/**
 * A PDF's text was just extracted: if a remembered folder that still stands answers for the file, Stored is told
 * now rather than at the next sweep. Under the walk's single-owner rules: the row is stamped with the pass the
 * folder is in, so a pass that already read past this file without it keeps the row, and a pass that has yet to
 * reach it finds it there and says nothing. Whichever of the two writes first announces it; the other adds nothing.
 * `objectKey` is the object whose text was extracted; a file whose current version reads other bytes is left alone.
 */
async function rememberExtracted(d: Drive, fileId: string, objectKey: string): Promise<void> {
  const file = await fileRow(d, fileId);
  if (!file || file.trashed_at !== null || file.scan !== "clean" || file.media_type !== "application/pdf") return;
  // Only the version whose text was extracted: a replacement that landed since waits for its own extraction.
  const v = await d.db.prepare("SELECT object_key FROM file_version WHERE id = ?").bind(file.version_id).first<{ object_key: string }>();
  if (v?.object_key !== objectKey) return;
  const root = (await rememberedFor(d, file)) as RememberedRow | null;
  if (!root || !(await rememberStands(d, root))) return;
  const w = { folderId: root.id, versionId: file.version_id, pass: root.memory_pass ?? undefined };
  const h = await d.db.prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE file_id = ? AND org_id = ?").bind(file.id, file.org_id).first<MemoryRow>();
  if (!h) await d.db.batch(memoryAddStmts(d, file.org_id, file.id, w));
  else if (h.version_id !== w.versionId || h.folder_id !== w.folderId) await d.db.batch(memoryChangeStmts(d, file.org_id, h, w));
}

/**
 * Ask Stored to remember a folder, or forget it. Whoever may make a link to the folder may; what Stored then
 * learns is ids, never names or content, and it reads each file's text through its own app credential.
 */
export async function rememberFolder(d: Drive, p: Principal, folderId: string, on: boolean): Promise<void> {
  if (p.kind !== "person") throw new DriveError("forbidden", "Only a person asks Stored to remember a folder");
  const { folder, level } = await folderFor(d, p, folderId, EDITOR);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
  if(on)await enforce(d,p,folder.org_id,folderId,["apps"],true);
  if (!mayLink(p.kind, level, folder.space_kind) || folder.space_kind === "app") throw new DriveError("forbidden", "Only whoever may share this folder asks Stored to remember it");
  const actor = actorOf(p);
  const was = (await d.db.prepare("SELECT remember_by FROM folder WHERE id = ?").bind(folder.id).first<{ remember_by: string | null }>())?.remember_by ?? null;
  if ((was !== null) === on) return;
  await d.db.batch([
    d.db.prepare("UPDATE folder SET remember_by = ?, remember_at = ?, remember_role = ? WHERE id = ?").bind(on ? p.userId : null, on ? d.now() : null, on ? p.role : null, folder.id),
    eventStmt(d, folder.org_id, on ? DRIVE_EVENT_TYPES.memoryRemembered : DRIVE_EVENT_TYPES.memoryForgotten, driveUrn("folder", folder.id), { org: folder.org_id, folderId: folder.id, by: evActor(actor) }),
    auditStmt(d, folder.org_id, actor, on ? "folder.remembered" : "folder.forgotten", folder.id),
  ]);
  // Its files are told now, in this request; the sweep's round is left where it was.
  await syncFolder(d, folder.org_id, folder.id);
  if (on) return;
  // A folder forgotten inside another that is remembered: the outer one answers for those files again, at once.
  for (const f of (await ancestors(d, folder.parent_id)) as RememberedRow[]) {
    if (f.trashed_at !== null) return;
    if (f.remember_by) {
      if (await rememberStands(d, f)) await syncFolder(d, folder.org_id, f.id);
      return;
    }
  }
}

type RememberedRow = FolderRow & WalkState & { remember_by: string | null; remember_role: "owner" | "admin" | "member" | null };

/**
 * Whether a remembered folder still answers for what is under it (decision 26): live, not in an app's space or an
 * archive, not in another member's private space, and asked by someone still in the workspace who may still
 * share it, under the role Drive last heard they hold. The one test the sweep and Stored's reads both make.
 */
async function rememberStands(d: Drive, g: RememberedRow): Promise<boolean> {
  if (!g.remember_by || !g.remember_role || g.trashed_at !== null || g.space_kind === "app") return false;
  if (g.space_kind === "private" && g.space_ref !== g.remember_by) return false;
  if (await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(g.org_id, g.remember_by).first()) return false;
  const asker: Principal = { kind: "person", orgId: g.org_id, userId: g.remember_by, role: g.remember_role, personal: false, scopes: [DRIVE_WRITE_SCOPE] };
  return mayLink("person", await levelOn(d, asker, folderNode(g)), g.space_kind);
}

/**
 * The remembered folder nearest a file, which answers for it, or null. Null too when any folder on the way up
 * to it is in the trash: the sweep reads only live folders on its way down, so a trashed one hides what is in
 * it from both.
 */
async function rememberedFor(d: Drive, file: FileRow): Promise<RememberedRow | null> {
  for (const f of (await ancestors(d, file.folder_id)) as RememberedRow[]) {
    if (f.trashed_at !== null) return null;
    if (f.remember_by) return f;
  }
  return null;
}

/** How many remembered folders one sync reads; the next run reads on from where it stopped. */
const MEMORY_ROOTS = 50;

/** Where a remembered folder's walk stands: the pass it is in and the last file it read, in (folder, id) order. */
type WalkState = { memory_pass: string | null; memory_walk_folder: string | null; memory_walk_file: string | null };
type Walk = { rootId: string; from: WalkState; pass: string; next: [string, string] | null };
type Want = Map<string, { folderId: string; versionId: string; pass?: string }>;

/**
 * One bounded stretch of the files a remembered folder answers for, down its tree to the next remembered folder
 * (which answers for its own), added to `want`. A tree too big for one run is read across runs: each stretch
 * starts after the last file the one before it read, in (folder, id) order, which the folder keeps
 * (`memory_walk_folder`, `memory_walk_file`) with the pass it belongs to (`memory_pass`). A pass has one owner from
 * its start to its reconciliation: a walk that finds none claims a new one by a compare-and-set from the state it
 * read, and a walk that loses that claim stops without reading or writing anything (null). `next` is null once the
 * stretch reached the end, so the pass is whole.
 */
async function walkRemembered(d: Drive, root: { id: string; org_id: string } & WalkState, want: Want): Promise<Walk | null> {
  let from: WalkState = { memory_pass: root.memory_pass, memory_walk_folder: root.memory_walk_folder, memory_walk_file: root.memory_walk_file };
  let pass = from.memory_pass;
  if (pass === null) {
    pass = newId("mps");
    const won = await d.db
      .prepare("UPDATE folder SET memory_pass = ?, memory_walk_folder = NULL, memory_walk_file = NULL WHERE id = ? AND memory_pass IS NULL AND memory_walk_folder IS ? AND memory_walk_file IS ?")
      .bind(pass, root.id, from.memory_walk_folder, from.memory_walk_file)
      .run();
    if (!won.meta.changes) return null;
    from = { memory_pass: pass, memory_walk_folder: null, memory_walk_file: null };
  }
  const after: [string, string] = [from.memory_walk_folder ?? "", from.memory_walk_file ?? ""];
  // Down the tree to the next remembered folder; a trashed folder hides what is in it.
  const { results: files } = await d.db
    .prepare(
      `WITH RECURSIVE sub(id, depth) AS (SELECT ?, 0 UNION ALL SELECT f.id, sub.depth + 1 FROM folder f JOIN sub ON f.parent_id = sub.id
         WHERE f.org_id = ? AND f.trashed_at IS NULL AND f.remember_by IS NULL AND sub.depth < ${DRIVE_MAX_DEPTH})
       SELECT id, folder_id, version_id, media_type,
         EXISTS (SELECT 1 FROM file_version v JOIN preview pv ON pv.object_key = v.object_key WHERE v.id = file.version_id AND pv.text_bytes IS NOT NULL) AS has_text
       FROM file WHERE org_id = ? AND folder_id IN (SELECT id FROM sub) AND trashed_at IS NULL AND scan = 'clean'
         AND (folder_id, id) > (?, ?) ORDER BY folder_id, id LIMIT ?`,
    )
    .bind(root.id, root.org_id, root.org_id, after[0], after[1], MEMORY_TREE_MAX + 1)
    .all<{ id: string; folder_id: string; version_id: string; media_type: string; has_text: number }>();
  const read = files.slice(0, MEMORY_TREE_MAX);
  // A PDF joins only once its text has been extracted: until then Stored would be told of a file it cannot read.
  // Its extraction tells Stored then (`rememberExtracted`).
  for (const f of read) if (memoryReady(f.media_type, f.has_text === 1)) want.set(f.id, { folderId: root.id, versionId: f.version_id, pass });
  const last = read.at(-1);
  return { rootId: root.id, from, pass, next: files.length > MEMORY_TREE_MAX && last ? [last.folder_id, last.id] : null };
}

/**
 * After a stretch's rows are written, in one transaction: stamp the rows it read with its pass, only while the
 * folder is still in that pass, and move the walk on from exactly where this stretch read it. A stretch that ended
 * the pass also removes, in the same transaction, every row the folder answers for that the pass did not see, each
 * only while the folder is still in that pass and the row still unseen in it, and then clears the pass, so a walk
 * of another pass can never take back what this one stamped. Returns how many rows it told Stored are gone.
 */
async function walkSave(d: Drive, orgId: string, walk: Walk, want: Want): Promise<number> {
  const seen = [...want].filter(([, w]) => w.folderId === walk.rootId).map(([id]) => id);
  const stamp = d.db
    .prepare("UPDATE memory_file SET pass = ? WHERE org_id = ? AND folder_id = ? AND file_id IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM folder WHERE id = ? AND memory_pass = ?)")
    .bind(walk.pass, orgId, walk.rootId, JSON.stringify(seen), walk.rootId, walk.pass);
  const move = d.db
    .prepare("UPDATE folder SET memory_pass = ?, memory_walk_folder = ?, memory_walk_file = ? WHERE id = ? AND memory_pass = ? AND memory_walk_folder IS ? AND memory_walk_file IS ?")
    .bind(walk.next ? walk.pass : null, walk.next?.[0] ?? null, walk.next?.[1] ?? null, walk.rootId, walk.pass, walk.from.memory_walk_folder, walk.from.memory_walk_file);
  if (walk.next) {
    await d.db.batch([stamp, move]);
    return 0;
  }
  const marked = new Set(seen);
  const { results } = await d.db
    .prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? AND folder_id = ? AND (pass IS NULL OR pass <> ?) ORDER BY file_id")
    .bind(orgId, walk.rootId, walk.pass)
    .all<MemoryRow>();
  const gone = results.filter((h) => !marked.has(h.file_id)).flatMap((h) => memoryRemoveStmts(d, orgId, h, walk));
  await d.db.batch([stamp, ...gone, move]);
  return gone.length / 2;
}

/** One memory row added, changed or removed, with its event, which is written only when the row changed. */
export function memoryAddStmts(d: Drive, orgId: string, fileId: string, w: { folderId: string; versionId: string; pass?: string }): D1PreparedStatement[] {
  return [
    // Only while the folder is still marked: an unmark that lands between the read and this write wins. Stamped
    // with the walk's pass only while the folder is still in it, so the pass that reconciles counts it as seen.
    d.db
      .prepare(
        "INSERT OR IGNORE INTO memory_file (file_id, org_id, folder_id, version_id, at, pass) SELECT ?, ?, ?, ?, ?, (SELECT memory_pass FROM folder WHERE id = ? AND memory_pass = ?) WHERE EXISTS (SELECT 1 FROM folder WHERE id = ? AND remember_by IS NOT NULL)",
      )
      .bind(fileId, orgId, w.folderId, w.versionId, d.now(), w.folderId, w.pass ?? null, w.folderId),
    eventStmt(d, orgId, DRIVE_EVENT_TYPES.memoryFileAdded, driveUrn("file", fileId), { org: orgId, fileId, folderId: w.folderId, versionId: w.versionId }, { when: "changes() > 0", args: [] }),
  ];
}
export function memoryChangeStmts(d: Drive, orgId: string, h: MemoryRow, w: { folderId: string; versionId: string; pass?: string }): D1PreparedStatement[] {
  return [
    // Only over the row as it was read, folder included, so a stale sweep never takes back what a mark just claimed.
    d.db
      .prepare(
        "UPDATE memory_file SET version_id = ?, folder_id = ?, at = ?, pass = (SELECT memory_pass FROM folder WHERE id = ? AND memory_pass = ?) WHERE file_id = ? AND version_id = ? AND folder_id = ? AND EXISTS (SELECT 1 FROM folder WHERE id = ? AND remember_by IS NOT NULL)",
      )
      .bind(w.versionId, w.folderId, d.now(), w.folderId, w.pass ?? null, h.file_id, h.version_id, h.folder_id, w.folderId),
    eventStmt(d, orgId, DRIVE_EVENT_TYPES.memoryFileChanged, driveUrn("file", h.file_id), { org: orgId, fileId: h.file_id, folderId: w.folderId, versionId: w.versionId }, { when: "changes() > 0", args: [] }),
  ];
}
function memoryRemoveStmts(d: Drive, orgId: string, h: MemoryRow, unseenIn?: Walk): D1PreparedStatement[] {
  return [
    // With a pass: only while the folder is still in it and the row still unseen in it, so a file another stretch
    // of the pass read stays, and a pass that lost the folder removes nothing.
    unseenIn === undefined
      ? d.db.prepare("DELETE FROM memory_file WHERE file_id = ? AND version_id = ? AND folder_id = ?").bind(h.file_id, h.version_id, h.folder_id)
      : d.db
          .prepare(
            "DELETE FROM memory_file WHERE file_id = ? AND version_id = ? AND folder_id = ? AND (pass IS NULL OR pass <> ?) AND EXISTS (SELECT 1 FROM folder WHERE id = ? AND memory_pass = ? AND memory_walk_folder IS ? AND memory_walk_file IS ?)",
          )
          .bind(h.file_id, h.version_id, h.folder_id, unseenIn.pass, unseenIn.rootId, unseenIn.pass, unseenIn.from.memory_walk_folder, unseenIn.from.memory_walk_file),
    eventStmt(d, orgId, DRIVE_EVENT_TYPES.memoryFileRemoved, driveUrn("file", h.file_id), { org: orgId, fileId: h.file_id, folderId: h.folder_id }, { when: "changes() > 0", args: [] }),
  ];
}
type MemoryRow = { file_id: string; folder_id: string; version_id: string };

async function runBatches(d: Drive, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += 100) await d.db.batch(stmts.slice(i, i + 100));
}

/**
 * Bring one folder's part of what Stored is told up to date at once, when it is remembered or forgotten, rather
 * than when the sweep's round reaches it. It reads one stretch of that folder's tree and writes only its files: it
 * adds or changes rows for files under it (a file an outer remembered folder answered for moves to it through the
 * change path), and removes only rows the folder answers for, when it no longer stands or a whole pass of its tree
 * did not see them. The sweep's cursor and synced time are never touched, so the round goes on where it was.
 */
export async function syncFolder(d: Drive, orgId: string, folderId: string): Promise<number> {
  const g = await d.db.prepare("SELECT * FROM folder WHERE id = ? AND org_id = ?").bind(folderId, orgId).first<RememberedRow>();
  const stands = !!g && !!g.remember_by && (await rememberStands(d, g));
  const want: Want = new Map();
  const walk = stands ? await walkRemembered(d, g!, want) : null;
  const { results: under } = await d.db
    .prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? AND file_id IN (SELECT value FROM json_each(?)) ORDER BY file_id")
    .bind(orgId, JSON.stringify([...want.keys()]))
    .all<MemoryRow>();
  const stmts: D1PreparedStatement[] = [];
  const known = new Map(under.map((h) => [h.file_id, h]));
  for (const [fileId, w] of want) {
    const h = known.get(fileId);
    if (!h) stmts.push(...memoryAddStmts(d, orgId, fileId, w));
    else if (h.version_id !== w.versionId || h.folder_id !== w.folderId) stmts.push(...memoryChangeStmts(d, orgId, h, w));
  }
  if (!stands) {
    const { results: its } = await d.db.prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? AND folder_id = ? ORDER BY file_id").bind(orgId, folderId).all<MemoryRow>();
    for (const h of its) stmts.push(...memoryRemoveStmts(d, orgId, h));
  }
  await runBatches(d, stmts);
  return stmts.length / 2 + (walk ? await walkSave(d, orgId, walk, want) : 0);
}

/**
 * Bring what Stored is told about a workspace up to date: every live, clean file with text, under a remembered
 * folder that still stands (`rememberStands`), is in `memory_file` at its current version. Each difference is one
 * event, written with the row that records it, so a crash halfway leaves the rest for the next sweep and never
 * tells Stored twice. Each run reads one stretch of each remembered folder on its page, from where that folder's
 * last stretch stopped, so a tree bigger than one run is read whole across runs; a file is told removed only once
 * a whole pass of the folder that held it did not see it, or that folder no longer stands, never because a bound
 * cut one run's reading short.
 */
export async function syncMemory(d: Drive, orgId: string): Promise<number> {
  // A page of remembered folders a run, by id, from where the last run stopped; the round ends when it wraps.
  const after = (await d.db.prepare("SELECT memory_cursor FROM org_usage WHERE org_id = ?").bind(orgId).first<{ memory_cursor: string | null }>())?.memory_cursor ?? "";
  const { results: page } = await d.db
    .prepare("SELECT * FROM folder WHERE org_id = ? AND remember_by IS NOT NULL AND id > ? ORDER BY id LIMIT ?")
    .bind(orgId, after, MEMORY_ROOTS + 1)
    .all<RememberedRow>();
  const marked = page.slice(0, MEMORY_ROOTS);
  const wraps = page.length <= MEMORY_ROOTS;
  const roots: RememberedRow[] = [];
  for (const g of marked) if (await rememberStands(d, g)) roots.push(g);
  const want: Want = new Map();
  const walks: Walk[] = [];
  for (const root of roots) {
    const walk = await walkRemembered(d, root, want);
    if (walk) walks.push(walk);
  }
  const { results: have } = await d.db.prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? ORDER BY file_id").bind(orgId).all<MemoryRow>();
  // A row whose folder no longer stands is removed now; one whose folder stands waits for that folder's whole pass.
  const gone = new Map<string, boolean>();
  const mayRemove = async (folderId: string): Promise<boolean> => {
    if (!gone.has(folderId)) {
      const g = await d.db.prepare("SELECT * FROM folder WHERE id = ?").bind(folderId).first<RememberedRow>();
      gone.set(folderId, !g || !g.remember_by || !(await rememberStands(d, g)));
    }
    return gone.get(folderId)!;
  };
  const stmts: D1PreparedStatement[] = [];
  const known = new Set<string>();
  for (const h of have) {
    known.add(h.file_id);
    const w = want.get(h.file_id);
    if (!w) {
      if (await mayRemove(h.folder_id)) stmts.push(...memoryRemoveStmts(d, orgId, h));
    } else if (w.versionId !== h.version_id || w.folderId !== h.folder_id) stmts.push(...memoryChangeStmts(d, orgId, h, w));
  }
  for (const [fileId, w] of want) if (!known.has(fileId)) stmts.push(...memoryAddStmts(d, orgId, fileId, w));
  await runBatches(d, stmts);
  let told = stmts.length / 2;
  for (const walk of walks) told += await walkSave(d, orgId, walk, want);
  // Synced only once a round has read every remembered folder; until then the next run reads on.
  if (wraps) await d.db.prepare("UPDATE org_usage SET memory_cursor = NULL, memory_synced_at = ? WHERE org_id = ?").bind(d.now(), orgId).run();
  else await d.db.prepare("UPDATE org_usage SET memory_cursor = ? WHERE org_id = ?").bind(marked.at(-1)!.id, orgId).run();
  return told;
}

function storedOnly(p: Principal): void {
  if (p.kind !== "app" || p.appId !== DRIVE_MEMORY_APP) throw new DriveError("not_found", "Not found");
}

/** The files Stored is to remember, a page at a time: ids and versions only. Stored alone. */
export async function memoryFiles(d: Drive, p: Principal, cursor?: string): Promise<{ items: { fileId: string; folderId: string; versionId: string }[]; cursor: string | null }> {
  storedOnly(p);
  if (cursor !== undefined && !/^fil_[A-Za-z0-9]{8,40}$/.test(cursor)) throw new DriveError("invalid", "Unknown cursor");
  const { results } = await d.db
    .prepare("SELECT file_id, folder_id, version_id FROM memory_file WHERE org_id = ? AND file_id > ? ORDER BY file_id LIMIT 201")
    .bind(p.orgId, cursor ?? "")
    .all<{ file_id: string; folder_id: string; version_id: string }>();
  const items = results.slice(0, 200).map((r) => ({ fileId: r.file_id, folderId: r.folder_id, versionId: r.version_id }));
  return { items, cursor: results.length > 200 ? items[199]!.fileId : null };
}

/** A remembered file's text, as `read_file` gives it. Stored alone, and only while the file is remembered. */
export async function memoryFileText(d: Drive, p: Principal, fileId: string, max: number): Promise<{ versionId: string; text: string; truncated: boolean }> {
  storedOnly(p);
  const m = await d.db.prepare("SELECT version_id FROM memory_file WHERE file_id = ? AND org_id = ?").bind(fileId, p.orgId).first<{ version_id: string }>();
  const file = m ? await fileRow(d, fileId) : null;
  if (!m || !file || file.org_id !== p.orgId || file.trashed_at !== null || file.scan !== "clean" || !memoryText(file.media_type)) throw new DriveError("not_found", "Not found");
  await enforce(d,p,file.org_id,fileId,["apps","download"]);
  // Asked again as it is read, by the sweep's own test: the row may be older than the folder's last change.
  const root = await rememberedFor(d, file);
  if (!root || !(await rememberStands(d, root))) throw new DriveError("not_found", "Not found");
  const v = await d.db.prepare("SELECT object_key, media_type, bytes FROM file_version WHERE id = ?").bind(file.version_id).first<{ object_key: string; media_type: string; bytes: number }>();
  const t = v ? await textOf(d, v.object_key, v.media_type, v.bytes, max) : null;
  if (!t) throw new DriveError("not_found", "Not found");
  return { versionId: file.version_id, ...t };
}

// ---- Accounts' lifecycle ------------------------------------------------------

const AccountsEnvelope = z.object({ id: z.string().min(1).max(200), source: z.literal("adm://accounts"), type: z.string(), orgid: z.string().min(1), data: z.unknown() });

/**
 * Accounts hands lifecycle events over the service binding (ADR 0036
 * decision 10, the same path). Files are the workspace's: a member leaving
 * or an app removed changes who reaches them, never deletes them. Only a
 * deleted workspace takes its files with it, purged by the cron.
 */
export async function applyAccountsEvent(d: Drive, raw: unknown): Promise<boolean> {
  const env = AccountsEnvelope.safeParse(raw);
  if (!env.success) return false;
  const e = env.data;
  if (await d.db.prepare("SELECT 1 AS x FROM received_event WHERE source = 'accounts' AND id = ?").bind(e.id).first()) return false;
  const schema = (ACCOUNTS_EVENT_DATA as Record<string, z.ZodTypeAny>)[e.type];
  const parsed = schema?.safeParse(e.data);
  if (!parsed?.success || (parsed.data as { org?: string }).org !== e.orgid) return false;
  const data = parsed.data as Record<string, string> & { membershipVersion?: number; teams?: string[] };
  const org = e.orgid;
  const actor: Actor = { type: "system", id: "accounts" };
  const stmts: D1PreparedStatement[] = [];
  const endedRequests: string[] = [];
  const archivedUploads: UploadRow[] = [];
  const leftUploads: UploadRow[] = [];
  const seen = () => d.db.prepare("INSERT OR IGNORE INTO received_event (source, id, received_at) VALUES ('accounts', ?, ?)").bind(e.id, d.now());
  // A person's footing (role, teams, membership) changes in any order and applies newest first
  // (`membershipChangeApplies`). The mark is moved first in the batch, and every write of the change is made
  // only while the mark is this change's own version after that, so of two changes applied at once only the
  // newer one's writes land, whichever read the mark first.
  const footing = async (): Promise<{ guard: Guard; mark: D1PreparedStatement | null } | null> => {
    const mark = await d.db.prepare("SELECT version FROM member_mark WHERE org_id = ? AND user_id = ?").bind(org, data.userId).first<{ version: number }>();
    if (!membershipChangeApplies(mark?.version, data.membershipVersion)) return null;
    if (data.membershipVersion === undefined) return { mark: null, guard: { when: "NOT EXISTS (SELECT 1 FROM member_mark WHERE org_id = ? AND user_id = ?)", args: [org, data.userId] } };
    return {
      mark: d.db.prepare("INSERT INTO member_mark (org_id, user_id, version) VALUES (?, ?, ?) ON CONFLICT (org_id, user_id) DO UPDATE SET version = max(version, excluded.version)").bind(org, data.userId, data.membershipVersion),
      guard: { when: "(SELECT version FROM member_mark WHERE org_id = ? AND user_id = ?) = ?", args: [org, data.userId, data.membershipVersion] },
    };
  };
  const guarded = (g: Guard, sql: string, ...args: unknown[]) => d.db.prepare(`${sql} AND ${g.when}`).bind(...args, ...g.args);
  /** The person's teams, replaced whole by the footing that applied; a team it names exists. */
  const teamsStmts = (g: Guard, teams: readonly string[]) => [
    guarded(g, "DELETE FROM team_member WHERE org_id = ? AND user_id = ? AND team_id NOT IN (SELECT value FROM json_each(?))", org, data.userId,JSON.stringify(teams)),
    ...teams.flatMap((t) => [
      d.db.prepare(`INSERT OR IGNORE INTO team (org_id, team_id) SELECT ?, ? WHERE ${g.when}`).bind(org, t, ...g.args),
      d.db.prepare(`INSERT OR IGNORE INTO team_member (org_id, user_id, team_id) SELECT ?, ?, ? WHERE ${g.when}`).bind(org, data.userId, t, ...g.args),
    ]),
  ];
  switch (e.type) {
    case ACCOUNTS_EVENT_TYPES.memberRemoved: {
      // Leaving ends their shares and their teams, and hands their private space to the owners and admins; a
      // removal older than a footing already applied (they came back since) changes nothing. It ends their file
      // requests for good, as a role change ends those the new role could not make: each revoked and recorded
      // beside the change, its open uploads aborted after it. Coming back never revives one; they make a new
      // one. Their own uploads still open end too, so a ticket held from before cannot land after they left.
      const f = await footing();
      if (!f) {
        await seen().run();
        return false;
      }
      if (f.mark) stmts.push(f.mark);
      stmts.push(guarded(f.guard, "DELETE FROM file_preference WHERE org_id = ? AND user_id = ?", org, data.userId));
      stmts.push(guarded(f.guard, "DELETE FROM files_display WHERE org_id = ? AND user_id = ?", org, data.userId));
      stmts.push(guarded(f.guard, "DELETE FROM files_digest WHERE org_id = ? AND user_id = ?", org, data.userId));
      // Their file requests and their edit links (decision 24), each recorded as unshared from its own target.
      const theirs = "s.org_id = ? AND s.grantee_kind = 'link' AND (s.role IN ('upload', 'editor') OR (s.role='viewer' AND s.target_kind='folder' AND s.maker_role IS NOT NULL)) AND s.created_by_type = 'user' AND s.created_by = ?";
      const { results: open } = await d.db
        .prepare(`SELECT DISTINCT u.by_id FROM upload u JOIN share s ON s.id = u.by_id WHERE u.by_type = 'link' AND u.status IN ('open', 'completing') AND ${theirs} LIMIT ${REQUEST_UPLOADS_SWEPT}`)
        .bind(org, data.userId)
        .all<{ by_id: string }>();
      endedRequests.push(...open.map((u) => u.by_id));
      const { results: held } = await d.db
        .prepare(`SELECT * FROM upload WHERE org_id = ? AND by_type = 'user' AND by_id = ? AND status = 'open' LIMIT ${REQUEST_UPLOADS_SWEPT}`)
        .bind(org, data.userId)
        .all<UploadRow>();
      leftUploads.push(...held);
      stmts.push(
        d.db
          .prepare(
            `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
             SELECT 'aud_' || lower(hex(randomblob(12))), ?, ?, 'system', 'accounts', s.target_kind || '.unshared', s.target_id, json_object('share', s.id, 'reason', 'member_removed'), ? FROM share s WHERE ${theirs} AND ${f.guard.when}`,
          )
          .bind(d.now(), org, outboundTraceparent() ?? null, org, data.userId, ...f.guard.args),
        d.db.prepare(`DELETE FROM share AS s WHERE ${theirs} AND ${f.guard.when}`).bind(org, data.userId, ...f.guard.args),
        d.db.prepare(`INSERT OR IGNORE INTO departed (org_id, user_id, at) SELECT ?, ?, ? WHERE ${f.guard.when}`).bind(org, data.userId, d.now(), ...f.guard.args),
        guarded(f.guard, "DELETE FROM share WHERE org_id = ? AND grantee_kind = 'person' AND grantee_id = ?", org, data.userId),
        guarded(f.guard, "DELETE FROM team_member WHERE org_id = ? AND user_id = ?", org, data.userId),
        guarded(f.guard,"DELETE FROM files_app_receipt WHERE org_id=? AND person=?",org,data.userId),
        guarded(f.guard,"UPDATE files_app_grant SET revoked_at=? WHERE org_id=? AND owner=? AND revoked_at IS NULL",d.now(),org,data.userId),
        guarded(f.guard,"UPDATE file_invitation SET state='revoked',updated_at=? WHERE ((org_id=? AND sender_id=?) OR (accepted_org=? AND accepted_by=?)) AND state IN ('accepted','pending')",d.now(),org,data.userId,org,data.userId),
        auditStmt(d, org, actor, "member.departed", data.userId!, {}, f.guard),
      );
      break;
    }
    case ACCOUNTS_EVENT_TYPES.memberRoleChanged:
    case ACCOUNTS_EVENT_TYPES.memberTeamsChanged: {
      // A file request is held to the rule that let its maker make it, under their role now: one that applies
      // moves the maker's requests to the new role, and revokes, in the same batch, those the new role could not
      // make. Each upload checks the request again too (`requestStands`). The teams it carries replace the
      // person's whole, so a team left is out of reach on the next call; a role change from before teams
      // carries none and leaves them as they are.
      const f = await footing();
      if (!f) {
        await seen().run();
        return false;
      }
      if (f.mark) stmts.push(f.mark);
      // Someone with a footing in the workspace is in it: they came back if they had left.
      stmts.push(guarded(f.guard, "DELETE FROM departed WHERE org_id = ? AND user_id = ?", org, data.userId));
      if (data.teams) stmts.push(...teamsStmts(f.guard, data.teams));
      const role = data.role as RequestRow["maker_role"];
      // The whole set at once: the requests the new role could not have made are recorded and revoked by the
      // same selection, the rest move to the new role. Their open uploads end after the batch.
      const lost = requestsLostSql(role === "owner" || role === "admin");
      const sel = `s.org_id = ? AND (s.role = 'upload' OR (s.grantee_kind='link' AND s.role='viewer' AND s.target_kind='folder' AND s.maker_role IS NOT NULL)) AND s.created_by_type = 'user' AND s.created_by = ? AND ${lost} AND ${f.guard.when}`;
      const selArgs = [org, data.userId, ...f.guard.args];
      const { results: open } = await d.db
        .prepare(`SELECT DISTINCT u.by_id FROM upload u JOIN share s ON s.id = u.by_id WHERE u.by_type = 'link' AND u.status IN ('open', 'completing') AND s.org_id = ? AND s.role = 'upload' AND s.created_by_type = 'user' AND s.created_by = ? AND ${lost} LIMIT ${REQUEST_UPLOADS_SWEPT}`)
        .bind(org, data.userId)
        .all<{ by_id: string }>();
      endedRequests.push(...open.map((u) => u.by_id));
      stmts.push(
        d.db
          .prepare(
            `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
             SELECT 'aud_' || lower(hex(randomblob(12))), ?, ?, 'system', 'accounts', 'folder.unshared', s.target_id, json_object('share', s.id, 'reason', 'role_changed'), ? FROM share s WHERE ${sel}`,
          )
          .bind(d.now(), org, outboundTraceparent() ?? null, ...selArgs),
        d.db.prepare(`DELETE FROM share AS s WHERE ${sel}`).bind(...selArgs),
        guarded(f.guard, "UPDATE share SET maker_role = ? WHERE org_id = ? AND grantee_kind = 'link' AND (role IN ('upload','editor') OR (role='viewer' AND target_kind='folder' AND maker_role IS NOT NULL)) AND created_by_type = 'user' AND created_by = ? AND maker_role <> ?", role, org, data.userId, role),
        // What they asked Stored to remember is held to their role now too (decision 26).
        guarded(f.guard, "UPDATE folder SET remember_role = ? WHERE org_id = ? AND remember_by = ?", role, org, data.userId),
        guarded(f.guard, "DELETE FROM files_account_copy WHERE org_id=? AND user_id=?", org, data.userId),
        guarded(f.guard, "DELETE FROM files_tree_batch WHERE org_id=? AND user_id=?", org, data.userId),
        guarded(f.guard, "DELETE FROM files_hold_grant WHERE org_id=? AND (user_id=? OR by_id=?)",org,data.userId,data.userId),
        guarded(f.guard, "UPDATE files_hold SET requested_by=NULL,requested_at=NULL,revision=revision+1 WHERE org_id=? AND requested_by=? AND closed_at IS NULL",org,data.userId),
        // Their uploads still unfinished are completed under the role they hold now.
        guarded(f.guard, "UPDATE upload SET by_role = ? WHERE org_id = ? AND by_type = 'user' AND by_id = ? AND status IN ('open', 'completing')", role, org, data.userId),
      );
      stmts.push(auditStmt(d, org, actor, "member.role_changed", data.userId!, { role }, f.guard));
      break;
    }
    case ACCOUNTS_EVENT_TYPES.teamUpdated:
      // A team exists. Drive keeps no name: the pages ask Accounts. A deleted team is never brought back.
      stmts.push(d.db.prepare("INSERT OR IGNORE INTO team (org_id, team_id) VALUES (?, ?)").bind(org, data.teamId), auditStmt(d, org, actor, "team.updated", data.teamId!));
      break;
    case ACCOUNTS_EVENT_TYPES.teamDeleted: {
      // The team's space keeps every file as a read-only archive (levelOn): only the workspace's owners and
      // admins reach it, to read and clear it out. Its members' footings no longer name it, and every share on
      // its files and folders ends (file requests included, each recorded beside the change); levelOn would
      // ignore one left behind anyway.
      const space = "space_kind = 'team' AND space_ref = ? AND org_id = ?";
      const onSpace = `s.org_id = ? AND ((s.target_kind = 'file' AND s.target_id IN (SELECT id FROM file WHERE ${space})) OR (s.target_kind = 'folder' AND s.target_id IN (SELECT id FROM folder WHERE ${space})))`;
      const spaceArgs = [org, data.teamId, org, data.teamId, org];
      const { results: open } = await d.db
        .prepare(`SELECT DISTINCT by_id FROM upload WHERE org_id = ? AND space_kind = 'team' AND space_ref = ? AND by_type = 'link' AND status IN ('open', 'completing') LIMIT ${REQUEST_UPLOADS_SWEPT}`)
        .bind(org, data.teamId)
        .all<{ by_id: string }>();
      endedRequests.push(...open.map((u) => u.by_id));
      // The space's own uploads still open can never finish now (finishOpen refuses an archive): give their
      // space back at once. Any beyond the bound are given back when they expire.
      const { results: mine } = await d.db
        .prepare(`SELECT * FROM upload WHERE org_id = ? AND space_kind = 'team' AND space_ref = ? AND by_type <> 'link' AND status = 'open' LIMIT ${REQUEST_UPLOADS_SWEPT}`)
        .bind(org, data.teamId)
        .all<UploadRow>();
      archivedUploads.push(...mine);
      stmts.push(
        d.db.prepare("INSERT INTO team (org_id, team_id, deleted_at) VALUES (?, ?, ?) ON CONFLICT (org_id, team_id) DO UPDATE SET deleted_at = coalesce(deleted_at, excluded.deleted_at)").bind(org, data.teamId, d.now()),
        d.db.prepare("DELETE FROM team_member WHERE org_id = ? AND team_id = ?").bind(org, data.teamId),
        d.db
          .prepare(
            `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
             SELECT 'aud_' || lower(hex(randomblob(12))), ?, ?, 'system', 'accounts', s.target_kind || '.unshared', s.target_id, json_object('share', s.id, 'reason', 'team_deleted'), ? FROM share s WHERE ${onSpace}`,
          )
          .bind(d.now(), org, outboundTraceparent() ?? null, ...spaceArgs),
        d.db.prepare(`DELETE FROM share AS s WHERE ${onSpace}`).bind(...spaceArgs),
        auditStmt(d, org, actor, "team.deleted", data.teamId!),
      );
      break;
    }
    case ACCOUNTS_EVENT_TYPES.agentRevoked:
      stmts.push(d.db.prepare("DELETE FROM share WHERE org_id = ? AND grantee_kind = 'agent' AND grantee_id = ?").bind(org, data.agentId), auditStmt(d, org, actor, "agent.revoked", data.agentId!));
      break;
    case ACCOUNTS_EVENT_TYPES.installationRemoved:
      // The app's attachments stay the workspace's; its owners and admins see them in the app's space.
      stmts.push(d.db.prepare("DELETE FROM files_app_receipt WHERE org_id=? AND app_id=?").bind(org,data.appId),
        d.db.prepare("UPDATE files_app_grant SET revoked_at=? WHERE org_id=? AND app_id=? AND revoked_at IS NULL").bind(d.now(),org,data.appId),
        d.db.prepare("UPDATE files_linked_item SET urn=NULL,installation=NULL WHERE org_id=? AND app_id=? AND substr(installation,1,instr(installation,'.')-1)=?").bind(org,data.appId,data.installationId??""),
        auditStmt(d, org, actor, "installation.removed", data.appId!));
      break;
    case ACCOUNTS_EVENT_TYPES.organizationDeleted:
      await ensureOrg(d, org, false);
      stmts.push(d.db.prepare("DELETE FROM files_digest WHERE org_id=?").bind(org));
      stmts.push(d.db.prepare("DELETE FROM files_display WHERE org_id=?").bind(org), d.db.prepare("DELETE FROM file_preference WHERE org_id=?").bind(org));
      stmts.push(d.db.prepare("DELETE FROM files_app_receipt WHERE org_id=?").bind(org),d.db.prepare("UPDATE org_usage SET deleting = 1 WHERE org_id = ?").bind(org), d.db.prepare("DELETE FROM share WHERE org_id = ? OR (grantee_kind = 'workspace' AND grantee_id = ?)").bind(org, org), auditStmt(d, org, actor, "organization.deleting", org));
      break;
    default:
      await seen().run();
      return false;
  }
  stmts.push(seen());
  await d.db.batch(stmts);
  // Only the requests the batch did end: one whose revocation a newer change overtook still stands.
  const ended: string[] = [];
  for (const id of new Set(endedRequests)) if (!(await d.db.prepare("SELECT 1 AS x FROM share WHERE id = ?").bind(id).first())) ended.push(id);
  await abortRequestUploads(d, ended);
  for (const u of archivedUploads) await abort(d, u);
  // Only if the removal applied: a newer footing overtook it when they are no longer departed.
  if (leftUploads.length && (await d.db.prepare("SELECT 1 AS x FROM departed WHERE org_id = ? AND user_id = ?").bind(org, data.userId).first())) for (const u of leftUploads) await abort(d, u);
  return true;
}

/**
 * How many file requests' open uploads a team's deletion ends at once. Any beyond are refused on their next
 * call (their request is gone) and given back when they expire.
 */
const REQUEST_UPLOADS_SWEPT = 200;

// ---- bulk changes ------------------------------------------------------------

export type BulkOp = "move" | "trash" | "restore";
/** A plan's operation: a bulk change, or a folder copy (decision 20), which `planCopy` makes and `applyBulkPlan` applies. */
export type PlanOp = BulkOp | "copy";
/**
 * A file as it stood when it was planned. `revision` moves on with every change to the file, so any change
 * since (even one undone again, a trash and a restore) makes the item stale.
 */
interface ItemState {
  folderId: string | null;
  revision: number;
  trashed: boolean;
}
/** Where a file was and how it was trashed, in full: what an undo writes back. */
interface PriorState {
  folderId: string | null;
  trashedAt: number | null;
  /** The folder whose trashing trashed it, so restoring that folder still brings it back. */
  trashedVia: string | null;
}
interface PlanItem {
  /** One session-bound destination receipt on the root of a folder copy. */
  drop?: import("@admetos/contracts").DropApproval;
  review?: MoveSeal;
  file: string;
  /** The folder a move or a restore puts it in; null is the root. Unused by trash. */
  to: string | null;
  state: ItemState;
  /** On a plan that takes another back: the state the file had before that plan changed it, written back whole. */
  prior?: PriorState;
  /** On a copy: what this item makes (`file` is its source), and where. `to` may be a folder an earlier item makes. */
  copy?: { id: string; kind: "file" | "folder"; name: string; space: { kind: SpaceKind; ref: string } };
  /** On a folder a copy made, in every undo and redo after it: the copy plan, which says what the copy made. */
  copyOf?: string;
}
interface PlanRow {
  id: string;
  org_id: string;
  actor: string;
  op: PlanOp;
  items: string;
  count: number;
  digest: string;
  expires_at: number;
  claimed_until: number | null;
  applied_at: number | null;
  result: string | null;
  /** The plan this one takes back, if it is an undo. */
  undoes: string | null;
}
export interface BulkPlan {
  plan: string;
  digest: string;
  op: BulkOp;
  count: number;
  expiresAt: string;
  items: { file: string; name: string; from: string | null; to: string | null }[];
  /** Already as the plan would leave them: nothing to do. */
  unchanged: { file: string; reason: "already_there" | "already_trashed" | "not_trashed" }[];
  /** Not in the plan, with the reason the single tool would have given. */
  refused: { file: string; reason: string }[];
}
export interface BulkResult {
  plan: string;
  op: PlanOp;
  applied: string[];
  /** Changed since the plan, or no longer reachable: left as they are. */
  skipped: { file: string; reason: string }[];
  /** The plan that puts back what this one changed (ADR 0032): apply it to take this back. */
  undo: { plan: string; digest: string; count: number };
}

// A copy is taken back by trashing what it made: the folder, with everything in it, or the file (decision 20).
const INVERSE: Record<PlanOp, BulkOp> = { move: "move", trash: "restore", restore: "trash", copy: "trash" };
/** How long one apply holds a plan before whoever made it may resume it. Renewed with every item. */
const BULK_LEASE_MS = 2 * 60_000;
const actorKey = (p: Principal) => (p.kind === "person" ? `user:${p.userId}` : p.kind === "agent" ? `agent:${p.agentId}` : `app:${p.appId}`);
const stateOf = (f: FileRow): ItemState => ({ folderId: f.folder_id, revision: f.revision, trashed: f.trashed_at !== null });

/** Store a plan; its digest covers its id, operation and every item, so a caller can only apply what it was shown. */
async function storePlan(d: Drive, p: Principal, op: PlanOp, items: PlanItem[], ttlMs: number, undoes: string | null): Promise<{ id: string; digest: string; expiresAt: number; stmt: D1PreparedStatement }> {
  const id = newId("bpl");
  const digest = await sha256Hex(canonicalJson({ id, op, items }));
  const now = d.now();
  const expiresAt = now + ttlMs;
  const stmt = d.db
    .prepare("INSERT INTO bulk_plan (id, org_id, actor, op, items, count, digest, undoes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, p.orgId, actorKey(p), op, JSON.stringify(items), items.length, digest, undoes, now, expiresAt);
  return { id, digest, expiresAt, stmt };
}

/**
 * Plan a move, trash or restore of up to DRIVE_BULK_MAX_ITEMS files. Nothing changes: the answer lists what
 * would, file by file, with what is already done and what is refused, and a plan id and digest that
 * `applyBulkPlan` takes. Each file is checked exactly as its single tool (`moveFile`, `trash`, `restore`)
 * checks it, no more and no less.
 */
export async function planBulk(d: Drive, p: Principal, input: { op: BulkOp; files: string[]; folderId?: string | null },review?:{seal:MoveSeal;version:string;name:string}): Promise<BulkPlan> {
  if (!canWrite(p)) throw new DriveError("forbidden", "This token cannot write to Files");
  const ids = [...new Set(input.files)];
  if (ids.length === 0) throw new DriveError("invalid", "Name at least one file");
  if (ids.length > DRIVE_BULK_MAX_ITEMS) throw new DriveError("invalid", `A plan names at most ${DRIVE_BULK_MAX_ITEMS} files`);
  let target: FolderRow | null = null;
  if (input.op === "move") {
    if (input.folderId === undefined) throw new DriveError("invalid", "A move names a folder, or null for the root");
    // As moveFile: the destination needs an editor, and must not be in the trash.
    if (input.folderId !== null) {
      target = (await folderFor(d, p, input.folderId, ARRANGE)).folder;
      if (target.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
    }
  } else if (input.folderId !== undefined) throw new DriveError("invalid", "Only a move names a folder");
  const out: BulkPlan = { plan: "", digest: "", op: input.op, count: 0, expiresAt: "", items: [], unchanged: [], refused: [] };
  const items: PlanItem[] = [];
  for (const id of ids) {
    let file: FileRow;
    try {
      // As the single tools: trashing asks what trash asks (an archive's keeper may), anything else an editor.
      file = (await fileFor(d, p, id, input.op === "trash" ? KEEPER : input.op==="restore" ? REMOVE : ARRANGE)).file;
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
      out.refused.push({ file: id, reason: err.code });
      continue;
    }
    let to: string | null = file.folder_id;
    if (input.op === "move") {
      if (!await sameBoundary(d,file.folder_id,input.folderId??null)) {
        out.refused.push({file:id,reason:"invalid"});
        continue;
      }
      if (target && (target.org_id !== file.org_id || target.space_kind !== file.space_kind || target.space_ref !== file.space_ref)) {
        out.refused.push({ file: id, reason: "invalid" });
        continue;
      }
      to = target?.id ?? null;
      if (file.folder_id === to) {
        out.unchanged.push({ file: id, reason: "already_there" });
        continue;
      }
    } else if (input.op === "trash") {
      if (file.trashed_at !== null) {
        out.unchanged.push({ file: id, reason: "already_trashed" });
        continue;
      }
    } else {
      if (file.trashed_at === null) {
        out.unchanged.push({ file: id, reason: "not_trashed" });
        continue;
      }
      // As restore: a file whose folder stays in the trash comes back to the root.
      if (file.folder_id && (await folderRow(d, file.folder_id))?.trashed_at !== null) to = null;
    }
    if(review){
      if(input.op!=="move"||review.version!==file.version_id||review.name!==file.name||review.seal.from!==file.folder_id||review.seal.to!==to)throw new DriveError("conflict","Review the file again");
      await checkRelocation(d,file.org_id,file.id,to);
    }
    items.push({ file: file.id, to, state: stateOf(file), ...(review?{review:review.seal}:{}) });
    out.items.push({ file: file.id, name: file.name, from: file.folder_id, to: input.op === "trash" ? file.folder_id : to });
  }
  const stored = await storePlan(d, p, input.op, items, DRIVE_BULK_PLAN_SECONDS * 1000, null);
  await stored.stmt.run();
  return { ...out, plan: stored.id, digest: stored.digest, count: items.length, expiresAt: iso(stored.expiresAt) };
}

/**
 * Apply a plan exactly as it was made, by whoever made it, before it expires. Each item is checked again as
 * its single tool would check it, and changed only if the file's revision is still the one planned, in the
 * same transaction as its event, its audit row and its outcome: a file changed since is skipped and reported,
 * never changed with what it holds now. An apply holds the plan under a lease renewed with every item; if it
 * stops, whoever made the plan may apply it again once the lease runs out, which does only the items with no
 * outcome yet. Once every item has one, the answer and the plan that takes it back are made from the outcomes,
 * and a later apply answers that.
 */
export async function applyBulkPlan(d: Drive, p: Principal, input: { plan: string; digest: string; count: number }): Promise<BulkResult> {
  const read = () => d.db.prepare("SELECT * FROM bulk_plan WHERE id = ?").bind(input.plan).first<PlanRow>();
  const row = /^bpl_[A-Za-z0-9]{16,40}$/.test(input.plan) ? await read() : null;
  if (!row || row.org_id !== p.orgId || row.actor !== actorKey(p)) throw new DriveError("not_found", "No such plan");
  if (!canWrite(p)) throw new DriveError("forbidden", "This token cannot write to Files");
  if (!constantTimeEqual(row.digest, input.digest)) throw new DriveError("conflict", "That digest is not this plan's; apply the plan you were shown");
  if (row.count !== input.count) throw new DriveError("conflict", `This plan changes ${row.count} files, not ${input.count}`);
  if (row.result) return JSON.parse(row.result) as BulkResult;
  const now = d.now();
  if (row.claimed_until === null && row.expires_at <= now) throw new DriveError("conflict", "This plan has expired; plan it again");
  // Begun, the plan is kept as long as the plan that would take it back, so it can be resumed and read back.
  const claimed = await d.db
    .prepare(
      `UPDATE bulk_plan SET claimed_until = ?1, expires_at = max(expires_at, ?2)
       WHERE id = ?3 AND result IS NULL AND ((claimed_until IS NULL AND expires_at > ?4) OR claimed_until <= ?4)`,
    )
    .bind(now + BULK_LEASE_MS, now + DRIVE_BULK_UNDO_DAYS * 86_400_000, row.id, now)
    .run();
  if (!claimed.meta.changes) {
    const again = await read();
    if (again?.result) return JSON.parse(again.result) as BulkResult;
    throw new DriveError("conflict", "This plan is being applied; try again in a few minutes");
  }

  const actor = actorOf(p);
  const items = JSON.parse(row.items) as PlanItem[];
  if (row.op === "copy") return applyCopyPlan(d, p, row, items);
  const done = new Set((await d.db.prepare("SELECT n FROM bulk_plan_item WHERE plan_id = ?").bind(row.id).all<{ n: number }>()).results.map((r) => r.n));
  const outcome = (n: number, file: string, what: "applied" | "skipped", reason: string | null, undo: PlanItem | null, guard?: Guard) =>
    d.db
      .prepare(`INSERT OR IGNORE INTO bulk_plan_item (plan_id, n, file_id, outcome, reason, undo) SELECT ?, ?, ?, ?, ?, ?${guard ? ` WHERE ${guard.when}` : ""}`)
      .bind(row.id, n, file, what, reason, undo ? JSON.stringify(undo) : null, ...(guard?.args ?? []));
  const renew = () => d.db.prepare("UPDATE bulk_plan SET claimed_until = ? WHERE id = ? AND result IS NULL").bind(d.now() + BULK_LEASE_MS, row.id);
  const folders = new Map<string, FolderRow | DriveError>();
  for (const [n, item] of items.entries()) {
    if (done.has(n)) continue;
    const at = d.now();
    const checkLocked=async(err:unknown)=>{
      if(!String(err).includes("files_content_locked"))throw err;
      await d.db.batch([outcome(n,item.file,"skipped","locked",null),renew()]);
    };
    if (item.file.startsWith("fld_")) {
      await d.db.batch(await folderPlanStmts(d, p, row, n, item, at, outcome, renew)).catch(checkLocked);
      continue;
    }
    let file: FileRow;
    try {
      file = (await fileFor(d, p, item.file, row.op === "trash" ? KEEPER : row.op==="restore" ? REMOVE : ARRANGE)).file;
      if (file.revision !== item.state.revision) throw new DriveError("conflict", "changed");
      // Only a move needs an editor on the folder it goes to, as moveFile does; a restore keeps its folder, as restore does.
      const destination=item.prior?item.prior.folderId:row.op==="trash"?file.folder_id:item.to;
      if(destination!==file.folder_id)await checkRelocation(d,file.org_id,item.file,destination);
      if (row.op === "move" && item.to !== null) {
        if (!folders.has(item.to)) {
          const f = await folderFor(d, p, item.to, ARRANGE).then(
            (r) => r.folder,
            (err: unknown) => (err instanceof DriveError ? err : Promise.reject(err)),
          );
          folders.set(item.to, f);
        }
        const folder = folders.get(item.to)!;
        if (folder instanceof DriveError) throw folder;
        if (folder.org_id !== file.org_id || folder.space_kind !== file.space_kind || folder.space_ref !== file.space_ref) throw new DriveError("invalid", "A file moves within its own space");
      }
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
      await d.db.batch([outcome(n, item.file, "skipped", err.message === "changed" ? "changed" : err.code, null), renew()]);
      continue;
    }
    const st = item.state;
    const prior = item.prior;
    // The file at the revision planned, and the folder it lands in out of the trash when it lands live, read in
    // the transaction that changes it: the outcome, the audit row, the event and the change are written only while
    // it holds. An undo that puts a file back into the trash puts it back under its folder whatever that folder is.
    const into = prior ? (prior.trashedAt === null ? prior.folderId : null) : row.op === "trash" ? null : item.to;
    if((prior?prior.folderId!==file.folder_id:row.op!=="trash"&&item.to!==file.folder_id) && !await sameBoundary(d,file.folder_id,prior?prior.folderId:item.to)){
      await d.db.batch([outcome(n,item.file,"skipped","invalid",null),renew()]);
      continue;
    }
    const guard: Guard = {
      when: "EXISTS (SELECT 1 FROM file WHERE id = ? AND revision = ?) AND (? IS NULL OR EXISTS (SELECT 1 FROM folder WHERE id = ? AND trashed_at IS NULL))",
      args: [file.id, st.revision, into, into],
    };
    if(item.review){
      const check=reviewedWhen(item.review,at);
      guard.when+=" AND "+check.when;
      guard.args.push(...check.args);
    }
    // The whole state this changes, read at the revision the guard holds it to: an undo writes all of it back.
    const was: PriorState = { folderId: file.folder_id, trashedAt: file.trashed_at, trashedVia: file.trashed_via };
    const next: PriorState = prior ?? (row.op === "move" ? { ...was, folderId: item.to } : row.op === "trash" ? { ...was, trashedAt: at, trashedVia: null } : { folderId: item.to, trashedAt: null, trashedVia: null });
    const back: PlanItem = { ...(item.review?{review:item.review}:{}),file: file.id, to: was.folderId, state: { folderId: next.folderId, revision: st.revision + 1, trashed: next.trashedAt !== null }, prior: was };
    const subject = driveUrn("file", file.id);
    const base = { org: file.org_id, fileId: file.id, space: file.space_kind, by: evActor(actor) };
    const change = prior
      ? [
          row.op === "move"
            ? auditStmt(d, file.org_id, actor, "file.moved", file.id, { folder: prior.folderId, plan: row.id }, guard)
            : auditStmt(d, file.org_id, actor, row.op === "trash" ? "file.trashed" : "file.restored", file.id, { plan: row.id }, guard),
          row.op === "move"
            ? eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileMoved, subject, { ...base, folderId: prior.folderId }, guard)
            : eventStmt(d, file.org_id, row.op === "trash" ? DRIVE_EVENT_TYPES.fileTrashed : DRIVE_EVENT_TYPES.fileRestored, subject, base, guard),
          d.db
            .prepare(`UPDATE file SET folder_id = ?, trashed_at = ?, trashed_via = ?, updated_at = CASE WHEN ? THEN ? ELSE updated_at END, revision = revision + 1 WHERE id = ? AND ${guard.when}`)
            .bind(prior.folderId, prior.trashedAt, prior.trashedVia, row.op === "move" ? 1 : 0, at, file.id, ...guard.args),
        ]
      : row.op === "move"
        ? [
            auditStmt(d, file.org_id, actor, "file.moved", file.id, { folder: item.to, plan: row.id, ...(item.review?{reviewed:1}:{}) }, guard),
            eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileMoved, subject, { ...base, folderId: item.to }, guard),
            d.db.prepare(`UPDATE file SET folder_id = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND ${guard.when}`).bind(item.to, at, file.id, ...guard.args),
          ]
        : row.op === "trash"
          ? [
              auditStmt(d, file.org_id, actor, "file.trashed", file.id, { plan: row.id }, guard),
              eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileTrashed, subject, base, guard),
              d.db.prepare(`UPDATE file SET trashed_at = ?, trashed_via = NULL, revision = revision + 1 WHERE id = ? AND ${guard.when}`).bind(at, file.id, ...guard.args),
            ]
          : [
              auditStmt(d, file.org_id, actor, "file.restored", file.id, { plan: row.id }, guard),
              eventStmt(d, file.org_id, DRIVE_EVENT_TYPES.fileRestored, subject, base, guard),
              d.db.prepare(`UPDATE file SET trashed_at = NULL, trashed_via = NULL, folder_id = ?, revision = revision + 1 WHERE id = ? AND ${guard.when}`).bind(item.to, file.id, ...guard.args),
            ];
    // The outcome first, under the same guard: an applied item and its record commit together or not at all.
    // If the guard fails, the second outcome records the skip; if it held, that insert is ignored.
    // A file this puts in the trash (a trash, or an undo that sends one back) loses its edit links in the same batch.
    const ends = next.trashedAt !== null ? endEditLinksStmts(d, file.org_id, actor, { sql: "SELECT ?", args: [file.id] }) : [];
    await d.db.batch([outcome(n, file.id, "applied", null, back, guard), ...change, ...ends, outcome(n, file.id, "skipped", "changed", null), renew()]).catch(checkLocked);
  }
  await afterTrash(d, p.orgId, actor);
  return finishPlan(d, p, row);
}

/**
 * A folder in a trash or restore plan: only a plan that takes a copy back names one (decision 20). Trashing it
 * trashes everything in it with it, as `trash` does, and restoring it brings back what went with it, as
 * `restore` does; each only while the folder is still as the plan found it, with the outcome in the same batch.
 */
async function folderPlanStmts(
  d: Drive,
  p: Principal,
  row: PlanRow,
  n: number,
  item: PlanItem,
  at: number,
  outcome: (n: number, file: string, what: "applied" | "skipped", reason: string | null, undo: PlanItem | null, guard?: Guard) => D1PreparedStatement,
  renew: () => D1PreparedStatement,
): Promise<D1PreparedStatement[]> {
  const actor = actorOf(p);
  let folder: FolderRow;
  try {
    folder = (await folderFor(d, p, item.file, row.op === "trash" ? KEEPER : REMOVE)).folder;
    if (row.op === "move") throw new DriveError("invalid", "changed");
  } catch (err) {
    if (!(err instanceof DriveError)) throw err;
    return [outcome(n, item.file, "skipped", err.message === "changed" ? "changed" : err.code, null), renew()];
  }
  const trashing = row.op === "trash";
  // Taking a copy back removes only what the copy made: a folder that now holds anything else (a file moved
  // or uploaded in, a new subfolder, live or trashed) is left alone and reported as changed since.
  // The copy is named on the item itself and carried through every undo and redo, however many came between.
  const copied = trashing && item.copyOf ? await d.db.prepare("SELECT id FROM bulk_plan WHERE id = ? AND op = 'copy' AND org_id = ?").bind(item.copyOf, folder.org_id).first<{ id: string }>() : null;
  // A copy whose plan is gone can no longer say what it made, so nothing in it is taken back.
  if (trashing && item.copyOf && !copied) return [outcome(n, folder.id, "skipped", "changed_since", null), renew()];
  const foreign: Guard | null = copied
    ? {
        when: `EXISTS (WITH RECURSIVE u(id) AS (SELECT ? UNION ALL SELECT f.id FROM folder f JOIN u ON f.parent_id = u.id)
          SELECT 1 FROM (SELECT id FROM u UNION ALL SELECT id FROM file WHERE folder_id IN (SELECT id FROM u)) x
          WHERE NOT EXISTS (SELECT 1 FROM json_each((SELECT items FROM bulk_plan WHERE id = ?)) j WHERE json_extract(j.value, '$.copy.id') = x.id))`,
        args: [folder.id, copied.id],
      }
    : null;
  const guard: Guard = trashing
    ? { when: `EXISTS (SELECT 1 FROM folder WHERE id = ? AND trashed_at IS NULL)${foreign ? ` AND NOT ${foreign.when}` : ""}`, args: [folder.id, ...(foreign?.args ?? [])] }
    : { when: "EXISTS (SELECT 1 FROM folder WHERE id = ? AND trashed_at IS NOT NULL AND trashed_via IS NULL)", args: [folder.id] };
  const back: PlanItem = { file: folder.id, to: folder.parent_id, state: { folderId: folder.parent_id, revision: 0, trashed: trashing }, ...(item.copyOf ? { copyOf: item.copyOf } : {}) };
  const sub = `WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT f.id FROM folder f JOIN t ON f.parent_id = t.id) `;
  const change = trashing
    ? [
        d.db.prepare(`${sub}UPDATE folder SET trashed_at = ?, trashed_via = ? WHERE id IN (SELECT id FROM t) AND id <> ? AND trashed_at IS NULL AND ${guard.when}`).bind(folder.id, at, folder.id, folder.id, ...guard.args),
        d.db.prepare(`${sub}UPDATE file SET trashed_at = ?, trashed_via = ?, revision = revision + 1 WHERE folder_id IN (SELECT id FROM t) AND trashed_at IS NULL AND ${guard.when}`).bind(folder.id, at, folder.id, ...guard.args),
        auditStmt(d, folder.org_id, actor, "folder.trashed", folder.id, { plan: row.id }, guard),
        d.db.prepare(`UPDATE folder SET trashed_at = ? WHERE id = ? AND ${guard.when}`).bind(at, folder.id, ...guard.args),
        ...endEditLinksStmts(d, folder.org_id, actor, { sql: "SELECT id FROM file WHERE trashed_via = ?", args: [folder.id] }),
      ]
    : [
        d.db.prepare(`UPDATE file SET trashed_at = NULL, trashed_via = NULL, revision = revision + 1 WHERE trashed_via = ? AND ${guard.when}`).bind(folder.id, ...guard.args),
        d.db.prepare(`UPDATE folder SET trashed_at = NULL, trashed_via = NULL WHERE trashed_via = ? AND ${guard.when}`).bind(folder.id, ...guard.args),
        auditStmt(d, folder.org_id, actor, "folder.restored", folder.id, { plan: row.id }, guard),
        d.db.prepare(`UPDATE folder SET trashed_at = NULL WHERE id = ? AND ${guard.when}`).bind(folder.id, ...guard.args),
      ];
  const since = foreign ? [outcome(n, folder.id, "skipped", "changed_since", null, foreign)] : [];
  return [outcome(n, folder.id, "applied", null, back, guard), ...change, ...since, outcome(n, folder.id, "skipped", "changed", null), renew()];
}

/** Make the answer and the plan that takes it back from the recorded outcomes, once; a racing finisher answers the same. */
async function finishPlan(d: Drive, p: Principal, row: PlanRow): Promise<BulkResult> {
  const { results } = await d.db.prepare("SELECT n, file_id, outcome, reason, undo FROM bulk_plan_item WHERE plan_id = ? ORDER BY n").bind(row.id).all<{ n: number; file_id: string; outcome: "applied" | "skipped"; reason: string | null; undo: string | null }>();
  // A copy is taken back by trashing the folder it made, which takes what is inside with it; what went inside
  // carries no undo of its own. What a copy applied is what it made, folders included.
  const applied = results.filter((r) => r.outcome === "applied");
  const undo = applied.filter((r) => r.undo !== null).map((r) => JSON.parse(r.undo!) as PlanItem);
  const made = row.op === "copy" ? (JSON.parse(row.items) as PlanItem[]) : null;
  const back = await storePlan(d, p, INVERSE[row.op], undo, DRIVE_BULK_UNDO_DAYS * 86_400_000, row.id);
  const result: BulkResult = {
    plan: row.id,
    op: row.op,
    applied: made ? applied.map((r) => made[r.n]!.copy!.id) : undo.map((u) => u.file),
    skipped: results.filter((r) => r.outcome === "skipped").map((r) => ({ file: r.file_id, reason: r.reason ?? "changed" })),
    undo: { plan: back.id, digest: back.digest, count: undo.length },
  };
  await d.db.batch([
    d.db.prepare("UPDATE bulk_plan SET result = ?, applied_at = ?, expires_at = max(expires_at, ?) WHERE id = ? AND result IS NULL").bind(JSON.stringify(result), d.now(), back.expiresAt, row.id),
    // The plan that takes it back exists only if this finisher's answer was the one kept.
    d.db
      .prepare("INSERT INTO bulk_plan (id, org_id, actor, op, items, count, digest, undoes, created_at, expires_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM bulk_plan WHERE id = ? AND result = ?)")
      .bind(back.id, p.orgId, actorKey(p), INVERSE[row.op], JSON.stringify(undo), undo.length, back.digest, row.id, d.now(), back.expiresAt, row.id, JSON.stringify(result)),
    // A copy named by the undo lives as long as the undo does, so the check that spares what was added stays possible.
    d.db
      .prepare("UPDATE bulk_plan SET expires_at = max(expires_at, ?) WHERE id IN (SELECT value FROM json_each(?)) AND op = 'copy' AND org_id = ? AND EXISTS (SELECT 1 FROM bulk_plan WHERE id = ? AND result = ?)")
      .bind(back.expiresAt, JSON.stringify([...new Set(undo.flatMap((u) => (u.copyOf ? [u.copyOf] : [])))]), p.orgId, row.id, JSON.stringify(result)),
  ]);
  const kept = await d.db.prepare("SELECT result FROM bulk_plan WHERE id = ?").bind(row.id).first<{ result: string | null }>();
  return kept?.result ? (JSON.parse(kept.result) as BulkResult) : result;
}

/** A plan its maker can read back: open, applied (with what it changed) or expired. What the gateway reads before an undo. */
export async function getBulkPlan(d: Drive, p: Principal, id: string): Promise<{ plan: string; op: PlanOp; count: number; state: "open" | "applied" | "expired"; expiresAt: string; applied: string[]; skipped: BulkResult["skipped"] }> {
  const row = /^bpl_[A-Za-z0-9]{16,40}$/.test(id) ? await d.db.prepare("SELECT * FROM bulk_plan WHERE id = ?").bind(id).first<PlanRow>() : null;
  if (!row || row.org_id !== p.orgId || row.actor !== actorKey(p) || !canRead(p)) throw new DriveError("not_found", "No such plan");
  const done = row.result ? (JSON.parse(row.result) as BulkResult) : null;
  const state = done ? "applied" : row.claimed_until === null && row.expires_at <= d.now() ? "expired" : "open";
  return { plan: row.id, op: row.op, count: row.count, state, expiresAt: iso(row.expires_at), applied: done?.applied ?? [], skipped: done?.skipped ?? [] };
}

// ---- copies (decision 20) ------------------------------------------------------

const COPY_PREFIX = "Copy of ";
/** A copy landing beside what it copies is named as one; anywhere else it keeps its name. */
const copyName = (name: string, beside: boolean) => (beside ? `${COPY_PREFIX}${name}`.slice(0, 255) : name);

/** Nothing new is written while the workspace is being deleted. */
const notDeletingSql = "NOT EXISTS (SELECT 1 FROM org_usage WHERE org_id = ? AND deleting = 1)";

/**
 * The statements that copy `src` as it stands at `revision` to a new file `id` with version `versionId`: one
 * transaction, written only while the source is live, clean and at that revision. The copy's version reads the
 * source's current object and counts none of its bytes (`counted = 0`): the object is stored once and counted
 * once, and if the source goes first, `forgetStmts` hands the count to the copy. Shares are never copied.
 */
export function copyStmts(d: Drive, src: FileRow, to: { id: string; versionId: string; kind: SpaceKind; ref: string; folderId: string | null; name: string }, actor: Actor, extra?: Guard): D1PreparedStatement[] {
  const now = d.now();
  const guard = `EXISTS (SELECT 1 FROM file s WHERE s.id = ? AND s.revision = ? AND s.trashed_at IS NULL AND s.scan = 'clean') AND ${notDeletingSql}${extra ? ` AND ${extra.when}` : ""}`;
  const args = [src.id, src.revision, src.org_id, ...(extra?.args ?? [])];
  const made: Guard = { when: "EXISTS (SELECT 1 FROM file WHERE id = ?)", args: [to.id] };
  return [
    d.db
      .prepare(
        `INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, thumbnail, created_by_type, created_by, created_at, updated_at)
         SELECT ?, org_id, ?, ?, ?, ?, 1, ?, media_type, bytes, sha256, scan, excerpt, thumbnail, ?, ?, ?, ? FROM file WHERE id = ? AND ${guard}`,
      )
      .bind(to.id, to.kind, to.ref, to.folderId, to.name, to.versionId, actor.type, actor.id, now, now, src.id, ...args),
    d.db
      .prepare(
        `INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at)
         SELECT ?, ?, v.org_id, 1, v.object_key, v.bytes, 0, v.sha256, v.media_type, v.scan, ?, ?, ? FROM file_version v
         WHERE v.id = (SELECT version_id FROM file WHERE id = ?) AND ${made.when}`,
      )
      .bind(to.versionId, to.id, actor.type, actor.id, now, src.id, ...made.args),
    eventStmt(d, src.org_id, DRIVE_EVENT_TYPES.fileCreated, driveUrn("file", to.id), { org: src.org_id, fileId: to.id, space: to.kind, by: evActor(actor), versionId: to.versionId, version: 1 }, to.versionId),
    auditStmt(d, src.org_id, actor, "file.copied", to.id, { from: src.id, version: to.versionId }, to.versionId),
  ];
}

/** The source of a copy: one `p` reads, live, clean, and in `p`'s own workspace, since a copy shares its bytes. */
function copyable(p: Principal, f: { org_id: string; trashed_at: number | null }, scan?: FileRow["scan"]): void {
  if (f.org_id !== p.orgId) throw new DriveError("invalid", "Copies stay in their workspace");
  if (f.trashed_at !== null) throw new DriveError("conflict", "That is in the trash");
  if (scan !== undefined && scan !== "clean") throw new DriveError("blocked", scan === "blocked" ? "This file was blocked by the scan" : "This file is still being scanned");
}

/**
 * Where a copy may land (decision 20, as amended). A person may copy anything they can read to anywhere they may
 * add to: putting what they can read where others can read it is theirs to choose, as it is when they download
 * and upload it. An agent or an app copies only within the space the source is in, so a machine never shows
 * anyone something its source's space did not already show them. Checked when a copy is made, planned and applied.
 */
function copyStays(p: Principal, from: { space_kind: SpaceKind; space_ref: string }, to: { kind: SpaceKind; ref: string }): void {
  if (p.kind !== "person" && (from.space_kind !== to.kind || from.space_ref !== to.ref)) throw new DriveError("copy_widens", "An agent or app copies only within the space it copies from");
}

/**
 * Copy a file into a folder or the top of a space `p` may add to, in the same workspace. A person needs only to
 * read the source; an agent or app also keeps the copy in the source's own space (`copyStays`).
 */
export async function copyFile(d: Drive, p: Principal, id: string, into: { drop?: import("@admetos/contracts").DropApproval; space?: DriveSpace; folderId: string | null; versionId?:string }): Promise<DriveFile> {
  const { file } = await fileFor(d, p, id, VIEWER);
  await enforce(d,p,file.org_id,id,["copy"]);
  if (into.versionId && file.version_id!==into.versionId) throw new DriveError("conflict","The selected version changed. Select it again.");
  copyable(p, file, file.scan);
  const place = await placeFor(d, p, into.space, into.folderId);
  copyStays(p, file, place);
  if (into.drop) {
    if(p.kind!=="person" || into.drop.sources || !into.versionId) throw new DriveError("invalid","Choose a current file");
    const review=await beginDrop(d,p,place,into.drop);
    const source=await sourceGuards(d,p,[{id,version:into.versionId}]);
    return copyInto(d,p,file,place,[...review.guards,...source]);
  }
  return copyInto(d, p, file, place);
}

/** Picker-only RPC. The web Worker has checked the installed app, its exact
 * HTTPS origin and drive:app grant, as the signed-in member. This operation
 * does not give the person read or edit access to any other app attachments. */
export async function attachFile(d: Drive, p: Principal, id: string, versionId: string, app: string): Promise<DriveFile> {
  if (p.kind !== "person" || !canWrite(p) || !/^[a-z][a-z0-9-]{1,39}$/.test(app)) throw new DriveError("forbidden", "Invalid recipient");
  const { file } = await fileFor(d, p, id, VIEWER);
  copyable(p, file, file.scan);
  await enforce(d,p,file.org_id,id,["copy","apps"],true);
  if (file.version_id !== versionId) throw new DriveError("conflict", "The selected version changed");
  return copyInto(d, p, file, { kind: "app", ref: app, folderId: null });
}

async function copyInto(d: Drive, p: Principal, file: FileRow, place: { kind: SpaceKind; ref: string; folderId: string | null }, guards:D1PreparedStatement[] = []) {
  const beside = place.kind === file.space_kind && place.ref === file.space_ref && place.folderId === file.folder_id;
  const to = { id: newId("fil"), versionId: newId("ver"), kind: place.kind, ref: place.ref, folderId: place.folderId, name: copyName(file.name, beside) };
  await d.db.batch([...guards,...copyStmts(d, file, to, actorOf(p))]).catch(e=>{
    if(String(e).includes("upload_target_unavailable"))throw new DriveError("conflict","Review the current source and destination again");
    throw budgetError(e);
  });
  const made = await fileRow(d, to.id);
  if (!made) throw new DriveError("conflict", "That file changed while it was copied; try again");
  await indexSaved(d, made.id, made.version_id);
  return fileView((await fileRow(d, made.id))!);
}

export interface CopyPlan {
  plan: string;
  digest: string;
  count: number;
  expiresAt: string;
  folders: number;
  files: number;
  /** Not copied: files blocked by the scan or still being scanned. */
  left: number;
}

/** A folder's live tree, breadth first, at most `max` nodes past which it refuses; names sorted within each folder. */
async function treeOf(d: Drive, root: FolderRow, max: number, what: string): Promise<{ folders: { row: FolderRow; depth: number }[]; files: FileRow[] }> {
  // Read one bounded snapshot. Two queries per directory exhausted D1's
  // per-invocation query budget on wide trees, including empty directories.
  const tree = `(WITH RECURSIVE branch(id,depth) AS (
      SELECT id,0 FROM folder WHERE id=?1 AND org_id=?2 AND trashed_at IS NULL
      UNION ALL SELECT f.id,b.depth+1 FROM folder f JOIN branch b ON f.parent_id=b.id
        WHERE f.org_id=?2 AND f.trashed_at IS NULL LIMIT ?3
    ) SELECT * FROM branch) b`;
  const args = [root.id, root.org_id, max + 1];
  const result = await d.db.batch([
    d.db.prepare(`SELECT f.*,b.depth AS tree_depth FROM ${tree} JOIN folder f ON f.id=b.id
      ORDER BY b.depth,f.name,f.id LIMIT ?3`).bind(...args),
    d.db.prepare(`SELECT f.* FROM ${tree} JOIN file f ON f.folder_id=b.id
      WHERE f.org_id=?2 AND f.trashed_at IS NULL ORDER BY b.depth,b.id,f.name,f.id LIMIT ?3`).bind(...args),
  ]);
  const rows = result[0]!.results as unknown as (FolderRow & { tree_depth: number })[];
  const files = result[1]!.results as unknown as FileRow[];
  if (!rows.length) throw new DriveError("not_found", "The folder is unavailable");
  if (rows.length + files.length > max) throw new DriveError("too_large", `${what} holds at most ${max} files and folders`);
  const folders = rows.map(row => ({ row, depth: row.tree_depth }));
  return { folders, files };
}

/**
 * Plan copying a folder with everything in it (decision 20). Nothing changes: the answer is a plan, as
 * `planBulk` makes, that `applyBulkPlan` applies exactly as planned: a folder for each folder, a copy of each
 * clean file, each made only while what it copies is as it was planned. Files the scan blocked or has not
 * finished are left out and counted. Bounded by DRIVE_COPY_MAX_ITEMS nodes, the folder itself included.
 */
export async function planCopy(d: Drive, p: Principal, input: { folderId: string; into: { drop?: import("@admetos/contracts").DropApproval; space?: DriveSpace; folderId: string | null } }): Promise<CopyPlan> {
  const { folder } = await folderFor(d, p, input.folderId, VIEWER);
  copyable(p, folder);
  const place = await placeFor(d, p, input.into.space, input.into.folderId);
  copyStays(p, folder, place);
  const drop = input.into.drop;
  if (drop) {
    if (drop.sources || drop.root !== place.folderId) throw new DriveError("invalid", "Review this folder destination");
    await beginDrop(d,p,place,drop);
  }
  const above = await ancestors(d, place.folderId);
  if (above.some((f) => f.id === folder.id)) throw new DriveError("invalid", "A folder cannot be copied into itself");
  const tree = await treeOf(d, folder, DRIVE_COPY_MAX_ITEMS, "A copy");
  await enforceTree(d,p,folder.org_id,[...tree.folders.map(f=>f.row.id),...tree.files.map(f=>f.id)],["copy"]);
  const deepest = Math.max(...tree.folders.map((f) => f.depth));
  if (above.length + deepest + 1 >= DRIVE_MAX_DEPTH) throw new DriveError("invalid", "Folders nest at most 32 deep");
  const space = { kind: place.kind, ref: place.ref };
  const made = new Map<string, string>();
  const items: PlanItem[] = [];
  for (const { row } of tree.folders) {
    const id = newId("fld");
    const top = row.id === folder.id;
    made.set(row.id, id);
    const beside = top && place.kind === folder.space_kind && place.ref === folder.space_ref && place.folderId === folder.parent_id;
    items.push({ ...(top && drop ? {drop}:{}), file: row.id, to: top ? place.folderId : made.get(row.parent_id!)!, state: { folderId: row.parent_id, revision: 0, trashed: false }, copy: { id, kind: "folder", name: copyName(row.name, beside), space } });
  }
  let left = 0;
  for (const f of tree.files) {
    if (f.scan !== "clean") {
      left++;
      continue;
    }
    items.push({ file: f.id, to: made.get(f.folder_id!)!, state: stateOf(f), copy: { id: newId("fil"), kind: "file", name: f.name, space } });
  }
  const stored = await storePlan(d, p, "copy", items, DRIVE_BULK_PLAN_SECONDS * 1000, null);
  await stored.stmt.run();
  return { plan: stored.id, digest: stored.digest, count: items.length, expiresAt: iso(stored.expiresAt), folders: tree.folders.length, files: tree.files.length - left, left };
}

/**
 * Apply a copy plan, item by item in plan order (a folder before what goes in it), each checked again: the
 * source still read by `p`, live and (a file) at its planned revision and clean; the destination still one `p`
 * may add to, in the planned space. Each copy commits with its outcome; anything else is skipped and reported,
 * and what goes inside a folder that was skipped is skipped with it.
 */
async function applyCopyPlan(d: Drive, p: Principal, row: PlanRow, items: PlanItem[]): Promise<BulkResult> {
  const actor = actorOf(p);
  const done = new Set((await d.db.prepare("SELECT n FROM bulk_plan_item WHERE plan_id = ?").bind(row.id).all<{ n: number }>()).results.map((r) => r.n));
  const outcome = (n: number, source: string, what: "applied" | "skipped", reason: string | null, undo: PlanItem | null, guard?: Guard) =>
    d.db
      .prepare(`INSERT OR IGNORE INTO bulk_plan_item (plan_id, n, file_id, outcome, reason, undo) SELECT ?, ?, ?, ?, ?, ?${guard ? ` WHERE ${guard.when}` : ""}`)
      .bind(row.id, n, source, what, reason, undo ? JSON.stringify(undo) : null, ...(guard?.args ?? []));
  const renew = () => d.db.prepare("UPDATE bulk_plan SET claimed_until = ? WHERE id = ? AND result IS NULL").bind(d.now() + BULK_LEASE_MS, row.id);
  // What lands in a folder this plan makes is taken back with that folder; only what lands elsewhere carries an undo.
  const drop = items[0]?.drop;
  const making = new Set(items.flatMap((i) => (i.copy?.kind === "folder" ? [i.copy.id] : [])));
  const undoOf = (item: PlanItem, place: { folderId: string | null }): PlanItem | null =>
    item.to !== null && making.has(item.to) ? null : { file: item.copy!.id, to: place.folderId, state: { folderId: place.folderId, revision: 0, trashed: false }, ...(item.copy!.kind === "folder" ? { copyOf: row.id } : {}) };
  for (const [n, item] of items.entries()) {
    if (done.has(n) || !item.copy) continue;
    const c = item.copy;
    try {
      await enforce(d,p,p.orgId,item.file,["copy"]);
      const place = await placeFor(d, p, item.to === null ? spaceOf(c.space.kind, c.space.ref) : undefined, item.to);
      if (place.kind !== c.space.kind || place.ref !== c.space.ref) throw new DriveError("invalid", "moved");
      // Recheck every child. A new grant on a partially copied branch
      // must not make the remaining contents visible to new readers.
      const access = drop ? await beginDrop(d,p,place,drop) : undefined;
      const guards = access?.guards ?? [];
      const made: Guard = { when: "EXISTS (SELECT 1 FROM file WHERE id = ?) OR EXISTS (SELECT 1 FROM folder WHERE id = ?)", args: [c.id, c.id] };
      if (c.kind === "folder") {
        const { folder } = await folderFor(d, p, item.file, VIEWER);
        copyable(p, folder);
        copyStays(p, folder, place);
        await d.db.batch([
          ...guards,
          d.db
            .prepare(`INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at, drop_batch) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM folder WHERE id = ? AND trashed_at IS NULL) AND ${notDeletingSql}`)
            .bind(c.id, p.orgId, place.kind, place.ref, place.folderId, c.name, actor.type, actor.id, d.now(), access?.batch ?? null, folder.id, p.orgId),
          eventStmt(d, p.orgId, DRIVE_EVENT_TYPES.folderCreated, driveUrn("folder", c.id), { org: p.orgId, folderId: c.id, space: place.kind, by: evActor(actor) }, made),
          auditStmt(d, p.orgId, actor, "folder.copied", c.id, { from: folder.id, plan: row.id }, made),
          outcome(n, item.file, "applied", null, undoOf(item, place), made),
          outcome(n, item.file, "skipped", "changed", null),
          renew(),
        ]);
        continue;
      }
      const { file } = await fileFor(d, p, item.file, VIEWER);
      copyable(p, file, file.scan);
      copyStays(p, file, place);
      if (file.revision !== item.state.revision) throw new DriveError("conflict", "changed");
      const versionId = newId("ver");
      await d.db.batch([
        ...guards,
        ...copyStmts(d, { ...file, revision: item.state.revision }, { id: c.id, versionId, kind: place.kind, ref: place.ref, folderId: place.folderId, name: c.name }, actor),
        outcome(n, item.file, "applied", null, undoOf(item, place), made),
        outcome(n, item.file, "skipped", "changed", null),
        renew(),
      ]).catch(e=>{throw budgetError(e)});
      if (await fileRow(d, c.id)) await indexSaved(d, c.id,versionId);
    } catch (err) {
      if (String(err).includes("upload_target_unavailable")) err = new DriveError("conflict", "changed");
      if (!(err instanceof DriveError)) throw err;
      await d.db.batch([outcome(n, item.file, "skipped", err.message === "changed" || err.message === "moved" ? "changed" : err.code, null), renew()]);
    }
  }
  return finishPlan(d, p, row);
}

// ---- folder downloads (decision 21) ----------------------------------------------

/** What a folder's zip leaves out is named in a note inside it, so the archive says so itself. */
export const ZIP_NOTE = "Left out.txt";
const ZIP_NOTE_TEXT = "These files were not added because the scan blocked them, has not finished, or they changed:\n";

/** `name`, or `name (2).ext` and on, so no two entries of one folder share a path. */
function uniquePath(taken: Set<string>, dir: string, name: string): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let path = `${dir}${name}`;
  for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${dir}${stem} (${n})${ext}`;
  taken.add(path.toLowerCase());
  return path;
}

export async function archiveTree(d:Drive,p:Principal,id:string,max:number) {
  const {folder}=await folderFor(d,p,id,VIEWER);
  if(folder.org_id!==p.orgId || folder.trashed_at!==null)throw new DriveError("not_found","Folder unavailable");
  return treeOf(d,folder,max,"A prepared download");
}

/** Unlike a public link, a multi-selection never creates a bearer ticket.
 * Authorize every file before streaming, pin each version, and skip anything
 * that changes or becomes unavailable by the time its turn comes. */
export async function streamSelection(d: Drive, p: Principal, files: string[]): Promise<Response> {
  if (!files.length || files.length > DRIVE_BULK_MAX_ITEMS) throw new DriveError("invalid", "Invalid selection size");
  const ids = [...new Set(files)];
  const taken = new Set([ZIP_NOTE.toLowerCase()]);
  const left: string[] = [];
  const entries: { path: string; open: () => Promise<ReadableStream<Uint8Array> | null> }[] = [];
  const added = new Set<string>();
  let total = 0;
  const include = (id: string) => {
    if (added.has(id)) return false;
    // Every streamed file gets a second, live permissions check. Keep the
    // combined selection bounded, including nested and empty directories.
    if (added.size >= DRIVE_BULK_MAX_ITEMS) throw new DriveError("too_large", "Choose up to 100 files and folders including their contents");
    added.add(id);
    return true;
  };
  const addFile = (file: FileRow, dir: string) => {
    if (!include(file.id)) return;
    const path = uniquePath(taken, dir, file.name);
    if (file.scan !== "clean") { left.push(path); return; }
    servable(p, file);
    total += file.bytes;
    if (total > DRIVE_ZIP.maxBytes) throw new DriveError("too_large", "Choose fewer files");
    entries.push({
      path,
      open: async () => {
        try {
          const { file: current } = await fileFor(d, p, file.id, VIEWER);
          await enforce(d,p,file.org_id,file.id,["download"]);
          if (current.trashed_at !== null || current.version_id !== file.version_id || current.scan !== "clean") return null;
          const v = await d.db.prepare("SELECT object_key FROM file_version WHERE id=? AND file_id=? AND scan='clean'")
            .bind(file.version_id, file.id).first<{ object_key: string }>();
          return v ? (await d.blobs.get(v.object_key))?.body ?? null : null;
        } catch (err) {
          if (err instanceof DriveError) return null;
          throw err;
        }
      }
    });
  };
  // Prefer the folder path when its file was also selected separately.
  const trees = [];
  for (const id of ids.filter(id => id.startsWith("fld_"))) {
    const { folder } = await folderFor(d, p, id, VIEWER);
    if (folder.trashed_at !== null) throw new DriveError("not_found", "Folder unavailable");
    trees.push(await treeOf(d, folder, DRIVE_BULK_MAX_ITEMS, "A combined selection"));
  }
  // If both an ancestor and its descendant are selected, visit the ancestor first.
  trees.sort((a, b) => b.folders.length - a.folders.length);
  for (const tree of trees) {
    if (added.has(tree.folders[0]!.row.id)) continue;
    const dirs = new Map<string, string>();
    for (const { row } of tree.folders) {
      if (!include(row.id)) continue;
      const path = uniquePath(taken, dirs.get(row.parent_id ?? "") ?? "", row.name) + "/";
      dirs.set(row.id, path);
      entries.push({ path, open: async () => new Blob([]).stream() });
    }
    for (const f of tree.files) addFile(f, dirs.get(f.folder_id!)!);
  }
  for (const id of ids.filter(id => !id.startsWith("fld_") && !added.has(id))) {
    const { file } = await fileFor(d, p, id, VIEWER);
    if (file.trashed_at !== null || file.scan !== "clean") throw new DriveError("not_found", "File unavailable");
    addFile(file, "");
  }
  await enforceTree(d,p,p.orgId,[...added],["download"]);
  entries.push({ path: ZIP_NOTE, open: async () => left.length ? new Blob([ZIP_NOTE_TEXT, left.join("\n")]).stream() : null });
  return new Response(zipStream(entries, d.now(), (path) => path !== ZIP_NOTE && left.push(path)), {
headers: {
      "cache-control": "private, no-store", "content-type": "application/zip",
      "content-disposition": 'attachment; filename="Files.zip"', "x-content-type-options": "nosniff",
    }
});
}

/**
 * A URL that downloads a folder, with everything live in it, as one zip, for five minutes (as `signedUrl`).
 * Holds the files `p` may read as they are now, each by its current version; a file the scan blocked or has
 * not cleared is left out and named in a note inside the archive. Bounded by DRIVE_ZIP: past it, refused.
 */
export async function zipUrl(d: Drive, p: Principal, folderId: string): Promise<{ url: string; expiresAt: string; files: number; left: number }> {
  const { folder } = await folderFor(d, p, folderId, VIEWER);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
  if(folder.limited_id)throw new DriveError("forbidden","Download this folder through Files while signed in");
  const tree = await treeOf(d, folder, DRIVE_ZIP.maxFiles + 1000, "A download");
  await enforceTree(d,p,folder.org_id,[...tree.folders.map(f=>f.row.id),...tree.files.map(f=>f.id)],["download","external"],true);
  if (tree.files.length > DRIVE_ZIP.maxFiles) throw new DriveError("too_large", `A download holds at most ${DRIVE_ZIP.maxFiles} files`);
  if (tree.files.reduce((n, f) => n + f.bytes, 0) > DRIVE_ZIP.maxBytes) throw new DriveError("too_large", "A download holds at most 2 GB");
  const dirs = new Map<string, string>([[folder.id, ""]]);
  // The note is named first, so a file of the same name at the top is the one renamed.
  const taken = new Set<string>([ZIP_NOTE.toLowerCase()]);
  for (const { row } of tree.folders.slice(1)) dirs.set(row.id, `${uniquePath(taken, dirs.get(row.parent_id!)!, row.name)}/`);
  const items: { file: string; version: string; path: string; epoch?:string }[] = [];
  const left: string[] = [];
  for (const f of tree.files) {
    const path = uniquePath(taken, dirs.get(f.folder_id!)!, f.name);
    try {
      servable(p, f);
      if (f.scan !== "clean") throw new DriveError("blocked", "pending");
      items.push({ file: f.id, version: f.version_id, path,...(f.delivery_epoch?{epoch:f.delivery_epoch}:{}) });
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
      left.push(path);
    }
  }
  const id = newId("zip");
  const exp = Math.floor(d.now() / 1000) + DRIVE_SIGNED_URL_SECONDS;
  await d.db
    .prepare("INSERT INTO zip_ticket (id, org_id, folder_id, name, items, left_out, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, folder.org_id, folder.id, folder.name, JSON.stringify(items), JSON.stringify(left), d.now(), exp * 1000)
    .run();
  const sig = await hmacSha256Hex(d.urlSecret, `zip.${id}.${exp}`);
  return { url: `${d.publicUrl}/z/${id}?exp=${exp}&sig=${sig}`, expiresAt: iso(exp * 1000), files: items.length, left: left.length };
}

/**
 * The zip a `zipUrl` URL names, streamed. Each file is served as its listed version only while that version
 * is still the file's, live and clean, as a signed file URL is; anything else joins the note.
 */
export async function readZip(d: Drive, id: string, exp: number, sig: string): Promise<{ name: string; body: ReadableStream<Uint8Array> }> {
  const want = await hmacSha256Hex(d.urlSecret, `zip.${id}.${exp}`);
  if (!constantTimeEqual(want, sig) || exp * 1000 < d.now()) throw new DriveError("not_found", "This link has expired");
  const t = await d.db.prepare("SELECT * FROM zip_ticket WHERE id = ?").bind(id).first<{ name: string; items: string; left_out: string }>();
  if (!t) throw new DriveError("not_found", "This link has expired");
  const left = JSON.parse(t.left_out) as string[];
  const entries = (JSON.parse(t.items) as { file: string; version: string; path: string; epoch?:string }[]).map((it) => ({
    path: it.path,
    open: async () => {
      const f = await fileRow(d, it.file);
      if (!f || f.trashed_at !== null || f.scan !== "clean" || f.version_id !== it.version || (f.delivery_epoch??undefined)!==it.epoch) return null;
      if((await restricted(d,null,f.org_id,[it.file],["download","external"])).size)return null;
      const v = await d.db.prepare("SELECT object_key, scan FROM file_version WHERE id = ? AND file_id = ?").bind(it.version, it.file).first<{ object_key: string; scan: string }>();
      if (!v || v.scan !== "clean") return null;
      return (await d.blobs.get(v.object_key))?.body ?? null;
    },
  }));
  const note = {
    path: ZIP_NOTE,
    open: async () => (left.length ? new Blob([ZIP_NOTE_TEXT + left.map((l) => `${l}\n`).join("")]).stream() : null),
  };
  return { name: t.name, body: zipStream([...entries, note], d.now(), (path) => path !== ZIP_NOTE && left.push(path)) };
}

// ---- before deleting forever (decision 22) ------------------------------------------

/** What `purge` would answer as `lastCopy`, asked first so a person is warned before the last copy goes. Changes nothing. */
export async function purgeCheck(d: Drive, p: Principal, id: string): Promise<{ lastCopy: boolean }> {
  if (p.kind === "agent") throw new DriveError("forbidden", "Only people empty the trash");
  const { file } = await fileFor(d, p, id, KEEPER);
  if (file.trashed_at === null) throw new DriveError("conflict", "Move it to the trash first");
  return { lastCopy: !(await sameBytesVisible(d, p, file)) };
}

/** Separate independently trashed descendants from a queued parent.
 * Called in the same transaction that marks a deletion final. */
export function detachDeleted(d:Drive,org:string,batch:string){
  return [
    ...(["file", "folder"] as const).map(kind => {
      const parent = kind === "file" ? "folder_id" : "parent_id";
      return d.db.prepare(`UPDATE ${kind} SET ${parent}=NULL${kind === "file" ? ",revision=revision+1" : ""}
        WHERE org_id=?1 AND trashed_at IS NOT NULL AND trashed_via IS NULL
        AND ${parent} IN (SELECT target_id FROM file_deletion WHERE batch_id=?2)
        AND id NOT IN (SELECT target_id FROM file_deletion WHERE batch_id=?2)`).bind(org, batch);
    }),
    d.db.prepare("DELETE FROM share WHERE target_id IN (SELECT target_id FROM file_deletion WHERE batch_id=?)").bind(batch),
  ];
}

/** Confirmed selection from one trash view. Match each root's exact trash
 * date and mark only the items trashed with that root. Independent trash
 * entries keep their own retention window even when a parent is removed. */
export async function deleteTrash(d: Drive, p: Principal, items: { id: string; trashedAt: string }[]) {
  if (p.kind !== "person" || !canWrite(p)) throw new DriveError("forbidden", "Only people empty the trash");
  if (!items.length || items.length > 100 || new Set(items.map(i => i.id)).size !== items.length) throw new DriveError("invalid", "Choose up to 100 different items");
  const roots: { id: string; at: number }[] = [];
  for (const item of items) {
    const node = item.id.startsWith("fld_") ? (await folderFor(d, p, item.id, KEEPER)).folder : (await fileFor(d, p, item.id, KEEPER)).file;
    if (node.org_id !== p.orgId || node.trashed_at === null || node.trashed_via !== null || iso(node.trashed_at) !== item.trashedAt)
      throw new DriveError("conflict", "The trash changed. Refresh before deleting.");
    roots.push({ id: node.id, at: node.trashed_at });
  }
  const batch = newId("del");
  const now = d.now();
  const statements = [
    d.db.prepare(`WITH requested AS (
      SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.at') AS stamp FROM json_each(?1)
    ), roots(id) AS (
      SELECT f.id FROM file f JOIN requested r ON r.id=f.id
        WHERE f.org_id=?2 AND f.trashed_at=r.stamp AND f.trashed_via IS NULL
      UNION ALL
      SELECT f.id FROM folder f JOIN requested r ON r.id=f.id
        WHERE f.org_id=?2 AND f.trashed_at=r.stamp AND f.trashed_via IS NULL
    ), affected(id) AS (
      SELECT id FROM roots
      UNION ALL SELECT id FROM file WHERE org_id=?2 AND trashed_at IS NOT NULL AND trashed_via IN (SELECT id FROM roots)
      UNION ALL SELECT id FROM folder WHERE org_id=?2 AND trashed_at IS NOT NULL AND trashed_via IN (SELECT id FROM roots)
    )
    INSERT INTO file_deletion(target_id,batch_id,org_id,user_id,requested_at)
    SELECT id,?3,?2,?4,?5 FROM affected WHERE (SELECT COUNT(*) FROM roots)=(SELECT COUNT(*) FROM requested)
      AND NOT EXISTS (SELECT 1 FROM roots JOIN file_deletion q ON q.target_id=roots.id)`)
      .bind(JSON.stringify(roots), p.orgId, batch, p.userId, now),
    ...detachDeleted(d,p.orgId,batch),
    d.db.prepare("SELECT count(*) AS n FROM file_deletion WHERE batch_id=?").bind(batch),
  ];
  const result = await d.db.batch<{ n: number }>(statements).catch(holdConflict);
  const total = Number(result.at(-1)?.results[0]?.n ?? 0);
  if (!total) throw new DriveError("conflict", "The trash changed. Refresh before deleting.");
  // A close or interrupted request cannot lose the work: sweep continues it.
  try {
    await drainDeletions(d, batch);
    const pending = await d.db.prepare("SELECT 1 AS x FROM file_deletion WHERE batch_id=? LIMIT 1").bind(batch).first();
    return { items: total, pending: !!pending };
  } catch {
    // The user cannot undo a committed deletion. Report its actual state and
    // let the durable queues finish D1, R2 and index cleanup on the next run.
    return { items: total, pending: true };
  }
}

/** Bounded per invocation, including when a single folder holds thousands of
 * versions. Folder foreign keys are respected by removing empty leaves first. */
export async function drainDeletions(d: Drive, batch?: string, continuing=false): Promise<number> {
  const initial=!!batch&&!continuing;
  const page=await takeFiles(d,batch,initial?12:128);
  await releaseObjects(d,page.objects);
  for(const [org,ids] of page.ids)await removeSearch(d,org,ids);
  for(let layer=0;layer<8;layer++){
    if(!await takeFolders(d,batch,initial?24:128))break;
  }
  return page.removed;
}

/** Retry external cleanup without retaining content or filenames in the queue. */
async function drainCleanup(d: Drive) {
  const rows = await d.db.prepare("SELECT kind,ref,org_id FROM file_cleanup LIMIT 100").all<{ kind: string; ref: string; org_id: string }>();
  const objects = rows.results.filter(r => r.kind === "object").map(r => r.ref);
  if (objects.length) await releaseObjects(d, objects);
  const indexes = new Map<string, string[]>();
  for (const row of rows.results) if (row.kind === "index") {
    const group = indexes.get(row.org_id) ?? [];
    group.push(row.ref); indexes.set(row.org_id, group);
  }
  for (const [org, ids] of indexes) await removeSearch(d, org, ids);
}

async function removeSearch(d: Drive, org: string, ids: string[]) {
  await d.text.remove(ids);
  if (d.semantic) await d.semantic.remove(org, ids);
  await d.db.prepare("DELETE FROM file_cleanup WHERE kind='index' AND org_id=? AND ref IN (SELECT value FROM json_each(?))").bind(org, JSON.stringify(ids)).run();
}

// ---- the cron ----------------------------------------------------------------

/** Abort expired uploads, finish ones left completing, purge expired trash and deleted workspaces. Bounded per run. */
export async function sweep(d: Drive): Promise<{ aborted: number; finished: number; purged: number; previews: number }> {
  const now = d.now();
  await d.db.batch([
    d.db.prepare(`UPDATE file_invitation SET state='declined',updated_at=?1 WHERE id IN
     (SELECT id FROM file_invitation WHERE state='pending' AND spam_at IS NOT NULL
       AND min(expires_at, spam_at+2592000000)<=?1 LIMIT 250)`).bind(now),
    // Each request can own at most 1,000 small receipts. Expiry also
    // bounds history after a link was withdrawn before its end date.
    d.db.prepare("DELETE FROM files_intake WHERE id IN (SELECT id FROM files_intake WHERE expires_at<=? ORDER BY expires_at LIMIT 10)").bind(now-30*86400000),
    d.db.prepare("DELETE FROM files_archive_part WHERE rowid IN (SELECT rowid FROM files_archive_part WHERE expires_at<=? LIMIT 500)").bind(now),
    d.db.prepare("DELETE FROM files_selection WHERE id IN (SELECT id FROM files_selection WHERE expires<=? LIMIT 30)").bind(now),
    d.db.prepare(`DELETE FROM files_trash_job WHERE id IN (SELECT id FROM files_trash_job t
      WHERE expires<=? AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE batch_id=t.id)
      ORDER BY expires LIMIT 10)`).bind(now),
    d.db.prepare("DELETE FROM files_rewind WHERE id IN (SELECT id FROM files_rewind WHERE expires_at<=? LIMIT 200)").bind(now),
    // Byte-days continue when no one uploads. Fill only today's record
    // from live usage, never infer a peak for a day missed in the past.
    d.db.prepare(`INSERT OR IGNORE INTO storage_day(org_id,day,peak_bytes,statement_version)
     SELECT org_id,?1,used_bytes,1 FROM org_usage u WHERE used_bytes>0 AND deleting=0
      AND NOT EXISTS(SELECT 1 FROM storage_day s WHERE s.org_id=u.org_id AND s.day=?1)
     LIMIT 1000`).bind(utcDay(now)),
    d.db.prepare("DELETE FROM files_draft WHERE id IN (SELECT id FROM files_draft WHERE expires_at<=? LIMIT 100)").bind(now),
    d.db.prepare("DELETE FROM files_draft_stage WHERE object_key IN (SELECT object_key FROM files_draft_stage WHERE expires_at<=? LIMIT 100)").bind(now),
    d.db.prepare("DELETE FROM files_rendition WHERE rowid IN (SELECT rowid FROM files_rendition WHERE expires_at<=? LIMIT 100)").bind(now),
    d.db.prepare("DELETE FROM files_play WHERE rowid IN (SELECT rowid FROM files_play WHERE expires<=? LIMIT 2500)").bind(now),
    d.db.prepare("DELETE FROM files_capacity_request WHERE id IN (SELECT id FROM files_capacity_request WHERE expires<=? ORDER BY expires LIMIT 100)").bind(now-30*86400_000),
    d.db.prepare("DELETE FROM files_throttle WHERE rowid IN (SELECT rowid FROM files_throttle WHERE window<? LIMIT 500)").bind(Math.floor(now/3600000)-1),
    d.db.prepare("DELETE FROM files_visitor WHERE invitation IN (SELECT invitation FROM files_visitor WHERE expires<=? ORDER BY expires LIMIT 200)").bind(now),
    d.db.prepare("DELETE FROM files_tree_batch WHERE id IN (SELECT id FROM files_tree_batch WHERE expires<=? ORDER BY expires LIMIT 20)").bind(now),
    d.db.prepare("DELETE FROM files_account_copy WHERE id IN (SELECT id FROM files_account_copy WHERE expires<=? ORDER BY expires LIMIT 100)").bind(now),
    d.db.prepare("DELETE FROM files_sync_pair WHERE id IN (SELECT id FROM files_sync_pair WHERE updated<=? ORDER BY updated LIMIT 10)").bind(now-90*86400000),
    d.db.prepare("DELETE FROM files_session_grant WHERE rowid IN (SELECT rowid FROM files_session_grant WHERE expires<=? LIMIT 500)").bind(now),
    d.db.prepare("DELETE FROM files_desktop WHERE id IN (SELECT id FROM files_desktop WHERE expires<=? ORDER BY expires LIMIT 500)").bind(now),
    d.db.prepare("DELETE FROM files_position WHERE rowid IN (SELECT rowid FROM files_position WHERE updated_at<=? LIMIT 1000)").bind(now-90*86400000),
    d.db.prepare("DELETE FROM files_record WHERE id IN (SELECT id FROM files_record WHERE due_at<=? AND (kind='read' OR state<>'completed') LIMIT 100)").bind(now-180*86400000),
  ]);
  const out = { aborted: 0, finished: 0, purged: 0, previews: 0 };
  await sweepHolds(d,pruneVersions);
  await expireChecks(d);
  const expiredVersions=await d.db.prepare(`SELECT id,file_id,org_id,created_by_type FROM file_version
    WHERE retain_until<=? OR undo_until<=? LIMIT 24`).bind(now,now).all<{id:string;file_id:string;org_id:string;created_by_type:string}>();
  for(const v of expiredVersions.results){
    await d.db.batch([
      d.db.prepare("UPDATE file_version SET undo_until=NULL WHERE id=? AND undo_until<=?").bind(v.id,now),
      d.db.prepare(`UPDATE file_version SET retained_by=NULL,retained_at=NULL,retain_reason=NULL,retain_until=NULL
        WHERE id=? AND retain_until<=? AND retained_for IS NULL
        AND NOT EXISTS(SELECT 1 FROM files_record WHERE version_id=file_version.id AND kind='signature' AND state='completed')
        AND NOT EXISTS(SELECT 1 FROM files_approval a WHERE a.version_id=file_version.id AND
          (a.state='approved' OR (a.state='pending' AND a.due_at>?)))`).bind(v.id,now,now),
      auditStmt(d,v.org_id,{type:"system",id:DRIVE_APP},"version.expired",v.file_id,{version:v.id},{when:"changes()=1",args:[]}),
      d.db.prepare("UPDATE file_version SET retain_until=NULL WHERE id=? AND retain_until<=?").bind(v.id,now)
    ]);
    await pruneVersions(d,v.file_id,v.created_by_type==="link");
  }
  await endTrashedEditLinks(d, null, { type: "system", id: DRIVE_APP });
  await d.db.prepare("DELETE FROM files_app_receipt WHERE id IN(SELECT id FROM files_app_receipt WHERE expires_at<=? LIMIT 500)").bind(now).run();
  await d.db.prepare("DELETE FROM files_template_start WHERE id IN(SELECT id FROM files_template_start WHERE expires_at<=? LIMIT 500)").bind(d.now()).run();
  await d.db.prepare("UPDATE files_app_grant SET revoked_at=? WHERE id IN (SELECT id FROM files_app_grant WHERE revoked_at IS NULL AND expires_at<=? LIMIT 250)").bind(now,now).run();
  const { results: expired } = await d.db.prepare("SELECT * FROM upload WHERE status = 'open' AND expires_at <= ? LIMIT 100").bind(now).all<UploadRow>();
  for (const u of expired) {
    await abort(d, u);
    out.aborted++;
  }
  // A held personal upload needs a deliberate retry. Do not publish it
  // automatically or let it starve interrupted completions in this batch.
  const { results: stuck } = await d.db.prepare(`SELECT * FROM upload WHERE status='completing'
    AND completing_at<=? AND NOT (${heldWeb} AND expires_at>?) LIMIT 20`).bind(now - STRANDED_MS, now).all<UploadRow>();
  for (const u of stuck) {
    if (!(await claimStranded(d, u))) continue;
    const { results: parts } = await d.db.prepare("SELECT n, etag, sha256 FROM upload_part WHERE upload_id = ? ORDER BY n").bind(u.id).all<{ n: number; etag: string; sha256: string }>();
    if ((await fileRow(d, u.file_id))?.version_id === u.version_id) await d.db.prepare("UPDATE upload SET status = 'completed' WHERE id = ?").bind(u.id).run();
    // Finished only while its uploader may still write there (a file request's, while its request stands), as on completion; otherwise it gives back what it held.
    else if ((u.scan_wait && u.expires_at<=now) || !(await mayFinish(d, u))) await abort(d, u, "completing");
    else {
      try {
        await finish(d, u, parts, u.by_type === "link" ? "retain" : "reject", "recovery");
      } catch (err) {
        if(err instanceof PendingScan)continue;
        // These terminal outcomes have already cleaned up the upload.
        if (!(err instanceof DriveError && (err.code === "blocked" || err.code === "conflict"))) throw err;
      }
    }
    out.finished++;
  }
  const abandoned = await d.db.prepare("SELECT * FROM upload WHERE status='aborted' AND store_upload_id IS NOT NULL LIMIT 20").all<UploadRow>();
  for (const u of abandoned.results) await releaseMultipart(d, u);
  await drainCleanup(d);
  for(let page=0;page<3;page++){
    const count=await drainDeletions(d);
    out.purged+=count;
    if(count<128)break;
  }
  const { results: old } = await d.db
    .prepare("SELECT * FROM file WHERE ((trashed_at IS NOT NULL AND trashed_at <= ? AND NOT EXISTS (SELECT 1 FROM files_hold_item WHERE file_id=file.id)) OR org_id IN (SELECT org_id FROM org_usage WHERE deleting = 1)) AND id NOT IN (SELECT target_id FROM file_deletion) LIMIT 60")
    .bind(now - DRIVE_TRASH_DAYS * 86_400_000)
    .all<FileRow>();
  const deleting = new Set((await d.db.prepare("SELECT org_id FROM org_usage WHERE deleting = 1").all<{ org_id: string }>()).results.map((r) => r.org_id));
  for (const f of old) {
    try {
      await purgeFile(d, f, { type: "system", id: DRIVE_APP }, deleting.has(f.org_id) ? "organization_deleted" : "trash_expired");
      out.purged++;
    } catch (err) {
      // A restore, rename, or another sweep won. Re-read any new state next time.
      if (!(err instanceof DriveError && (err.code === "conflict"||err.code==="preserved"))) throw err;
    }
  }
  // Empty folders of a deleted workspace, and folders past the trash window with nothing left in them (leaves first, one level a run).
  // Each with a `folder.deleted` row naming its space, as a purged file's, so activity can tell whose it was.
  const empty = "NOT EXISTS (SELECT 1 FROM file WHERE folder_id = folder.id) AND NOT EXISTS (SELECT 1 FROM folder c WHERE c.parent_id = folder.id)";
  const eligible = "folder.id NOT IN (SELECT target_id FROM file_deletion) AND (folder.org_id IN (SELECT org_id FROM org_usage WHERE deleting = 1) OR (folder.trashed_at IS NOT NULL AND folder.trashed_at <= ?))";
  const cutoff = now - DRIVE_TRASH_DAYS * 86_400_000;
  const { results: gone } = await d.db
    .prepare(`SELECT id, org_id, space_kind, space_ref FROM folder WHERE ${eligible} AND ${empty} LIMIT 200`)
    .bind(cutoff)
    .all<{ id: string; org_id: string; space_kind: SpaceKind; space_ref: string }>();
  if (gone.length) {
    const system: Actor = { type: "system", id: DRIVE_APP };
    await d.db.batch(
      gone.flatMap((f) => {
        // Still eligible, not only still empty: a restore that lands after the select above keeps its folder.
        const still: Guard = { when: `EXISTS (SELECT 1 FROM folder WHERE id = ? AND ${eligible} AND ${empty})`, args: [f.id, cutoff] };
        return [
          auditStmt(d, f.org_id, system, "folder.deleted", f.id, { reason: deleting.has(f.org_id) ? "organization_deleted" : "trash_expired", space: f.space_kind, ref: f.space_ref }, still),
          d.db.prepare(`DELETE FROM folder WHERE id = ? AND ${eligible} AND ${empty}`).bind(f.id, cutoff),
        ];
      }),
    );
  }
  // Plans past their time, applied or not: an expired plan is refused anyway.
  await d.db.batch([
    d.db.prepare("DELETE FROM bulk_plan_item WHERE plan_id IN (SELECT id FROM bulk_plan WHERE expires_at <= ?)").bind(now),
    d.db.prepare("DELETE FROM bulk_plan WHERE expires_at <= ?").bind(now),
    d.db.prepare("DELETE FROM zip_ticket WHERE expires_at <= ?").bind(now),
  ]);
  // Reindex old and interrupted clean uploads in bounded chunks. A per-file
  // failure cannot stop the trash sweep or suppress processing of other files.
  const pending=await d.db.prepare(`SELECT id,version_id FROM file WHERE (indexed_version IS NULL OR indexed_version<>version_id)
    AND index_failures<3 AND index_retry_at<=? AND scan='clean' AND trashed_at IS NULL ORDER BY updated_at,id LIMIT 12`)
    .bind(now).all<{id:string;version_id:string}>();
  for(const row of pending.results){
    await indexSaved(d,row.id,row.version_id,"scheduled");
  }
  await continueSections(d);
  await backfillLocations(d);
  await queueEarlierCovers(d);
  out.previews = await makePreviews(d);
  // What Stored is told about remembered folders, caught up with every change since the last run (decision 26).
  // Least recently synced first, so every workspace gets its turn however many there are.
  const { results: remembering } = await d.db
    .prepare(
      `SELECT org_id FROM org_usage WHERE org_id IN (SELECT org_id FROM folder WHERE remember_by IS NOT NULL UNION SELECT org_id FROM memory_file)
       ORDER BY memory_synced_at IS NOT NULL, memory_synced_at, org_id LIMIT 50`,
    )
    .all<{ org_id: string }>();
  for (const r of remembering) await syncMemory(d, r.org_id).catch((e: unknown) => log.warn("memory sync failed", { org: r.org_id, ...fileDiagnostic(e) }));
  return out;
}

export const _test = { levelOn, mayLink, requestsLostSql, MANAGER, EDITOR, KEEPER, VIEWER, scopes: [DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, DRIVE_APP_SCOPE] };
