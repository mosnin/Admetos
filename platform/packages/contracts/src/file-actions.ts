import {ArchiveActions,type ArchiveReplies} from "./files-archive.js";
import {DeliveryActions,type DeliveryReplies} from "./files-delivery.js";
import {FileWorkActions,type FileWorkReplies} from "./files-work.js";
import {DigestActions,type DigestReplies} from "./files-digest.js";
import {RecordActions,type RecordReplies} from "./files-records.js";
import {AssistActions,type AssistReplies} from "./files-assist.js";
import {LibraryRoleActions,type LibraryRoleReplies} from "./files-library-roles.js";
import {BudgetActions,type BudgetReplies} from "./files-budgets.js";
import {ImportActions,type ImportReplies} from "./files-imports.js";
import {ProductActions,type ProductReplies} from "./files-products.js";
import {PropertyActions,type PropertyReplies} from "./files-properties.js";
import {LinkedActions,type LinkedReplies} from "./files-linked.js";
import {ViewerToolActions,type ViewerToolReplies} from "./files-viewer-actions.js";
import {ProjectActions,type ProjectReplies} from "./files-projects.js";
import {PlayActions,type PlayReplies} from "./files-plays.js";
import {DeviceActions,type DeviceReplies} from "./files-devices.js";
import {FolderSyncActions,type FolderSyncReplies} from "./files-sync.js";
import {AccountCopyActions,type AccountCopyReplies} from "./files-transfers.js";
import {HoldActions,type HoldReplies} from "./files-preservation.js";
import {DropActions,type DropReplies} from "./files-drop.js";
import {TrashActions,type TrashReplies} from "./files-trash.js";
import {TeamMoveActions,type TeamMoveReplies} from "./files-team-move.js";
import {ReceiptActions,type ReceiptReplies} from "./files-receipts.js";
import {CapacityActions,type CapacityReplies} from "./files-capacity.js";
import {CoeditActions,type CoeditReplies} from "./files-coedit.js";
import {TreeTransferActions,type TreeTransferReplies} from "./files-tree-transfer.js";
import {RelocationActions,type RelocationReplies} from "./files-relocation.js";
import {SharePeopleActions,type SharePeopleReplies} from "./files-share-people.js";
import {LiveActions,type LiveReplies} from "./files-live.js";
import {HandoffActions,type HandoffReplies} from "./files-handoff.js";
import {AdminActions,type AdminReplies} from "./files-admin.js";
import {SourceActions,type SourceReplies} from "./files-sources.js";
import {RecoveryActions,type RecoveryReplies} from "./files-recovery.js";
import {ChangeActions,type ChangeReplies} from "./files-changes.js";
import {ApprovalActions,type ApprovalReplies} from "./files-approvals.js";
import { InboxActions, type InboxReplies } from "./files-inbox.js";
import { DraftActions, type DraftReplies } from "./files-drafts.js";
import { ReaderActions, type ReaderReplies } from "./files-reader.js";
import { z } from "zod";
import { AgentId } from "./ids.js";
import type { DriveCaller, DriveRole, GrantedFile } from "./drive.js";

/** The session worker and Files use the same closed command language. Never
 * accept an actor, workspace role, storage key or caller-supplied authority. */
