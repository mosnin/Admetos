// Platform records to the app's shapes (src/client/types.ts). Pure, so the mapping is tested without a
// network. Anything the platform record does not hold is left empty, never guessed.
import type { Page } from "../src/client/port";
import type { DriveCaller, DriveFile, DriveFolder, DriveListing, DriveShare, DriveSpace, PersonConnections, WorkspaceMembers } from "@admetos/contracts";
import type { Connection, ConnectionProvider, DriveFileDetail, DriveItem, DriveShareView, DriveSpaceChoice, Member, SetupInput, Team, SetupLedgerEntry, SetupState, Viewer, Wallet, WorkItem } from "../src/client/types";
import { setupLedger } from "../src/lib/onboarding/ledger";
import type { SessionRecord } from "./vault";

const CREDIT_MICROS = 1_000;

/** Personal spaces have an unchosen `p-` + 12 character slug (Accounts org.ts). Chrome only: until the org
 * claim says `personal` (ADR 0051 asks Accounts for it), this decides whether team chrome is drawn. */
export const looksPersonal = (slug: string) => /^p-[a-z0-9]{12}$/.test(slug);

export function viewerOf(r: SessionRecord): Viewer {
  const role = r.org?.role === "owner" || r.org?.role === "admin" ? r.org.role : "member";
  const workspace = r.org
    ? { id: r.org.id, slug: r.org.slug, name: r.org.name, personal: r.org.personal || (!r.filesChecked && looksPersonal(r.org.slug)), role: role as Viewer["workspace"]["role"] }
    : { id: "", slug: "", name: "", personal: true, role: "owner" as const };
  return { person: { id: r.sub, name: r.name, email: r.email }, workspace, workspaces: [workspace] };
}

interface Activity {
  id: string;
  type: string;
  source: string;
  subject?: string | null;
  time: string;
  actortype: "user" | "agent" | "app" | "system" | string;
  traceId?: string | null;
}

const appOf = (source: string) => /^(?:https?:\/\/)?([a-z][a-z0-9-]*)/.exec(source.replace(/^urn:admetos:app:/, ""))?.[1] ?? source;

export function toWorkPage(body: { activity: unknown[] }, filter: string | null): Page<WorkItem> {
  const items: WorkItem[] = [];
  for (const raw of body.activity as Activity[]) {
    const app = appOf(raw.source);
    const kind = raw.actortype === "agent" ? "agent" : raw.actortype === "user" ? "user" : "system";
    // Activity never names who acted (events spec: actor id stays in the store), so "mine" is not
    // answerable here yet and returns nothing rather than everything.
    if (filter === "agents" && kind !== "agent") continue;
    if (filter === "mine") continue;
    items.push({
      id: raw.id,
      time: raw.time,
      app,
      type: raw.type.replace(/^com\.admetos\.[a-z0-9-]+\./, ""),
      subject: (raw.subject ?? null) as WorkItem["subject"],
      title: null,
      actor: { kind, name: null },
      traceId: raw.traceId ?? null,
    });
  }
  return { items, next: null };
}

interface BillingWallet {
  wallet: { balanceMicros: number; availableMicros: number };
  budgets: { id: string; subject: { kind: "org" } | { kind: "app"; app: string } | { kind: "agent"; agentId: string }; window: "day" | "month" | "total"; limitCredits: number | null; usedMicros: number }[];
}
interface BillingLedger {
  entries: { id: string; kind: string; amountMicros: number; agentId: string | null; app: string | null; description: string | null; at: string }[];
}

export function toWallet(w: BillingWallet, l: BillingLedger): Wallet {
  const usage = l.entries.filter((e) => e.kind === "usage" || e.kind === "capture");
  const byAgent = new Map<string, number>();
  for (const e of usage) if (e.agentId) byAgent.set(e.agentId, (byAgent.get(e.agentId) ?? 0) + Math.abs(e.amountMicros));
  return {
    balanceMicros: w.wallet.balanceMicros,
    // Billing has no period total yet: this is the sum of the recent page, labelled as such by the screen.
    periodSpendMicros: usage.reduce((n, e) => n + Math.abs(e.amountMicros), 0),
    periodStart: l.entries.at(-1)?.at ?? new Date().toISOString(),
    byAgent: [...byAgent].map(([id, spendMicros]) => ({ agent: { id, name: id }, spendMicros })),
    budgets: w.budgets
      .filter((b) => b.limitCredits !== null)
      .map((b) => ({
        id: b.id,
        scope: b.subject.kind === "org" ? "Whole workspace" : b.subject.kind === "app" ? `App ${b.subject.app}` : `Agent ${b.subject.agentId}`,
        limitMicros: (b.limitCredits ?? 0) * CREDIT_MICROS,
        usedMicros: b.usedMicros,
        period: b.window,
      })),
    ledger: l.entries
      .filter((e) => e.kind === "usage" || e.kind === "capture" || e.kind === "topup" || e.kind === "reversal" || e.kind === "import")
      .map((e) => ({ id: e.id, at: e.at, kind: e.kind === "topup" || e.kind === "import" ? ("topup" as const) : e.kind === "reversal" ? ("refund" as const) : ("charge" as const), amountMicros: e.amountMicros, memo: e.description ?? (e.app ? `Used in ${e.app}` : "Usage") })),
  };
}

