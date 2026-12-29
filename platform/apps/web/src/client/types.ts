// The shapes the app renders. Each one is the platform's own record narrowed to what a screen shows:
// ids, URNs, statuses and enums come from @admetos/contracts so the app can never draw a state the
// platform does not have. Money is integer micro-dollars (as billing stores it) or credits; never floats.
import type { AiClient, ApprovalStatus, ObjectUrn, WorkspaceSetup, FolderColor } from "@admetos/contracts";

export type Role = "owner" | "admin" | "member";

export interface Person {
  id: string;
  name: string;
  email: string;
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  /** The account's own workspace (ADR 0014): no members, teams, roles or invitations are drawn. */
  personal: boolean;
  role: Role;
}

export interface Viewer {
  filesContext?: string;
  person: Person;
  workspace: Workspace;
  workspaces: Workspace[];
}

/** Where an agent lives: Govern made it, a product runs it, or it was federated from another platform (ADR 0055). */
export interface AgentHome {
  kind: "govern" | "product" | "federated";
  /** The app id (manifest id) or, for a federated agent, the platform's name. */
  app: string;
  label: string;
}

/** The agent's state from its record (motion kit: never from page loading). */
export type AgentState = "working" | "idle" | "paused" | "offline";

export interface Scorecard {
  /** Claims graded in the period (ADR 0030): met, missed, refuted. */
  met: number;
  missed: number;
  refuted: number;
  /** Share met per week, oldest first, 0..1; null where nothing was graded. */
  trend: (number | null)[];
}

export interface Agent {
  /** `agt_...` (ADR 0011). Also the orb seed, so the agent looks the same in every product. */
  id: string;
  name: string;
  home: AgentHome;
  /** Always-on agents keep a heartbeat (ADR 0054); on-demand agents run when summoned. */
  mode: "always_on" | "on_demand";
  state: AgentState;
  /** One sentence: what it is doing now (working) or did last. */
  doing: string | null;
  /** The record it is working on, when it named one. */
  focus: ObjectUrn | null;
  lastActiveAt: string | null;
  owner: { id: string; name: string } | null;
  /** Spend this billing period, micro-dollars. */
  spendMicros: number;
  /** Its budget for the period, micro-dollars; null when only the workspace budget caps it. */
  budgetMicros: number | null;
  callsToday: number;
  /** Decisions it asked of people in the last 30 days. */
  asked30d: number;
  scorecard: Scorecard | null;
  mandates: number;
  /** The orb colour the person chose (an ORB_PALETTE index); absent, the colour is seeded from the id. */
  orb?: number;
}

export interface AgentRun {
  id: string;
  title: string;
  startedAt: string;
  endedAt: string | null;
  outcome: "running" | "succeeded" | "failed" | "held";
  app: string;
  traceId: string | null;
}

export type Effect = "read" | "write" | "destructive" | "external";

/** A held call waiting on people (ADR 0026), as the approval sheet draws it. */
export interface Approval {
  handle: string;
  status: ApprovalStatus;
  agent: { id: string; name: string };
  app: string;
  tool: string;
  /** What the call does, in the tool's declared words ("Send 40 emails to the Q4 list"). */
  summary: string;
  effect: Effect;
  /** Records the call touches, when the declaration counts them. */
  reach: number | null;
  /** Upper bound of what it may spend, micro-dollars. */
  costMicros: number | null;
  /** Can Admetos undo it (ADR 0032)? */
  undoable: boolean;
  requestedAt: string;
  expiresAt: string;
  /** Votes still needed before it runs. */
  votesNeeded: number;
  /** Whether the viewer may vote on it (not the requester, holds an obligation). */
  mayVote: boolean;
}

export interface WorkItem {
  id: string;
  time: string;
  /** Publishing app id (from `source`). */
  app: string;
  /** Type without `com.admetos.<app>.` (task.completed). */
  type: string;
  subject: ObjectUrn | null;
  /** The record's card title, when the links graph holds one. */
  title: string | null;
  actor: { kind: "user" | "agent" | "system"; name: string | null };
  traceId: string | null;
}

export type ConnectionProvider = "github" | "vercel" | "cloudflare" | "composio";