const item = z.string().regex(/^(?:fil|fld)_[a-zA-Z0-9]{16,40}$/);
const user = z.string().regex(/^usr_[a-zA-Z0-9]{1,64}$/);
const role = z.enum(["viewer", "commenter", "editor"]);
const title = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const col = z.string().regex(/^col_[a-zA-Z0-9]{16,40}$/);
const label = z.string().regex(/^lbl_[a-zA-Z0-9]{16,40}$/);
const ref = z.string().regex(/^ref_[a-zA-Z0-9]{16,40}$/);
const root = z.string().regex(/^(workspace|private|team:tem_[a-zA-Z0-9]{1,64}|fld_[a-zA-Z0-9]{16,40})$/);
const selection = z.array(item).min(1).max(100);
export const FilesColumn = z.enum(["context", "date", "size", "type", "opened", "rights", "space"]);
export type FilesColumn = z.infer<typeof FilesColumn>;
export const FilesAppearance = z.strictObject({
  columns: z.array(FilesColumn).max(3).refine(list => new Set(list).size === list.length),
  mixed: z.boolean(),
  iconsOnly: z.boolean(),
});
export type FilesAppearance = z.infer<typeof FilesAppearance>;
export const FilesSettings = z.strictObject({
  appearance: FilesAppearance.optional(),
  start: z.enum(["overview", "workspace", "private", "recent", "starred", "shared"]),
  density: z.enum(["comfortable", "compact", "spacious"]),
  rail: z.boolean(),
  suggestions: z.boolean(),
});
export type FilesSettings = z.infer<typeof FilesSettings>;
export interface FilesLabel {
  id: string;
  name: string;
  choices: string[];
}
export interface FileShortcut {
  id: string;
  label?:string;
  revision?:number;
  shared?:true;
  manage?:boolean;
  target?: { id: string; name: string; folder: boolean };
}
export interface FilesProfile {
  settings: FilesSettings;
  collections: { id: string; name: string; count: number }[];
  labels: FilesLabel[];
  labelWatch?: {id:string;label:string;value:string};
}
export interface ItemMetadata {
  /** Current manager of a private tree, independent of who created the item. Workspace members only. */
  privateManager?: string;
  writable: boolean;
  description: string;
  labels: Record<string, string>;
  collections: string[];
}
export const FilesCommand = z.discriminatedUnion("op", [
  ...ArchiveActions,
  ...DeliveryActions,
  ...FileWorkActions,
  z.strictObject({op:z.literal("taskFiles"),ids:z.array(z.string().regex(/^fil_[A-Za-z0-9]{16,40}$/)).min(1).max(60)}),
  ...DigestActions,
  ...RecordActions,
  ...AssistActions,
  ...LibraryRoleActions,
  ...BudgetActions,
  ...ImportActions,
  ...ProductActions,
  ...PropertyActions,
  ...LinkedActions,
  ...ViewerToolActions,
  ...ProjectActions,
  ...PlayActions,
  ...DeviceActions,
  ...FolderSyncActions,
  ...AccountCopyActions,
  ...HoldActions,
  ...DropActions,
  ...TrashActions,
  ...TeamMoveActions,
  ...ReceiptActions,
  ...CapacityActions,
  ...CoeditActions,
  ...TreeTransferActions,
  ...RelocationActions,
  ...SharePeopleActions,
  ...LiveActions,
  ...HandoffActions,
  ...AdminActions,
  ...SourceActions,
  ...RecoveryActions,
  ...ChangeActions,
  ...ApprovalActions,
  ...InboxActions,
  ...DraftActions,
  ...ReaderActions,
  z.strictObject({
    op:z.literal("agentAccess"),
    id:z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/),
    agent:z.string().regex(/^agt_[A-Za-z0-9_]{8,64}$/),
    version:z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/).optional(),
  }),
  z.strictObject({op:z.literal("apps"),file:item.optional()}),
  z.strictObject({op:z.literal("disconnect"),id:z.string().regex(/^fga_[a-z0-9]{32}$/)}),
  z.strictObject({op:z.literal("connect"),id:item,version:z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/),tracking:z.enum(["keep","latest"]),action:z.enum(["read","edit"]),days:z.number().int().min(1).max(90)}),
  z.strictObject({op:z.literal("limited"),location:root,name:z.string().min(1).max(255)}),
  z.strictObject({op:z.literal("sharing"),id:item,editorsCanShare:z.boolean().optional()}),
  z.strictObject({ op: z.literal("profile"), settings: FilesSettings.optional() }),
  z.strictObject({ op:z.literal("setStars"),ids:selection,starred:z.boolean() }),
  z.strictObject({ op: z.literal("dismiss"), id: item.nullable() }),
  z.strictObject({ op: z.literal("collection"), id: col.optional(), name: title.nullable() }),
  z.strictObject({ op: z.literal("bookmark"), location: z.union([col, root]), ids: selection, remove: z.boolean().optional() }),
  z.strictObject({ op: z.literal("shortcuts"), location: root }),
  z.strictObject({ op: z.literal("publishShortcut"),location:root,target:item,confirm:z.literal(true) }),
  z.strictObject({ op: z.literal("openShortcut"),location:root,id:ref }),
  z.strictObject({ op: z.literal("changeShortcut"),location:root,id:ref,revision:z.number().int().nonnegative(),
    change:z.enum(["rename","remove"]),label:title.nullable() }),
  z.strictObject({ op: z.literal("unlink"), id: ref }),
  z.strictObject({ op: z.literal("metadata"), id: item, description: z.string().trim().max(2000).optional() }),
  z.strictObject({ op: z.literal("defineLabel"), name: title.max(60), choices: z.array(title).min(1).max(30) }),
  z.strictObject({ op: z.literal("deleteLabel"), id: label }),
  z.strictObject({ op: z.literal("label"), id: label, ids: selection, value: title.nullable() }),
  z.strictObject({ op: z.literal("quarantine") }),
  z.strictObject({
    op: z.literal("retryUploadCheck"),
    id: z.string().regex(/^upl_[a-zA-Z0-9]{16,40}$/),
    revision: z.number().int().nonnegative(),
    review: z.string().min(32).max(256),
  }),
  z.strictObject({
    op: z.literal("inspectUpload"),
    id: z.string().regex(/^(fil|upl)_[a-zA-Z0-9]{16,40}$/),
    action: z.enum(["retry", "discard"]),
  }),
  z.strictObject({op:z.literal("storageHistory"),before:z.string().date().optional()}),
  z.strictObject({ op: z.literal("index"), id: item, retry: z.boolean().optional() }),
  z.strictObject({
    op: z.literal("verifyBytes"),
    includeParts: z.literal(true).optional(),
    id: z.string().regex(/^fil_[a-zA-Z0-9]{16,40}$/),
    version: z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/),
    actor: z.strictObject({person:z.string().min(1).max(128),workspace:z.string().min(1).max(128)}),
  }),
  z.strictObject({op:z.literal("recognition"),set:z.strictObject({automatic:z.boolean(),revision:z.number().int().nonnegative()}).optional()}),
  z.strictObject({op:z.literal("recognizedText"),id:item,version:z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/)}),
  z.strictObject({op:z.literal("recognize"),id:item,version:z.string().regex(/^ver_[a-zA-Z0-9]{16,40}$/),confirm:z.literal(true)}),
  z.strictObject({
    op: z.literal("preflight"),
    reviewReplacement:z.literal(true).optional(),
    folder: item.nullable(),
    space: z.string().regex(/^(workspace|private|team:tem_[a-zA-Z0-9]{8,64})$/),
    names: z.array(z.string().min(1).max(255)).max(50),
  }),
  z.strictObject({ op: z.literal("access"), id: item, user: user.optional(), agent: AgentId.optional(), explain:z.boolean().optional() })
    .refine(a => !(a.user && a.agent), "Choose one recipient"),
  z.strictObject({ op: z.literal("recentPeople") }),
  z.strictObject({
    op: z.literal("updateShare"),
    id: z.string().regex(/^shr_[a-zA-Z0-9]{16,40}$/),
    role,
    expiresAt: z.iso.datetime().nullable(),
    expected: z.strictObject({role, expiresAt: z.iso.datetime().nullable()}).optional(),
  }),
]);
export type FilesCommand = z.infer<typeof FilesCommand>;
export type FileAccessSource = {
  via: "workspace" | "team" | "private" | "app" | "direct" | "folder" | "group" | "teamGrant" | "teamFolder" | "archive" | "invite";
  role: DriveRole;
  /** Present on direct grants only. */
  grant?: string;
  expiresAt?: string;
};
export interface FileAccess {
  /** A team role limits what a direct grant can add while membership stands. */
  ceiling?:DriveRole;
  libraryRole?: import("./files-library-roles.js").FileLibraryRole;
  role: DriveRole | "none";
  manager: boolean;
  sources: FileAccessSource[];
  /** Optional links, indexed by source, only for folders the reviewer can open independently. */
  locations?:Record<number,{id:string;name:string}>;
  without: Record<string, DriveRole | "none">;
}
export interface FileCollision {
  audience?:import("./files-drop.js").ReplacementReview;
  name: string;
  id: string;
  versionId?: string;
  updatedAt: string;
  bytes?: number;
  matches: number;
}
export type HeldSubmission = { id: string; name: string; bytes: number; state: "blocked" | "waiting"; attempts: number; at: string };
export interface FilesReplies extends SharePeopleReplies, RelocationReplies, TreeTransferReplies, CoeditReplies, CapacityReplies, ReceiptReplies, TeamMoveReplies, TrashReplies, DropReplies, HoldReplies, AccountCopyReplies, FolderSyncReplies, DeviceReplies, PlayReplies, ProjectReplies, ViewerToolReplies, LinkedReplies, PropertyReplies, ProductReplies, ImportReplies, BudgetReplies, LibraryRoleReplies, AssistReplies, RecordReplies, DigestReplies, FileWorkReplies, DeliveryReplies, LiveReplies, HandoffReplies, AdminReplies, SourceReplies, ArchiveReplies, RecoveryReplies, ChangeReplies, ApprovalReplies, InboxReplies, DraftReplies, ReaderReplies {
  agentAccess: { role:DriveRole|"none"; versionId:string; canShare:boolean; canPin:boolean; canCopy:boolean };
  profile: FilesProfile;
  setStars:{updated:number;skipped:number};
  dismiss: null;
  collection: { id: string };
  bookmark: { changed: number };
  shortcuts: FileShortcut[];
  publishShortcut:{changed:number;id?:string};
  openShortcut: NonNullable<FileShortcut["target"]>;
  changeShortcut:null;
  unlink: null;
  metadata: ItemMetadata;
  defineLabel: FilesLabel;
  deleteLabel: null;
  label: { changed: number; skipped: string[] };
  apps: GrantedFile[];
  connect:GrantedFile;
  disconnect:null;
  limited: {id:string};
  sharing: {manager:boolean;canShare:boolean;locked:boolean;inherited:boolean;limited:boolean;audience?:import("./files-delivery.js").DeliveryAction[];};
  quarantine: { engine: "managed" | "basic" | "required"; items: HeldSubmission[] };
  retryUploadCheck: { id: string; version: string };
  inspectUpload: null;
  storageHistory:{personal:boolean;today:string;peak:number;micros:number;reservedDrafts:number;
    rows:{day:string;peak:number;state:"charged"|"refused"|"free"|"pending";micros:number;estimated:boolean;
      receipt?:string;refusal?:"insufficient_funds"|"over_per_action_cap"|"budget_exceeded";attempts?:number}[];next?:string};
  index: { inspection: string; status: "name" | "pending" | "text" | "partial"; bytes: number; max: number; ocr: boolean; goal?:number; interrupted?:boolean;
    recognizedPages?:number; canRecognize?:boolean; recognitionFailed?:boolean };
  recognizedText: {number:number;text:string}[];
  verifyBytes: {
    version: string;
    number: number;
    current: boolean;
    bytes: number;
    /** For multipart uploads this is SHA-256 of the ordered binary part digests. */
    storage: string;
    partBytes: number;
    /** Older revisions without a part map can still be checked in full. */
    progressId?: string;
    /** Only on explicit request. Each entry is a SHA-256 digest in upload order. */
    parts?: string[];
    /** AES key for the signed-in member's local parts. Never grants server access. */
    progressKey?: string;
  };
  recognize: FilesReplies["index"];
  recognition:{available:boolean;automatic:boolean;revision:number};
  preflight: FileCollision[];
  access: FileAccess;
  recentPeople: {users:string[]};
  taskFiles:{id:string;name:string;role:DriveRole}[];
  updateShare: null;
}
export type FilesReply = FilesReplies[keyof FilesReplies];
/** Set by trusted session code after looking up a member in Accounts. */
export type FilesContext = { cards?:import("./files-linked.js").FileLinkCard[]; members?:{userId:string;role:DriveCaller["role"]}[]; app?:{id:string;origin:string}; verifiedEmail?: string; memberRole?: DriveCaller["role"] };