/** The person as Drive's caller (ADR 0053): the org and role the session's ID token carried. null: no workspace. */
export function driveCallerOf(r: SessionRecord): DriveCaller | null {
  if (!r.org) return null;
  const v = viewerOf(r);
  return { orgId: r.org.id, userId: r.sub, role: v.workspace.role, personal: v.workspace.personal };
}

/** Who the collab service sees: the signed-in person in the session's workspace, by the name others will read. */
export interface CollabPrincipal {
  orgId: string;
  id: string;
  kind: "person";
  role: "owner" | "admin" | "member";
  name: string;
}

export function collabPrincipalOf(r: SessionRecord): CollabPrincipal | null {
  if (!r.org) return null;
  const role = r.org.role === "owner" || r.org.role === "admin" ? r.org.role : "member";
  return { orgId: r.org.id, id: r.sub, kind: "person", role, name: r.name };
}

/** What a file is, from the type Drive found in its bytes. */
export function driveKind(mediaType: string): DriveItem["kind"] {
  const t = mediaType.toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (/csv|json|spreadsheet|excel|tab-separated|parquet|sqlite/.test(t)) return "data";
  if (/javascript|typescript|x-python|x-sh|x-c|x-rust|x-go|x-java|yaml|toml|xml/.test(t)) return "code";
  if (t.startsWith("text/") || /pdf|msword|wordprocessing|presentation|rtf|epub/.test(t)) return "document";
  return "other";
}

const appOfSpace = (space: DriveFile["space"]) => (space.kind === "app" ? space.appId : "drive");

// The account ID is deliberately absent from the browser shape. Mark the
// signed-in author here so a matching display name never implies identity.
function driveAuthor(
  actor: DriveFile["createdBy"] | undefined,
  viewer: { id: string; name: string } | undefined,
  people: PeopleNames,
): DriveItem["by"] {
  if (!actor) return { kind: "user", name: null };
  if (actor.type !== "user") return { kind: actor.type, name: actor.type === "app" ? actor.id : null };
  if (viewer && actor.id === viewer.id) return { kind: "user", name: viewer.name, self: true };
  return { kind: "user", name: people?.get(actor.id) ?? null };
}

export function toDriveFolderItem(f: DriveFolder, trash = false, viewer?: { id: string; name: string }, people: PeopleNames = null): DriveItem {
  return { id: f.id, urn: f.urn as DriveItem["urn"], name: f.name, kind: "folder", ...(f.limited?{limited:f.limited}:{}),sizeBytes: null, app: appOfSpace(f.space), updatedAt: f.updatedAt ?? f.createdAt, by: driveAuthor(f.createdBy, viewer, people), ...(trash && f.trashedAt ? { trashedAt: f.trashedAt } : {}), ...where(f.space, f.parentId, viewer?.id) };
}

export function toDriveFileItem(f: DriveFile, viewer: { id: string; name: string }, trash = false, people: PeopleNames = null): DriveItem {
  return {
    id: f.id,
    urn: f.urn as DriveItem["urn"],
    name: f.name,
    kind: driveKind(f.mediaType),
    mediaType: f.mediaType,
    versionId: f.versionId,
    sizeBytes: f.bytes,
    app: appOfSpace(f.space),
    updatedAt: f.updatedAt,
    by: driveAuthor(f.createdBy, viewer, people),
    ...(trash && f.trashedAt ? { trashedAt: f.trashedAt } : {}),
    ...(f.thumbnail ? { thumbnail: true as const } : {}),
    ...where(f.space, f.folderId, viewer.id),
  };
}

/** A space as the page names it: the workspace's, the viewer's own, or a team's by its id. */
export function spaceChoice(space: Exclude<DriveSpace, { kind: "app" }>): DriveSpaceChoice {
  return space.kind === "team" ? `team:${space.teamId}` : space.kind;
}

