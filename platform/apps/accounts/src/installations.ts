import { APIError } from "better-auth/api";
import type { DBAdapter } from "better-auth";
import {
  ACCOUNTS_APP,
  APP_ROLE,
  OrgClaim,
  PERSON_SCOPES,
  SCOPES,
  ToolPolicyDeclaration,
  canonicalJson,
  McpDestination,
  MCP_STATELESS_VERSION,
  filterCovers,
  isPlatformMeter,
  isPlatformPublisher,
  pendingToolChanges,
  toolChanges,
  type InstallationGrant,
  type RemovedInstallationGrant,
  type Scope,
  type ToolChange,
} from "@admetos/contracts";
import { clientAppMetadata } from "./apps.js";
import { findOrgClaim, type Db } from "./org.js";

/**
 * Installations (ADR 0010): an org admin's grant of an app's declared scopes
 * to that org. A manifest only declares; an active installation is what lets
 * the app's backend act in the org with no user present (client credentials,
 * bus.ts `machineGrant`).
 *
 * One row per (org, app), enforced by a unique index: installing again
 * reactivates the row with the scopes the app declares now, removing marks it
 * removed. There is never more than one active installation per (org, app).
 */

export const INSTALLATION_STATUS = { active: "active", removed: "removed" } as const;
export type InstallationStatus = (typeof INSTALLATION_STATUS)[keyof typeof INSTALLATION_STATUS];

export interface Installation {
  id: string;
  organizationId: string;
  appId: string;
  /** Granted at install: the app's machine scopes as declared then. Never wider than its manifest. */
  scopes: Scope[];
  /** Granted at install: the event types the app may receive, its manifest's subscribes then. Null on older rows. */
  subscribes?: string[] | null;
  /**
   * Granted at install: the manifest's tool declarations then (ADR 0026), the
   * pin the gateway checks calls against. Null on rows from before pins were
   * recorded, which pin nothing: every tool is a change for an admin.
   */
  tools?: ToolPolicyDeclaration[] | null;
  /** Serialized review, absent on installations made before ADR 0080. */
  mcpGrant?: string | null;
  status: InstallationStatus;
  installedBy: string;
  createdAt: Date;
  updatedAt: Date;
  removedAt?: Date | null;
  removedBy?: string | null;
}

type Writable = Pick<DBAdapter, "findOne" | "findMany" | "create" | "update">;

/**
 * The scopes an installation can grant: the app's declared scopes, less the
 * ones only a person holds (`PERSON_SCOPES`): an app's backend has no user to
 * sign in, profile, email or offline session for, and an unattended backend
 * never manages the org that installed it (`org:admin`).
 */
export function machineScopes(declared: readonly string[]): Scope[] {
  return [...new Set(declared)].filter((s): s is Scope => Object.hasOwn(SCOPES, s) && !(PERSON_SCOPES as readonly string[]).includes(s));
}

// Product lookups need no OAuth client secrets, callbacks or signing
// material. Use the same projection for paged and targeted reads.
const APP_COLUMNS = ["clientId", "softwareId", "name", "scopes", "metadata", "disabled"];

/** The app's web (confidential) client: its name, declared scopes, subscribe filters, agent scopes, MCP endpoint and first-party flag, by manifest id. */
export async function findApp(
  db: Db,
  appId: string,
): Promise<
  | {
      appId: string;
      name: string;
      clientId: string;
      scopes: string[];
      subscribes: string[];
      firstParty: boolean;
      agentScopes?: Scope[];
      mcpUrl?: string;
      mcpProtocolVersion?: typeof MCP_STATELESS_VERSION;
      mcpTools?: ToolPolicyDeclaration[];
    }
  | undefined
> {
  const client = await db.findOne<AppClient>({
    model: "oauthClient", select: [...APP_COLUMNS],
    where: [
      { field: "softwareId", value: appId },
      { field: "applicationType", value: "web" },
    ],
  });
  return appRecord(client, appId);
}

type AppClient = { clientId: string; softwareId?: string | null; name?: string | null; scopes?: unknown; metadata?: unknown; disabled?: boolean | null };

export function appRecord(client: AppClient | null | undefined, appId: string) {
  const meta = client && !client.disabled ? clientAppMetadata(client.metadata) : undefined;
  if (!client || !meta || meta.appId !== appId) return undefined;
  const agentScopes = meta.agentScopes ? machineScopes(meta.agentScopes) : undefined;
  return {
    appId,
    name: client.name ?? appId,
    clientId: client.clientId,
    scopes: list(client.scopes),
    subscribes: meta.subscribes ?? [],
    firstParty: meta.firstParty,
    ...(agentScopes ? { agentScopes } : {}),
    ...(meta.mcpUrl ? { mcpUrl: meta.mcpUrl } : {}),
    ...(meta.mcpProtocolVersion ? { mcpProtocolVersion: meta.mcpProtocolVersion } : {}),
    ...(meta.mcpTools ? { mcpTools: meta.mcpTools } : {}),
  };
}

