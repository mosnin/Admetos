// The app's one data port (ADR 0051). Screens call this interface and nothing else: no fetch, no
// vendor SDK, no token. Two adapters implement it: `http` (the app's own Worker at /api, which holds
// the person's tokens) and `fake` (deterministic fixtures, for tests, previews and surfaces whose
// backend has not landed). Which adapter serves which surface is the SURFACES table, so a surface
// moves from fake to real by changing one line, and production never shows fixture data.
import type { FilesCommand, FilesReplies, FilesBrowse, DriveStorage, FilesPickerInput, FilesPickerAnswer, FilesTransfers, ResumeTransfer, FilePreferenceAction, FilesDisplay } from "@admetos/contracts";
import type {
  Agent,
  AgentRun,
  Approval,
  AuditEntry,
  Card,
  ChatMessage,
  Connection,
  DriveFileDetail,
  DriveFolderView,
  DriveGranteeInput,
  DriveCopyPlan,
  DriveItem,
  DrivePlace,
  DriveRequestReceipt,
  DriveRequestView,
  DriveShareView,
  DriveSpaceChoice,
  DriveUploadState,
  DriveUploadTicket,
  DriveUsageView,
  DriveActivityRow,
  DriveOpener,
  Home,
  LiveWork,
  Mandate,
  Member,
  Policy,
  SetupInput,
  SetupLedgerEntry,
  SetupState,
  SlackChannelsPage,
  SlackChoice,
  Team,
  Viewer,
  Wallet,
  WorkItem,
} from "./types";

export type FilesActor = { workspace: string; person: string };
export type FilePushTopics = { mentions:boolean; requests:boolean; deadlines:boolean; zone:string; quiet:boolean };
export type FilePushDevice = {
  available:boolean; publicKey?:string; settings?:FilePushTopics; until?:number;
  test?: {status:"sent"; ticket:string} | {status:"limited"; retryAt:number} | {status:"retry"|"expired"};
};
export type FilePushAction = {actor:FilesActor} & (
  | {action:"disable"|"test"}
  | {action:"enable";settings:FilePushTopics; subscription:{endpoint:string;expirationTime:number|null;keys:{auth:string;p256dh:string}}}
);
export type FilesView = "recent" | "starred" | "shared" | "apps" | "storage" | "search" | "collection";
export type PreferenceAction = FilePreferenceAction;
export type BulkInput = { op: "trash" | "restore" | "move"; files: string[]; folder?: string | null };
export type ContentOptions = { offline?:boolean;rendition?:import("@admetos/contracts").Rendition; folderToken?: string; version?: string; download?: boolean };
export type ReadOptions = ContentOptions & { actor?: FilesActor; previewActor?:FilesActor; limit: number; signal?: AbortSignal; range?: { offset:number; length:number; total:number } };

export interface DriveAt {
  selection?:import("@admetos/contracts").FilesSelectionInput | { op: "paste"; ticket: string };
  collection?:string;
  highlights?:"folders"|"files";
  browse?: FilesBrowse;
  view?: FilesView;
  query?: string;
  cursor?: string;
  folder?: string;
  space?: DriveSpaceChoice;
  trash?: boolean;
}

export type WorkFilter = "everything" | "mine" | "agents";

export interface Page<T> {
  items: T[];
  /** Opaque; absent on the last page. */
  next: string | null;
}