/** A shared folder must never be described as the viewer's "Only me" root. */
export function folderLocation(space: DriveSpace, person?: string): { app?: string; sharedSpace?: true; space?: DriveSpaceChoice } {
  if (space.kind === "app") return { app: space.appId };
  if (space.kind === "private" && person && space.userId !== person) return { sharedSpace: true };
  return { space: spaceChoice(space) };
}

function where(space: DriveSpace, folder: string | null, person?: string) {
  return { ...folderLocation(space, person), folder };
}

/**
 * A Drive listing in the app's shape: folders first, then files, newest first within each. The trash view
 * keeps what is trashed (and only that); every other view drops it. A blocked file is never listed.
 */
export function toDriveItems(l: DriveListing, viewer: { id: string; name: string }, opts: { trash?: boolean; people?: PeopleNames } = {}): DriveItem[] {
  const trash = opts.trash === true;
  const folders = l.folders.filter((f) => Boolean(f.trashedAt) === trash).map((f) => toDriveFolderItem(f, trash, viewer, opts.people));
  const files = l.files.filter((f) => Boolean(f.trashedAt) === trash && f.scan !== "blocked").map((f) => ({
    ...toDriveFileItem(f, viewer, trash, opts.people),
    ...(!trash && f.scan === "clean" && f.excerpt ? { sample: f.excerpt.slice(0, 320) } : {}),
  }));
  const newest = (a: DriveItem, b: DriveItem) => (trash ? (b.trashedAt ?? "").localeCompare(a.trashedAt ?? "") : b.updatedAt.localeCompare(a.updatedAt));
  const readOnly = new Set(l.readOnly);
  const commentOnly = new Set(l.commentOnly);
  const order = new Map(l.order?.map((id, i) => [id, i]));
  const items = [...folders.sort(newest), ...files.sort(newest)];
  if (order.size) items.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  return items.map((item) => ({ ...item, ...(l.libraryRoles?.[item.id]?{libraryRole:l.libraryRoles[item.id]}:{}), ...l.preferences?.[item.id], ...(l.matches?.[item.id]?{match:l.matches[item.id]}:{}), ...(l.labels?.[item.id]?{labels:l.labels[item.id]}:{}), ...(l.locations?.[item.id]===null?{folder:undefined,restrictedParent:true as const}:l.locations?.[item.id]?{parentName:l.locations[item.id]!.name}:l.folder && item.folder===l.folder.id?{parentName:l.folder.name}:{}), ...(l.textLocations?.[item.id]?{textLocation:l.textLocations[item.id]}:{}), ...(l.moments?.[item.id]?{moment:l.moments[item.id]}:{}), ...(l.snippets?.[item.id] ? { snippet: l.snippets[item.id] } : {}), ...(commentOnly.has(item.id) ? { commentOnly: true } : {}), ...((l.readOnly === undefined && l.writable === false) || readOnly.has(item.id) ? { readOnly: true } : {}) }));
}

/** A share as the sheet draws it: the viewer's own workspace by name, anyone else by id, a link by its end. */
/** People by id, for naming Drive shares: Accounts' members (ADR 0051), or null when Accounts did not answer. */
export type PeopleNames = (ReadonlyMap<string, string> & { roles?: ReadonlyMap<string,DriveCaller["role"]> }) | null;

/** A person no longer in the workspace: Drive keeps their share, Accounts no longer names them. */
export const FORMER_MEMBER = "Former member";

/** The workspace's people as a name per person id, for naming shares. Invitations are not people yet. */
export function peopleNames(w: WorkspaceMembers): Map<string, string> {
  const roles=new Map(w.members.map(m=>[m.userId,m.role]));
  return Object.assign(new Map(w.members.map((m) => [m.userId, m.name || m.email])),{roles});
}

/**
 * A share as the sheet draws it. A person is named from the members list: the viewer always (their own
 * name is in the session), anyone else from `people`, and "Former member" when the list does not hold them.
 * With no list (Accounts did not answer) nobody but the viewer is named. Agents are not named yet.
 */
export function toDriveShare(s: DriveShare, workspace: { id: string; name: string }, people: PeopleNames = null, viewer?: { id: string; name: string }): DriveShareView {
  const g = s.grantee;
  const ref = g.kind === "team" ? g.teamId : g.kind === "person" ? g.userId : g.kind === "agent" ? g.agentId : g.kind === "workspace" ? g.orgId : null;
  const name =
    g.kind === "workspace" && g.orgId === workspace.id
      ? workspace.name
      : g.kind === "person"
        ? g.userId === viewer?.id && viewer.name
          ? viewer.name
          : people
            ? (people.get(g.userId) ?? FORMER_MEMBER)
            : null
        : null;
  return { id: s.id, kind: g.kind, ref, name, role: s.role, expiresAt: s.expiresAt };
}