const REGISTRATION_BATCH = 80;

/** Bulk lookup with the same disabled, application type and manifest-id
 * checks as findApp. Keep each IN list under D1's 100 parameter limit. */
export async function installedApps(db: Db, installations: readonly Pick<Installation, "appId">[]) {
  const out = new Map<string, NonNullable<ReturnType<typeof appRecord>>>();
  for (let i = 0; i < installations.length; i += REGISTRATION_BATCH) {
    const ids = installations.slice(i, i + REGISTRATION_BATCH).map((r) => r.appId);
    const rows = await db.findMany<AppClient>({
      model: "oauthClient", select: [...APP_COLUMNS],
      where: [{ field: "softwareId", operator: "in", value: ids }, { field: "applicationType", value: "web" }],
      limit: ids.length,
    });
    for (const row of rows) {
      if (!row.softwareId) continue;
      const app = appRecord(row, row.softwareId);
      if (app) out.set(app.appId, app);
    }
  }
  return out;
}

/** An org by id or slug. */
export async function findOrg(db: Db, idOrSlug: string): Promise<{ id: string; slug: string; name: string; metadata?: unknown } | undefined> {
  if (!idOrSlug) return undefined;
  type Row = { id: string; slug: string; name: string; metadata?: unknown };
  return (
    (await db.findOne<Row>({ model: "organization", where: [{ field: "id", value: idOrSlug }] })) ??
    (await db.findOne<Row>({ model: "organization", where: [{ field: "slug", value: idOrSlug }] })) ??
    undefined
  );
}

/** Whether the user may install and remove apps in the org: owners and admins, never members. */
export async function canManageApps(db: Db, orgId: string, userId: string): Promise<boolean> {
  const role = (await findOrgClaim(db, orgId, userId))?.role;
  return role === "owner" || role === "admin";
}

export async function findInstallation(db: Db, orgId: string, appId: string): Promise<Installation | undefined> {
  const row = await db.findOne<Installation>({
    model: "appInstallation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "appId", value: appId },
    ],
  });
  return row ? fromRow(row) : undefined;
}

export async function activeInstallation(db: Db, orgId: string, appId: string): Promise<Installation | undefined> {
  const row = await findInstallation(db, orgId, appId);
  return row?.status === INSTALLATION_STATUS.active ? row : undefined;
}

async function installationPage(db: Db, orgId: string, after: string | undefined, limit: number): Promise<Installation[]> {
  const rows = await db.findMany<Installation>({
    model: "appInstallation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "status", value: INSTALLATION_STATUS.active },
      ...(after ? [{ field: "appId", operator: "gt" as const, value: after }] : []),
    ],
    sortBy: { field: "appId", direction: "asc" },
    limit,
  });
  return rows.map(fromRow);
}

export async function listInstallations(db: Db, orgId: string): Promise<Installation[]> {
  const result: Installation[] = [];
  for (;;) {
    const rows = await installationPage(db, orgId, result.at(-1)?.appId, 256);
    result.push(...rows);
    if (rows.length < 256) return result;
  }
}

/** Stream reviewed and unreviewed installations to Accounts in one
 * registration batch at a time. A disabled or unknown client keeps its
 * installed id visible to the administrator, without gaining authority. */
export async function* installationEntries(db: Db, orgId: string) {
  let after: string | undefined;
  for (;;) {
    const block = await installationPage(db, orgId, after, REGISTRATION_BATCH);
    const clients = await installedApps(db, block);
    for (const installation of block) yield { installation, app: clients.get(installation.appId) };
    if (block.length < REGISTRATION_BATCH) return;
    after = block.at(-1)!.appId;
  }
}

export async function installedAppNames(db: Db, orgId: string) {
  const names = new Map<string, string>();
  for await (const { installation, app } of installationEntries(db, orgId)) {
    names.set(installation.appId, app?.name ?? installation.appId);
  }
  return names;
}

/** An installation row as the adapter returns it: arrays may be JSON text, and `tools` always is. */
function fromRow(row: Installation): Installation {
  return { ...row, scopes: list(row.scopes) as Scope[], subscribes: row.subscribes == null ? null : list(row.subscribes), tools: pinned(row.tools) };
}