export interface Connection {
  id: string;
  provider: ConnectionProvider;
  /** Toolkit slug for Composio connections (gmail, slack); the provider otherwise. */
  toolkit: string;
  label: string;
  /** The account on the other side (an org, a login, a domain). */
  account: string | null;
  owner: "me" | "workspace";
  status: "pending" | "active" | "failed" | "revoked";
  grants: { kind: "members" | "person" | "agent" | "app"; id: string; name: string }[];
  connectedAt: string;
}

/** A person's own Slack link: the channels they can read, and which of them they chose to make knowledge (ADR 0069). */
export interface SlackChoice {
  selected: string[];
  /** The chosen channels the person can still read. */
  readable: string[];
  /** Sent back with a change; a change made on an older one is refused as a conflict. */
  revision: number;
}

export interface SlackChannelsPage extends SlackChoice {
  channels: { id: string; name: string; private: boolean; selected: boolean }[];
  /** Opaque; null on the last page. */
  next: string | null;
}

export interface Card {
  id: string;
  brand: string;
  last4: string;
  expires: string;
  grants: { agent: { id: string; name: string }; perPaymentMicros: number; perPeriodMicros: number; usedMicros: number; period: "day" | "week" | "month" }[];
}

export interface Wallet {
  balanceMicros: number;
  periodSpendMicros: number;
  periodStart: string;
  byAgent: { agent: { id: string; name: string }; spendMicros: number }[];
  budgets: { id: string; scope: string; limitMicros: number; usedMicros: number; period: "day" | "month" | "total" }[];
  ledger: { id: string; at: string; kind: "charge" | "topup" | "refund"; amountMicros: number; memo: string }[];
}

export interface Mandate {
  id: string;
  agent: { id: string; name: string };
  tools: string[];
  /** Plain reading of the budget ("50 calls, 200 records"). */
  limits: string;
  usedShare: number;
  expiresAt: string;
  status: "granted" | "revoked";
  grantedBy: string;
}

export interface Policy {
  id: string;
  name: string;
  /** The rule as a person reads it. */
  reading: string;
  decision: "allow" | "hold" | "deny";
  updatedAt: string;
}

export interface AuditEntry {
  seq: number;
  at: string;
  action: string;
  actor: { kind: "user" | "agent" | "app" | "operator" | "system" | "anonymous"; name: string | null };
  target: string | null;
  ok: boolean;
  traceId: string | null;
}

/** A person in the workspace, as Accounts' members page shows them to the viewer (ADR 0042, 0051). */
export interface Member {
  /** The person's id (an invitation's id while invited): what Drive shares to and agents are owned by. */
  id: string;
  name: string;
  email: string;
  role: Role;
  teams: string[];
  /** A human's presence is the one place the app draws a dot (owner's rule). Accounts keeps no presence, so
   * only the viewer is known to be here. */
  online: boolean;
  /** When they were last active; null when not lately. Absent when the viewer may not see it (owners and admins only). */
  lastSeenAt?: string | null;
  /** Invited and not joined yet: no presence, no last seen. */
  invited?: boolean;
}

export interface Team {
  id: string;
  name: string;
  members: number;
}

export interface DriveItem {
  libraryRole?:import("@admetos/contracts").FileLibraryRole;
  limited?:"root"|"child";
  parentName?:string;
  restrictedParent?:true;
  labels?:{id:string;name:string;value:string}[];
  snippet?: string;
  match?: import("@admetos/contracts").FileMatch;
  moment?:{timeMs:number;language:string};
  textLocation?: import("@admetos/contracts").FileTextLocation;
  color?: FolderColor;
  mediaType?: string;
  versionId?: string;
  starred?: boolean;
  openedAt?: string;
  readOnly?: boolean;
  commentOnly?: boolean;
  id: string;
  urn: ObjectUrn;
  name: string;
  kind: "folder" | "document" | "image" | "data" | "code" | "other";
  sizeBytes: number | null;
  /** The product whose space holds it (an app's attachments), or "drive" for the workspace's own files. */
  app: string;
  updatedAt: string;
  /** A short, plain-text sample for the grid, only for clean files. */
  sample?: string;
  /** Names come from the active workspace directory. A file request never identifies its sender. */
  by: { kind: "user" | "agent" | "app" | "link"; name: string | null; self?: true };
  /** Set only in the trash view: when it went to the trash. */
  trashedAt?: string;
  /** Set when Files has a thumbnail of the current revision. */
  thumbnail?: true;
  /** Another person's private space is not a destination in the viewer's space picker. */
  sharedSpace?: true;
  /** Absent for a product's space or another person's private space. */
  space?: DriveSpaceChoice;
  folder?: string | null;
}