export interface AdmetosClient {
  viewer(): Promise<Viewer>;
  home(): Promise<Home>;
  agents(): Promise<Agent[]>;
  agent(id: string): Promise<{ agent: Agent; runs: AgentRun[]; mandates: Mandate[]; connections: Connection[] }>;
  /** Pause or resume an agent; the gateway refuses its next call at once (ADR 0011 kill switch, per agent). */
  setAgentPaused(id: string, paused: boolean): Promise<Agent>;
  /** An owner or admin gives an agent a colour (an ORB_PALETTE index), or null for the one its id gives. Accounts holds it. */
  setAgentColor(id: string, orb: number | null): Promise<{ orb: number | null }>;
  approvals(which: "waiting" | "decided"): Promise<Approval[]>;
  /** One vote on a held call (ADR 0026). Idempotent on (handle, viewer): a repeat returns the same state. */
  decide(handle: string, vote: "approve" | "deny", idempotencyKey: string): Promise<Approval>;
  work(filter: WorkFilter, cursor?: string): Promise<Page<WorkItem>>;
  /** Every piece of work the viewer's agents are doing or did, across products, newest first. */
  records(): Promise<LiveWork[]>;
  connections(): Promise<Connection[]>;
  /** The viewer's own active Slack link only: a page of the channels they can read, with their choice (ADR 0069). */
  slackChannels(connectionId: string, cursor?: string): Promise<SlackChannelsPage>;
  /** Replace the choice. `revision` is the one the viewer saw; an older one answers `conflict`. */
  chooseSlackChannels(connectionId: string, channels: string[], revision: number): Promise<SlackChoice>;
  cards(): Promise<Card[]>;
  wallet(): Promise<Wallet>;
  mandates(): Promise<Mandate[]>;
  revokeMandate(id: string, idempotencyKey: string): Promise<Mandate>;
  policies(): Promise<Policy[]>;
  audit(cursor?: string): Promise<Page<AuditEntry>>;
  members(): Promise<{ members: Member[]; teams: Team[]; agents?: { id: string; name: string }[] }>;
  /** One folder (the root when none) of the workspace's shared space or the viewer's private one, or the trash. */
  files<T extends FilesCommand>(input:T, signal?: AbortSignal):Promise<FilesReplies[T["op"]]>;
  drive(at?: DriveAt): Promise<DriveFolderView>;
  drivePicker(input: FilesPickerInput): Promise<FilesPickerAnswer>;
  drivePreference(id: string, action: PreferenceAction): Promise<void>;
  driveDisplay(settings?: FilesDisplay): Promise<FilesDisplay>;
  drivePlanBulk(input: BulkInput): Promise<{ plan: string; digest: string; count: number; unchanged: number; refused: number }>;
  driveContentUrl(id: string, options?: ContentOptions): string;
  /** A bounded buffer for document readers. Media uses a streaming URL instead. */
  fileWorkspaces(linked?: boolean): Promise<import("@admetos/contracts").FilesWorkspaceList>;
  filePush(action?:FilePushAction):Promise<FilePushDevice>;
  fileMeetings(input: import("@admetos/contracts").FileMeetingLookup, signal?: AbortSignal): Promise<import("@admetos/contracts").FileMeetingReply>;
  fileDesktop(action?:import("@admetos/contracts").DesktopAction):Promise<import("@admetos/contracts").DesktopStatus>;
  driveScan(actor:FilesActor,bytes:Blob,signal:AbortSignal):Promise<Blob>;
  driveRead(id: string, options: ReadOptions): Promise<ArrayBuffer>;
  /** A user-selected local folder consumes a single pinned version, checked
   * as both a download and an offline copy on the signed-in session. */
  driveStream(id:string,version:string,actor:FilesActor,signal:AbortSignal):Promise<ReadableStream<Uint8Array>>;
  /** Files whose name or text matches, across every space the viewer can read. */
  driveSearch(query: string): Promise<DriveItem[]>;
  driveUsage(): Promise<DriveUsageView>;
  driveArchive(ids: string[]): Promise<string>;
  driveStorage(): Promise<DriveStorage>;
  driveSetQuota(bytes: number, expected?:number): Promise<void>;
  /** A file with its versions and who it is shared with. */
  driveFile(id: string): Promise<DriveFileDetail>;
  /** Who a folder is shared with (an editor sees them; others get an empty list). */
  driveFolderShares(id: string): Promise<DriveShareView[]>;
  driveNewFolder(input: { drop?:import("@admetos/contracts").DropApproval; actor?: FilesActor; name: string; parent: string | null; space?: DriveSpaceChoice }): Promise<DriveItem>;
  /** Begin an upload: a new file in a folder, or a new version of `replace`. Parts go next, then finish. */
  driveStartUpload(input: { startIntent?: string; drop?:import("@admetos/contracts").DropApproval; sync?:import("@admetos/contracts").SyncUpload; product?: import("@admetos/contracts").FileCreationApproval; actor?: FilesActor; name: string; bytes: number; mediaType?: string; folder: string | null; space?: DriveSpaceChoice; replace?: string; baseVersionId?: string; checkoutToken?: string }): Promise<DriveUploadTicket>;
  /** Part n (from 1). Sending a part again replaces it, which is how an upload resumes. */
  driveSendPart(handle: string, n: number, bytes: Blob, onSending?: (loaded: number) => void): Promise<void>;
  /** Which parts Drive holds; once finished, the version it made (finishing again answers the same file). */
  driveUploadStatus(handle: string): Promise<DriveUploadState>;
  driveFinishUpload(handle: string): Promise<DriveItem>;
  driveAbortUpload(handle: string): Promise<void>;
  drivePendingTransfers(): Promise<FilesTransfers>;
  driveResumeTransfer(input: ResumeTransfer, signal?: AbortSignal): Promise<DriveUploadTicket>;
  driveDiscardTransfer(id: string, revision: number): Promise<void>;
  driveRename(id: string, name: string): Promise<void>;
  /** Into a folder, or to the top of its space with null. */
  driveMove(id: string, folder: string | null): Promise<void>;
  /** A file or a folder, with everything inside it. */
  driveTrash(id: string): Promise<void>;
  driveDeleteTrash(items: { id: string; trashedAt: string }[]): Promise<{ items: number; pending: boolean }>;
  driveRestore(id: string): Promise<void>;
  /** Delete forever, from the trash only. */
  drivePurge(id: string): Promise<void>;
  /** Asked before deleting forever: whether no other copy of the same bytes stays (ADR 0053 decision 22). */
  drivePurgeCheck(id: string): Promise<{ lastCopy: boolean }>;
  /** A copy of a file, sharing its stored bytes (ADR 0053 decision 20). */
  /** Copy a file; answers the copy, which trashing takes back. */
  driveCopy(id: string, to: DrivePlace,versionId?:string,drop?:import("@admetos/contracts").DropApproval): Promise<{ id: string }>;
  /** A folder's copy is planned first and made only as planned. */
  drivePlanCopy(id: string, to: DrivePlace, drop?: import("@admetos/contracts").DropApproval): Promise<DriveCopyPlan>;
  driveApplyPlan(plan: { plan: string; digest: string; count: number }): Promise<{ applied: number; skipped: number; reasons: string[]; undo: { plan: string; digest: string; count: number } }>;
  driveVersionAction(id:string, versionId:string, action:import("@admetos/contracts").VersionAction):Promise<void>;
  driveRestoreVersion(fileId: string, versionId: string): Promise<void>;
  /** What happened to a file or folder, or across the workspace for an owner or admin (ADR 0053 decision 23). */
  driveActivity(target: string | null, cursor?: string): Promise<{ items: DriveActivityRow[]; cursor: string | null }>;
  /** Edit links on or off for the workspace (ADR 0053 decision 24). Owners and admins. */
  driveSetEditLinks(on: boolean): Promise<void>;
  /** The apps that open this file (ADR 0053 decision 25). */
  driveOpenWith(fileId: string): Promise<DriveOpener[]>;
  /** A link share answers its URL once; it is never shown again. */
  driveShare(id: string, to: DriveGranteeInput, role: "viewer" | "commenter" | "editor",options?:{message?:string;expiresAt?:string}): Promise<{ share: DriveShareView; linkUrl: string | null }>;
  driveUnshare(shareId: string): Promise<void>;
  /** A file request on a folder (ADR 0053 decision 18): its link answers once and is never shown again. */
  driveRequestFiles(folderId: string, input: { days: number; note?: string; maxFiles?: number; maxBytes?: number }): Promise<{ share: DriveShareView; linkUrl: string }>;
  /** The request a link names, for whoever holds it, signed in or not. */
  folderLink(token: string, folder?: string, cursor?: string): Promise<import("@admetos/contracts").FolderLinkPage>;
  fileRequest(token: string): Promise<DriveRequestView>;
  /** Sending through a request: the same resumable upload, answering only a receipt. */
  requestStartUpload(token: string, input: { name: string; bytes: number; mediaType?: string }): Promise<DriveUploadTicket>;
  requestSendPart(token: string, handle: string, n: number, bytes: Blob): Promise<void>;
  requestUploadStatus(token: string, handle: string): Promise<{ state: "open" | "completed"; received: number[] }>;
  requestFinishUpload(token: string, handle: string): Promise<DriveRequestReceipt>;
  requestAbortUpload(token: string, handle: string): Promise<void>;
  chat(agentId: string): Promise<ChatMessage[]>;
  send(agentId: string, text: string, idempotencyKey: string): Promise<ChatMessage[]>;
  /** What setup knows about the workspace: its name, installs, first agent, client and invitations. */
  setup(): Promise<SetupState>;
  /** Apply setup's answers in one step. Idempotent on the key: a repeat returns the same ledger. */
  saveSetup(input: SetupInput, idempotencyKey: string): Promise<{ state: SetupState; ledger: SetupLedgerEntry[] }>;
}