/**
 * Accounts' members answer as the members page reads it. Accounts keeps no presence, so only the viewer is
 * here now; last activity comes through only where Accounts gave it (owners and admins), and invitations
 * become invited rows.
 */
export function toMembers(w: WorkspaceMembers, viewerId: string): { members: Member[]; teams: Team[]; agents?: WorkspaceMembers["agents"] } {
  const members: Member[] = w.members.map((m) => ({
    id: m.userId,
    name: m.name || m.email,
    email: m.email,
    role: m.role,
    teams: m.teams,
    online: m.userId === viewerId,
    ...(m.lastActiveAt !== undefined ? { lastSeenAt: m.lastActiveAt } : {}),
  }));
  for (const i of w.invitations ?? []) members.push({ id: i.id, name: i.email, email: i.email, role: i.role, teams: [], online: false, lastSeenAt: null, invited: true });
  return { members, ...(w.agents ? { agents: w.agents } : {}), teams: w.teams.map((t) => ({ id: t.id, name: t.name, members: t.members })) };
}

export function toDriveDetail(f: DriveFile & { libraryRole?:import("@admetos/contracts").FileLibraryRole;delivery?:import("@admetos/contracts").DeliveryFlags;external?:DriveFileDetail["external"];writable?: boolean; versions: { id: string; version: number; bytes: number; mediaType?: string; createdAt: string; editor?:import("@admetos/contracts").FileVersionInfo["editor"]; note?:import("@admetos/contracts").FileVersionInfo["note"]; retained?:import("@admetos/contracts").FileVersionInfo["retained"]; removable?:boolean }[]; shares: DriveShare[] }, viewer: { id: string; name: string }, workspace: { id: string; name: string }, people: PeopleNames = null): DriveFileDetail {
  return {
    ...(f.external?{external:f.external}:{}),
    ...(f.delivery?{delivery:f.delivery}:{}),
    item: { ...toDriveFileItem(f, viewer, true, people), ...(f.libraryRole?{libraryRole:f.libraryRole}:{}), ...(f.external?{space:undefined,sharedSpace:true as const,folder:undefined}:{}), ...(f.writable === false ? { readOnly: true } : {}) },
    mediaType: f.mediaType,
    version: f.version,
    excerpt: f.excerpt,
    versions: f.versions.map((v) => ({ id: v.id, version: v.version, bytes: v.bytes, mediaType: v.mediaType, at: v.createdAt, current: v.id === f.versionId, ...(v.editor?{editor:v.editor.type==="user"?(v.editor.id===viewer.id?"You":people?.get(v.editor.id??"")??"Contributor"):v.editor.type==="link"?"Edit link":v.editor.type==="agent"?"Agent":"Connected app"}:{}), ...(v.note?{note:v.note}:{}), ...(v.retained ? { retained:v.retained } : {}), ...(v.removable ? { removable:true } : {}) })),
    shares: f.shares.map((s) => toDriveShare(s, workspace, people, viewer)),
  };
}

/**
 * Setup's answer as the screen reads it (ADR 0051): Accounts' state, and the ledger of what was done.
 * Only products Accounts actually turned on are claimed; one this deployment does not offer is left out.
 */
export function toSetupResult(input: SetupInput, state: SetupState): { state: SetupState; ledger: SetupLedgerEntry[] } {
  return { state, ledger: setupLedger({ ...input, products: input.products.filter((p) => state.products.includes(p)) }, state) };
}

const DIRECT: ReadonlySet<string> = new Set<ConnectionProvider>(["github", "vercel", "cloudflare"]);

/**
 * The person's connections from Accounts (ADR 0035, 0051), as the screen draws them. A member's own
 * connection, which an owner or admin sees on Accounts' page, is left out: this screen says only
 * "you" or "the workspace", and naming the wrong owner would be worse than not listing it.
 */
export function toConnections(body: PersonConnections): Connection[] {
  return body.connections.flatMap((c): Connection[] => {
    if (c.owner === "member") return [];
    return [
      {
        id: c.id,
        provider: c.direct && DIRECT.has(c.toolkit) ? (c.toolkit as ConnectionProvider) : "composio",
        toolkit: c.toolkit,
        label: c.name,
        account: c.account ?? null,
        owner: c.owner === "me" ? "me" : "workspace",
        status: c.status,
        grants: c.grants.map((g) => ({ kind: g.grantee.kind, id: g.grantee.kind === "members" ? "members" : g.grantee.id, name: g.name })),
        connectedAt: new Date(c.createdAt).toISOString(),
      },
    ];
  });
}