/** Which of the workspace's spaces a listing shows: the shared one, the viewer's own, or one of their teams' (team workspaces). */
/** Where a copy lands: a folder, or the top of a space. */
export interface DrivePlace {
  space: DriveSpaceChoice;
  folder: string | null;
}
/** A planned folder copy (ADR 0053 decision 20): what it makes, before anything is made. */
export interface DriveCopyPlan {
  plan: string;
  digest: string;
  count: number;
  folders: number;
  files: number;
  left: number;
}
export type DriveSpaceChoice = "workspace" | "private" | `team:${string}`;

export type FileClipboardOffer = { ticket: string; count: number; cut: boolean; expires: number };
/** One folder listing: what is in it, and the folders above it for the breadcrumbs, outermost first. */
export interface DriveFolderView {
  /** Opaque references only, scoped to the current sign-in. */
  clipboard?: FileClipboardOffer;
  selection?:import("@admetos/contracts").FilesSelection;
  suggestion?:string;
  total?: number;
  cursor?: string;
  writable?: boolean;
  /** The folder being listed; null at the top of a space and in the trash. */
  folder: { id: string; name: string; current?:DriveItem; meeting?:true; limited?:"root"|"child"; space?: DriveSpaceChoice; app?: string; sharedSpace?: true } | null;
  items: DriveItem[];
  path: { id: string; name: string }[];
}

/** Who a file is shared with. Drive keeps ids; the Worker names people from Accounts' members, and the viewer's own workspace. */
export interface DriveShareView {
  id: string;
  kind: "person" | "agent" | "team" | "workspace" | "link";
  /** The person's, agent's or workspace's id; null for a link. */
  ref: string | null;
  /** A person's name ("Former member" once they left), or the viewer's own workspace; null when not known (an agent, another workspace, or Accounts did not answer). */
  name: string | null;
  /** "upload": a file request on a folder, whose holder may only send files into it. */
  role: "viewer" | "commenter" | "editor" | "upload";
  expiresAt: string | null;
}

/** A file opened in its sheet: its versions (newest first) and who it is shared with. */
export interface DriveFileDetail {
  delivery?:import("@admetos/contracts").DeliveryFlags;
  external?:import("@admetos/contracts").GuestAccess;
  item: DriveItem;
  mediaType: string;
  version: number;
  excerpt: string | null;
  versions: { id: string; version: number; bytes: number; mediaType?: string; at: string; current: boolean; editor?:string; note?:import("@admetos/contracts").FileVersionInfo["note"]; retained?:import("@admetos/contracts").FileVersionInfo["retained"]; removable?:boolean }[];
  shares: DriveShareView[];
}

/** Who to share with: a person or agent by id, everyone in this workspace, or anyone with a link for some days. */
export type DriveGranteeInput = {kind:"team";id:string} | { kind: "person"; id: string } | { kind: "agent"; id: string } | { kind: "workspace" } | { kind: "link"; days: number };

/** An upload the Worker began: an opaque handle for its parts, how many, and how big each is. */
export interface DriveUploadTicket {
  handle: string;
  expiresAt?: string;
  parts: number;
  partBytes: number;
}

/** A file request as its holder sees it: the folder's name, the maker's note, and when it ends. Nothing else. */
export interface DriveRequestView {
  maxFileBytes?: number;
  folder: string;
  note: string | null;
  expiresAt: string;
  /** An edit link (ADR 0053 decision 24): `folder` is then the file's name, and what is sent replaces it. */
  edit?: boolean;
}