/** Why a call failed, as a closed set. Screens choose their error copy from the code, never from server text. */
export type ClientErrorCode = "preserved" | "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "full" | "too_large" | "unpaid" | "offline" | "unavailable" | "blocked" | "inspection_held" | "pending";

export class ClientError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    /** For `pending`: the ADR whose backend this surface waits on. */
    readonly waitingOn?: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "ClientError";
  }
}

export type Surface = keyof AdmetosClient;

/**
 * Which backend answers each surface today. `live`: the http adapter calls a platform API that exists
 * on this branch. `pending`: no person-facing API exists yet; in production the screen says it is not
 * connected (ClientError "pending"), in previews and tests the fake answers. The note names the ADR or
 * service it waits on, and is what the report lists as pending.
 */
export const SURFACES: Record<Surface, { status: "live" | "pending"; source: string }> = {
  viewer: { status: "live", source: "BFF session: ID token claims (Accounts, ADR 0001); workspaces list pending ADR 0051 /v1/me" },
  home: { status: "pending", source: "composed by the BFF from approvals, agents and activity (ADR 0051)" },
  agents: { status: "pending", source: "agent registry across Govern, products and federation (ADRs 0054, 0055)" },
  agent: { status: "pending", source: "ADRs 0054 (always-on), 0047 to 0049 (scorecards), 0031 (mandates)" },
  setAgentPaused: { status: "pending", source: "Govern per-agent pause for a person token (ADR 0051)" },
  setAgentColor: { status: "live", source: "Accounts PUT /v1/orgs/:org/agents/:agent/color (accounts audience, owner or admin; ADR 0051)" },
  approvals: { status: "pending", source: "Govern approvals for a person token (ADR 0026, 0051)" },
  decide: { status: "pending", source: "Govern vote for a person token (ADR 0026, 0051)" },
  work: { status: "live", source: "events GET /v1/activity (events:read) and /v1/links cards" },
  records: { status: "pending", source: "run cards across products from the links graph, by agent (ADR 0029, 0051)" },
  connections: { status: "live", source: "Accounts GET /v1/orgs/:org/connections (accounts audience, org:read), the Connections page's rows; Accounts calls the connections service (ADR 0035, 0051)" },
  slackChannels: { status: "live", source: "Accounts GET /v1/orgs/:org/connections/:id/slack/channels (accounts audience), relaying the connections service for the link's owner (ADR 0069, 0051)" },
  chooseSlackChannels: { status: "live", source: "Accounts PUT /v1/orgs/:org/connections/:id/slack/channels (accounts audience), revision passed through (ADR 0069, 0051)" },
  cards: { status: "pending", source: "card vault person read (ADR 0036, 0051)" },
  wallet: { status: "live", source: "billing GET /v1/wallet, /v1/ledger, /v1/budgets (wallet:read)" },
  mandates: { status: "pending", source: "mandate store person read (ADR 0031, 0040, 0051)" },
  revokeMandate: { status: "pending", source: "mandate revoke for a person token (ADR 0040, 0051)" },
  policies: { status: "pending", source: "Govern policy read (ADR 0025, 0051)" },
  audit: { status: "live", source: "Accounts selected workspace audit summaries, manager only (ADR 0051)" },
  members: { status: "live", source: "Accounts GET /v1/orgs/:org/members (accounts audience, org:read; ADR 0042, 0051)" },
  files:{status:"live",source:"DriveStore.command"},
  drive: { status: "live", source: "Drive service binding, DriveStore.list (ADR 0053)" },
  drivePicker: { status: "live", source: "Accounts installed web origin and DriveStore.get/attach" },
  driveDisplay: { status: "live", source: "DriveStore.display, personal file layout and sort order" },
  drivePreference: { status: "live", source: "DriveStore.preference" },
  drivePlanBulk: { status: "live", source: "DriveStore.planBulk" },
  driveContentUrl: { status: "live", source: "DriveStore.content" },
  fileWorkspaces:{status:"live",source:"Admetos Accounts live membership through a Web-only FilesIdentity binding"},
  filePush:{status:"live",source:"Optional Web Push subscription in the signed-in session vault"},
  fileMeetings: { status: "live", source: "Files meeting sharing through Accounts and the signed-in calendar owner’s Connections link" },
  fileDesktop:{status:"live",source:"Files desktop connections within the active Admetos session"},
  driveScan: { status:"live",source:"DriveStore.searchablePdf, optional private recognition" },
  driveRead: { status: "live", source: "DriveStore.content" },
  driveStream: { status: "live", source: "DriveStore.content" },
  driveSearch: { status: "live", source: "Drive service binding, DriveStore.search (ADR 0053)" },
  driveArchive: { status: "live", source: "DriveStore.archive, checked files and folders streamed as a ZIP" },
  driveStorage: { status: "live", source: "DriveStore.storage, workspace storage by retention purpose" },
  driveSetQuota: { status: "live", source: "DriveStore.setQuota, owner or admin only" },
  driveUsage: { status: "live", source: "Drive service binding, DriveStore.usage (ADR 0053)" },
  driveFile: { status: "live", source: "Drive service binding, DriveStore.get (ADR 0053)" },
  driveFolderShares: { status: "live", source: "Drive service binding, DriveStore.getFolder (ADR 0053)" },
  driveNewFolder: { status: "live", source: "Drive service binding, DriveStore.createFolder (ADR 0053)" },
  driveStartUpload: { status: "live", source: "Drive service binding, DriveStore.startUpload (ADR 0053)" },
  driveSendPart: { status: "live", source: "Drive service binding, DriveStore.putPart (ADR 0053)" },
  driveUploadStatus: { status: "live", source: "Drive service binding, DriveStore.uploadStatus (ADR 0053)" },
  driveFinishUpload: { status: "live", source: "Drive service binding, DriveStore.completeUpload (ADR 0053)" },
  drivePendingTransfers: { status: "live", source: "DriveStore.pendingTransfers, unfinished uploads for this person" },
  driveResumeTransfer: { status: "live", source: "DriveStore.resumeTransfer after reselecting the original file" },
  driveDiscardTransfer: { status: "live", source: "DriveStore.discardTransfer, confirmed cancellation" },
  driveAbortUpload: { status: "live", source: "Drive service binding, DriveStore.abortUpload (ADR 0053)" },
  driveRename: { status: "live", source: "Drive service binding, DriveStore.rename (ADR 0053)" },
  driveMove: { status: "live", source: "Drive service binding, DriveStore.move (ADR 0053)" },
  driveDeleteTrash: { status: "live", source: "DriveStore.deleteTrash, confirmed trash entries and their descendants" },
  driveTrash: { status: "live", source: "Drive service binding, DriveStore.trash (ADR 0053)" },
  driveRestore: { status: "live", source: "Drive service binding, DriveStore.restore (ADR 0053)" },
  drivePurge: { status: "live", source: "Drive service binding, DriveStore.purge (ADR 0053)" },
  drivePurgeCheck: { status: "live", source: "Drive service binding, DriveStore.purgeCheck (ADR 0053 decision 22)" },
  driveCopy: { status: "live", source: "Drive service binding, DriveStore.copy (ADR 0053 decision 20)" },
  drivePlanCopy: { status: "live", source: "Drive service binding, DriveStore.planCopy (ADR 0053 decision 20)" },
  driveApplyPlan: { status: "live", source: "Drive service binding, DriveStore.applyPlan (ADR 0053 decision 17)" },
  driveVersionAction: {status:"live",source:"DriveStore.versionAction"},
  driveRestoreVersion: { status: "live", source: "Drive service binding, DriveStore.restoreVersion (ADR 0053)" },
  driveActivity: { status: "live", source: "Drive service binding, DriveStore.activity (ADR 0053 decision 23)" },
  driveSetEditLinks: { status: "live", source: "Drive service binding, DriveStore.setEditLinks (ADR 0053 decision 24)" },
  driveOpenWith: { status: "live", source: "Accounts GET /v1/orgs/:org/openers over the installed apps' manifests (ADR 0053 decision 25)" },
  driveShare: { status: "live", source: "Drive service binding, DriveStore.share (ADR 0053)" },
  driveUnshare: { status: "live", source: "Drive service binding, DriveStore.unshare (ADR 0053)" },
  driveRequestFiles: { status: "live", source: "Drive service binding, DriveStore.requestFiles (ADR 0053 decision 18)" },
  folderLink: { status: "live", source: "DriveStore.folderLink" },
  fileRequest: { status: "live", source: "Drive service binding, DriveStore.fileRequest (ADR 0053 decision 18)" },
  requestStartUpload: { status: "live", source: "Drive service binding, DriveStore.startRequestUpload (ADR 0053 decision 18)" },
  requestSendPart: { status: "live", source: "Drive service binding, DriveStore.requestPutPart (ADR 0053 decision 18)" },
  requestUploadStatus: { status: "live", source: "Drive service binding, DriveStore.requestUploadStatus (ADR 0053 decision 18)" },
  requestFinishUpload: { status: "live", source: "Drive service binding, DriveStore.completeRequestUpload (ADR 0053 decision 18)" },
  requestAbortUpload: { status: "live", source: "Drive service binding, DriveStore.abortRequestUpload (ADR 0053 decision 18)" },
  chat: { status: "pending", source: "agent layer conversation (ADR 0027, 0054) with the shared OpenUI layer" },
  send: { status: "pending", source: "agent layer conversation (ADR 0027, 0054)" },
  setup: { status: "live", source: "Accounts GET /v1/orgs/:org/setup (accounts audience, org:read; ADR 0051)" },
  saveSetup: { status: "live", source: "Accounts POST /v1/orgs/:org/setup (accounts audience, org:admin, owner or admin; ADR 0051)" },
};

/**
 * Compose the client: live surfaces from `live`, pending ones from `fallback` (the fake in previews and
 * tests), or a refusal in production. A surface is never silently served by fixtures in production.
 */
export function composeClient(live: AdmetosClient, fallback: AdmetosClient | null): AdmetosClient {
  const out = {} as Record<Surface, unknown>;
  for (const name of Object.keys(SURFACES) as Surface[]) {
    const entry = SURFACES[name];
    if (entry.status === "live") out[name] = (live[name] as (...a: unknown[]) => unknown).bind(live);
    else if (fallback) out[name] = (fallback[name] as (...a: unknown[]) => unknown).bind(fallback);
    else out[name] = () => Promise.reject(new ClientError("pending", entry.source));
  }
  return out as unknown as AdmetosClient;
}