/** The pinned declarations of a row: null when none were recorded, and only declarations that still parse. */
export function pinned(raw: unknown): ToolPolicyDeclaration[] | null {
  if (raw == null) return null;
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? v.flatMap((d) => {
    const parsed = ToolPolicyDeclaration.safeParse(d);
    return parsed.success ? [parsed.data] : [];
  }) : [];
}

/** Every active installation of one app, across orgs. */
export async function installationsOfApp(db: Db, appId: string): Promise<Installation[]> {
  const rows = await db.findMany<Installation>({
    model: "appInstallation",
    where: [
      { field: "appId", value: appId },
      { field: "status", value: INSTALLATION_STATUS.active },
    ],
  });
  return rows.map(fromRow);
}

type Registration = NonNullable<Awaited<ReturnType<typeof findApp>>>;
type Destination = Pick<Registration, "mcpUrl" | "mcpProtocolVersion" | "agentScopes">;

/** The same per-installation grant at agent issuance and delegated reads.
 * An app without a product endpoint can still declare agent scopes. */
export function installedAgentScopes(
  installation: { scopes: readonly string[]; mcpGrant?: string | null },
  app: Destination & { scopes: readonly string[] },
): Scope[] {
  const grant = app.mcpUrl ? reviewedMcp(installation, app) : app.agentScopes;
  return (grant ?? []).filter(scope => installation.scopes.includes(scope) && app.scopes.includes(scope));
}

function grant(app: Destination): string | null {
  if (!app.mcpUrl) return null;
  return canonicalJson({ v: 1, url: McpDestination.parse(app.mcpUrl), protocolVersion: app.mcpProtocolVersion, agents: [...new Set(app.agentScopes ?? [])].sort() });
}

/** Return only agent scopes in the review and current registration. Null
 * closes the MCP route for everyone, including people, on any URL change.
 * A legacy or corrupt review is never inferred from today's registration. */
export function reviewedMcp(installation: Pick<Installation, "mcpGrant">, app: Destination): Scope[] | null {
  if (!app.mcpUrl || !installation.mcpGrant) return null;
  try {
    const saved = JSON.parse(installation.mcpGrant);
    if (saved?.v !== 1 || saved.url !== app.mcpUrl || !Array.isArray(saved.agents)) return null;
    if (grant({ mcpUrl: app.mcpUrl, mcpProtocolVersion: app.mcpProtocolVersion, agentScopes: machineScopes(saved.agents) }) !== installation.mcpGrant) return null;
    return (app.agentScopes ?? []).filter(s => saved.agents.includes(s));
  } catch {
    return null;
  }
}

/** Bind the displayed registration, including where delegated tokens go,
 * to the subsequent form submission. A tool approval is additionally tied
 * to one specific active installation and its previous pin. */