/** What a holder learns of a file they sent: its name and size, and whether the scan refused it. */
export interface DriveRequestReceipt {
  pending?:boolean;
  name: string;
  bytes: number;
  blocked: boolean;
}

/** An upload's state: still taking parts (and which arrived), or finished with the version it made. */
export type DriveUploadState = { state: "open"; received: number[]; expiresAt?: string } | { state: "completed"; received: number[]; versionId: string };

export interface DriveUsageView {
  storageLocation?:import("@admetos/contracts").FilesStorageLocation;
  budgetAlerts?:number;
  storageRequests?:number;
  renderer?:boolean;
  ocr?:boolean;
  peakToday?:number;
  reservedBytes?: number;
  freeBytes?: number;
  writesHeld?: boolean;
  maxFileBytes?: number;
  microsPerGiBMonth?: number;
  bytes: number;
  quota: number;
  /** Whether a manager may make an edit link (ADR 0053 decision 24). */
  editLinks?: boolean;
  /** How many edit links turning them off would end. */
  editLinkCount?: number;
}

/** One row of Drive's activity (ADR 0053 decision 23): who did what to which record, and when. */
export interface DriveActivityRow {
  id: string;
  at: string;
  action: string;
  by: { kind: "user" | "agent" | "app" | "link" | "system"; name: string | null };
  target: string;
  targetName: string | null;
}

/** An app that opens a file (ADR 0053 decision 25), and its page for this one. */
export interface DriveOpener {
  action?: string;
  app: string;
  label: string;
  url: string;
}

export interface ChatMessage {
  id: string;
  from: "person" | "agent";
  text: string;
  at: string;
  /** A generative UI card under the words (GENUI.md wire contract): an OpenUI Lang program, never content to trust. */
  ui?: { type: "genui"; v: 1; program: string };
}

/** A piece of work an agent is doing or did, in any product: the record's shared card (ADR 0029 objects). */
export interface LiveWork {
  /** The record's URN; every row deep links through /l/<urn>. */
  urn: ObjectUrn;
  /** The product that holds the record (manifest app id). */
  app: string;
  /** The record's noun as the product declares it ("deal", "task", "call"). */
  kind: string;
  title: string;
  /** The card's run state (objects.ts `run`), plus `waiting` when a held call blocks it. */
  state: "queued" | "running" | "waiting" | "succeeded" | "failed" | "canceled";
  agent: { id: string; name: string };
  startedAt: string;
  updatedAt: string;
  /** Steps the run declared and how many are done, when it declared them. */
  steps: { done: number; total: number } | null;
  spendMicros: number;
}

export interface Home {
  waiting: Approval[];
  /** Agents the viewer owns or may use, for the counts and the spend table. */
  agents: Agent[];
  /** Work across products, newest first. */
  work: LiveWork[];
  /** Events since the viewer last opened Home. */
  changes: WorkItem[];
  /** The billing period so far. */
  spend: { periodStart: string; periodSpendMicros: number; lastPeriodSpendMicros: number; budgetMicros: number | null; balanceMicros: number };
  /** Claims graded in the last 30 days, across the viewer's agents (ADR 0030). */
  claims: Scorecard;
  /** First-run steps, each derived from platform state (never a stored checklist). */
  setup: { agents: boolean; connections: boolean; budget: boolean };
  /** Admin view only: what went wrong in the period. */
  exceptions: { id: string; kind: "denied" | "missed_claim" | "over_budget" | "connection_failed"; text: string; at: string; href: string }[];
}

/** The AI clients setup can connect (the site kit's install rows), and what setup knows about this workspace:
 * Accounts' own shape (ADR 0051), read from the platform, never a stored checklist. */
export type { AiClient } from "@admetos/contracts";
export type SetupState = WorkspaceSetup;

export interface SetupInput {
  workspaceName: string;
  products: string[];
  agent: { name: string; orb: number } | null;
  client: AiClient | null;
  invites: string[];
}

/** One thing setup did, and where it can be changed afterwards. */
export interface SetupLedgerEntry {
  code: "workspace_named" | "products_installed" | "agent_created" | "client_chosen" | "people_invited";
  value: string;
  href: string;
}