export async function reviewDigest(app: Registration, installed?: Installation): Promise<string> {
  const body = canonicalJson({
    v: 1, app: app.appId, client: app.clientId, name: app.name, scopes: [...app.scopes].sort(),
    events: [...app.subscribes].sort(), grant: grant(app), tools: app.mcpTools ?? [],
    ...(installed ? { pin: [installed.id, installed.mcpGrant, installed.tools, installed.updatedAt.getTime()] } : {}),
  });
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return "sha256:" + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

export async function installedTools(installation: Installation, app: Registration) {
  const pin = installation.tools ?? [];
  const current = app.mcpTools ?? [];
  const route = grant(app);
  const moved = route !== (installation.mcpGrant ?? null);
  const pending = pendingToolChanges(pin, current);
  if (!moved && !pending.length) return;
  return {
    pending,
    ...(moved ? { route: { from: installation.mcpGrant ?? "No previous review", to: route ?? "Disabled" } } : {}),
    digest: await reviewDigest(app, installation),
  };
}

export type ToolApproval = { ok: true; changes: ToolChange[]; routeChanged: boolean } | { ok: false; reason: "not_installed" | "stale" | "nothing_pending" };

export async function approveTools(db: Writable, input: { orgId: string; appId: string; digest: string; by: string }): Promise<ToolApproval> {
  const [installation, app] = await Promise.all([activeInstallation(db, input.orgId, input.appId), findApp(db, input.appId)]);
  if (!installation || !app) return { ok: false, reason: "not_installed" };
  const current = app.mcpTools ?? [];
  if ((await reviewDigest(app, installation)) !== input.digest) return { ok: false, reason: "stale" };
  const changes = toolChanges(installation.tools ?? [], current);
  const mcpGrant = grant(app);
  const routeChanged = mcpGrant !== (installation.mcpGrant ?? null);
  if (!changes.length && installation.tools && !routeChanged) return { ok: false, reason: "nothing_pending" };
  const changed = await db.update({
    model: "appInstallation",
    where: [
      { field: "id", value: installation.id },
      { field: "status", value: INSTALLATION_STATUS.active },
      { field: "updatedAt", value: installation.updatedAt },
    ],
    update: { tools: JSON.stringify(current), mcpGrant, updatedAt: new Date(Math.max(Date.now(), installation.updatedAt.getTime() + 1)) },
  });
  return changed ? { ok: true, changes, routeChanged } : { ok: false, reason: "stale" };
}

/**
 * What the app's installation in the org lets it do on the event bus, as the
 * bus asks it on every check (index.ts `InstallationDirectory`, specs/events.md
 * "Installations"). Null when the app is not installed there, removed, or no
 * longer registered. `subscribes` is the filters granted at install that the
 * manifest still declares: a manifest that narrows takes effect at once, one
 * that widens needs the workspace to install again. Without `events:subscribe`
 * among the granted scopes it is empty.
 */
export async function installationGrant(db: Db, orgId: string, appId: string): Promise<InstallationGrant | null> {
  const grant = await installedGrant(db, orgId, appId);
  // A platform publisher publishes its own namespace in every workspace, installed or not (specs/events.md, "Platform publishers").
  // Accounts publishes about workspaces it has deleted too (organization.deleted), so only billing needs the workspace to exist.
  if (!(await isPlatformPublisherApp(db, appId)) || (appId !== ACCOUNTS_APP && !(await findOrg(db, orgId)))) return grant;
  if (!grant) return { scopes: [...PLATFORM_PUBLISHER_SCOPES], subscribes: [] };
  return grant.scopes.includes("events:publish") ? grant : { ...grant, scopes: [...grant.scopes, "events:publish"] };
}

/** What a platform meter holds at billing in every workspace without an installation (ADR 0033). */
export const PLATFORM_METER_SCOPES = ["wallet:charge"] as const;

/** Whether `appId` is a platform meter here: research when its registered client is first-party. */
export async function isPlatformMeterApp(db: Db, appId: string): Promise<boolean> {
  if (!isPlatformMeter(appId)) return false;
  return (await findApp(db, appId))?.firstParty === true;
}

/** What a platform publisher holds in every workspace without an installation. */
export const PLATFORM_PUBLISHER_SCOPES = ["events:publish"] as const;

/**
 * Whether `appId` is a platform publisher here: Accounts itself, or billing
 * when its registered client is first-party (a manifest cannot claim the id
 * otherwise, contracts `isReservedAppId`).
 */
export async function isPlatformPublisherApp(db: Db, appId: string): Promise<boolean> {
  if (appId === ACCOUNTS_APP) return true;
  if (!isPlatformPublisher(appId)) return false;
  return (await findApp(db, appId))?.firstParty === true;
}

async function installedGrant(db: Db, orgId: string, appId: string): Promise<InstallationGrant | null> {
  const [installation, app] = await Promise.all([activeInstallation(db, orgId, appId), findApp(db, appId)]);
  return installation && app ? grantOf(installation, app.subscribes) : null;
}

/** What an installation row grants on the bus, given the filters its app's manifest declares now. */
function grantOf(installation: Installation, declared: readonly string[]): InstallationGrant {
  const scopes: string[] = installation.scopes;
  if (!scopes.includes("events:subscribe")) return { scopes, subscribes: [] };
  // Rows installed before grants were recorded grant what the manifest declares now.
  const granted = installation.subscribes ?? declared;
  return { scopes, subscribes: granted.filter((g) => declared.some((d) => filterCovers(d, g))) };
}

/**
 * What the installation `installationId` granted when the workspace removed
 * it, for the bus's one final delivery to the removed app: the
 * `installation.removed` event about that installation (index.ts
 * `InstallationDirectory`, specs/events.md "Installations"). Null unless that
 * very installation is the app's in the org and is removed now: an app
 * installed again gets its events through `installationGrant` like any other,
 * and an id from another org or app answers nothing.
 */
export async function removedInstallationGrant(db: Db, orgId: string, appId: string, installationId: string): Promise<RemovedInstallationGrant | null> {
  const [installation, app] = await Promise.all([findInstallation(db, orgId, appId), findApp(db, appId)]);
  if (!installation || !app || installation.id !== installationId || installation.status !== INSTALLATION_STATUS.removed || !installation.removedAt) return null;
  return { ...grantOf(installation, app.subscribes), removedAt: new Date(installation.removedAt).getTime() };
}

/**
 * Install (or reinstall) an app in an org, granting its machine scopes and the
 * event types it subscribes to as declared now. The caller has already decided
 * `by` may do this.
 */
export async function install(
  db: Writable,
  input: Destination & { orgId: string; appId: string; declared: readonly string[]; subscribes?: readonly string[]; tools?: readonly ToolPolicyDeclaration[]; by: string },
): Promise<Installation> {
  const scopes = machineScopes(input.declared);
  const subscribes = [...new Set(input.subscribes ?? [])];
  // The tool declarations are granted with the scopes: what the admin installed is what the gateway checks (ADR 0026).
  const tools = [...(input.tools ?? [])];
  const mcpGrant = grant(input);
  const now = new Date();
  const existing = await findInstallation(db, input.orgId, input.appId);
  if (existing) {
    const update = { scopes, subscribes, mcpGrant, tools: JSON.stringify(tools), status: INSTALLATION_STATUS.active, installedBy: input.by, updatedAt: now, removedAt: null, removedBy: null };
    await db.update({ model: "appInstallation", where: [{ field: "id", value: existing.id }], update });
    return { ...existing, ...update, tools };
  }
  const data = {
    organizationId: input.orgId,
    appId: input.appId,
    scopes,
    subscribes,
    tools: JSON.stringify(tools),
    mcpGrant,
    status: INSTALLATION_STATUS.active,
    installedBy: input.by,
    createdAt: now,
    updatedAt: now,
  };
  const row = await db.create<typeof data, Installation>({ model: "appInstallation", data: data as typeof data });
  return { ...row, scopes, subscribes, tools };
}

/**
 * Remove an app from an org. New machine tokens fail at once. Issued ones
 * still verify until they expire, but the event bus asks `installationGrant`
 * on every publish, subscribe and delivery, so on the bus they stop at once too.
 * The one thing the bus still sends the app is the `installation.removed`
 * event the caller publishes next (`removedInstallationGrant`).
 */
export async function uninstall(db: Writable, input: { orgId: string; appId: string; by: string }): Promise<boolean> {
  const row = await activeInstallation(db, input.orgId, input.appId);
  if (!row) return false;
  const now = new Date();
  await db.update({
    model: "appInstallation",
    where: [{ field: "id", value: row.id }],
    update: { status: INSTALLATION_STATUS.removed, removedAt: now, removedBy: input.by, updatedAt: now },
  });
  return true;
}

/**
 * The org claim of a machine token, checked after the provider has
 * authenticated the client: the named org (`org` parameter, id or slug) must
 * have an active installation of the client's app, and every scope being
 * issued must be among those it granted. Anything else refuses the token.
 */
export async function machineOrgClaim(db: Db, body: unknown, client: { metadata?: unknown }, scopes: readonly string[]): Promise<OrgClaim> {
  const appId = clientAppMetadata(client.metadata)?.appId;
  if (!appId) throw tokenError("unauthorized_client", "this client belongs to no app");
  const named = body && typeof body === "object" && "org" in body && typeof body.org === "string" ? body.org : "";
  if (!named) throw tokenError("invalid_request", "name the organization with the org parameter");
  const org = await findOrg(db, named);
  const installation = org ? await activeInstallation(db, org.id, appId) : undefined;
  // A platform publisher (billing) needs no installation to publish its own events (bus.ts machineGrant narrows it to the bus).
  if (org && !installation && scopes.length && scopes.every((s) => (PLATFORM_PUBLISHER_SCOPES as readonly string[]).includes(s)) && (await isPlatformPublisherApp(db, appId))) {
    return OrgClaim.parse({ id: org.id, slug: org.slug, name: org.name, role: APP_ROLE });
  }
  // A platform meter (research) needs none to charge the wallet (bus.ts machineGrant narrows it to billing).
  if (org && !installation && scopes.length && scopes.every((s) => (PLATFORM_METER_SCOPES as readonly string[]).includes(s)) && (await isPlatformMeterApp(db, appId))) {
    return OrgClaim.parse({ id: org.id, slug: org.slug, name: org.name, role: APP_ROLE });
  }
  if (!org || !installation) throw tokenError("invalid_grant", "the app is not installed in that organization");
  const ungranted = scopes.filter((s) => !(installation.scopes as string[]).includes(s));
  if (ungranted.length) throw tokenError("invalid_scope", `not granted by the installation: ${ungranted.join(" ")}`);
  return OrgClaim.parse({ id: org.id, slug: org.slug, name: org.name, role: APP_ROLE });
}

function tokenError(error: string, description: string): APIError {
  return new APIError("BAD_REQUEST", { error, error_description: description });
}

/** A string[] column as the adapter returns it: an array, or JSON text. */
export function list(value: unknown): string[] {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
