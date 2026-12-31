import { APIError } from "better-auth/api";
import type { DBAdapter } from "better-auth";
import {
  ACCOUNTS_APP,
  APP_ROLE,
  OrgClaim,
  PERSON_SCOPES,
  SCOPES,
  ToolPolicyDeclaration,
  argumentsHash,
  effectiveTools,
  filterCovers,
  isPlatformMeter,
  isPlatformPublisher,
  pendingToolChanges,
  toolChanges,
  toolsDigest,
  InstallationLifetime,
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
  /** Incremented by the database only on a return from removed to active. */
  generation: number;
  organizationId: string;
  appId: string;
  /** Granted at install: the app's machine scopes as declared then. Never wider than its manifest. */
  scopes: Scope[];
  /** Granted at install: the event types the app may receive, both kinds of receive filter at the time. Null on older rows. */
  subscribes?: string[] | null;
  /**
   * Granted at install: the manifest's tool declarations then (ADR 0026), the
   * pin the gateway checks calls against. Null on rows from before pins were
   * recorded, which pin nothing: every tool is a change for an admin.
   */
  tools?: ToolPolicyDeclaration[] | null;
  status: InstallationStatus;
  installedBy: string;
  createdAt: Date;
  updatedAt: Date;
  removedAt?: Date | null;
  removedBy?: string | null;
}

/** A concurrent change superseded an administrator's installation decision. */
export class InstallationChanged extends Error {
  constructor() { super("Installation changed during review"); }
}

function atObservation(row: Installation) {
  return [{ field: "id", value: row.id }, { field: "status", value: row.status },
    { field: "generation", value: row.generation }];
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

interface WebClient {
  clientId: string;
  softwareId: string;
  name?: string | null;
  scopes?: unknown;
  metadata?: unknown;
  disabled?: boolean | null;
}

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
      legacySubscribes?: string[];
      firstParty: boolean;
      agentScopes?: Scope[];
      mcpUrl?: string;
      mcpTools?: ToolPolicyDeclaration[];
    }
  | undefined
> {
  const client = await db.findOne<WebClient>({
    model: "oauthClient",
    where: [
      { field: "softwareId", value: appId },
      { field: "applicationType", value: "web" },
    ],
  });
  return webApp(appId, client);
}

function webApp(appId: string, client?: WebClient | null) {
  const meta = client && !client.disabled ? clientAppMetadata(client.metadata) : undefined;
  if (!client || !meta || meta.appId !== appId) return undefined;
  const agentScopes = meta.agentScopes ? machineScopes(meta.agentScopes) : undefined;
  return {
    appId,
    name: client.name ?? appId,
    clientId: client.clientId,
    scopes: list(client.scopes),
    subscribes: [...new Set([...(meta.subscribes ?? []), ...(meta.consumes ?? [])])],
    ...(meta.consumes?.length ? { legacySubscribes: meta.subscribes ?? [] } : {}),
    firstParty: meta.firstParty,
    ...(agentScopes ? { agentScopes } : {}),
    ...(meta.mcpUrl ? { mcpUrl: meta.mcpUrl } : {}),
    ...(meta.mcpTools ? { mcpTools: meta.mcpTools } : {}),
  };
}

/** Bind a browser's review to the same declarations that will be passed
 * to install(). This is a public comparison value, never authorization. */
export async function installationTerms(known: NonNullable<Awaited<ReturnType<typeof findApp>>>) {
  const { appId, name: appName, clientId, subscribes: events, firstParty, mcpTools = [] } = known;
  const scopes = machineScopes(known.scopes);
  const reviewedGrant = await argumentsHash({
    domain: "admetos.installation.review.v1", appId, appName, clientId, firstParty, scopes, events,
    tools: mcpTools, webhooks: known.legacySubscribes ?? events,
  });
  const tools = mcpTools.filter(t => t.effect !== "read").map(t => ({ name: t.name, effect: t.effect }));
  return { appId, appName, scopes, events, tools, reviewedGrant };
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

// Better Auth defaults an unspecified findMany limit to 100. Keyset reads also
// keep the follow-up registration query below the D1 bound on SQL parameters.
const DIRECTORY_PAGE = 64;
async function* activePages(db: Db, orgId: string) {
  let after: string | undefined;
  for (;;) {
    const rows: Installation[] = await db.findMany<Installation>({
      model: "appInstallation",
      where: [
        { field: "organizationId", value: orgId },
        { field: "status", value: INSTALLATION_STATUS.active },
        ...(after ? [{ field: "appId", operator: "gt" as const, value: after }] : []),
      ],
      limit: DIRECTORY_PAGE, sortBy: { field: "appId", direction: "asc" },
    });
    if (!rows.length) return;
    for (const row of rows) {
      if (!row.appId || (after && row.appId <= after)) throw new Error("Invalid application directory order");
      after = row.appId;
    }
    yield rows.map(fromRow);
    if (rows.length < DIRECTORY_PAGE) return;
  }
}

export async function listInstallations(db: Db, orgId: string): Promise<Installation[]> {
  const rows: Installation[] = [];
  for await (const page of activePages(db, orgId)) rows.push(...page);
  return rows;
}

/** Names in the published directory that have enabled registrations here.
 * An installation still goes through the full permission review in /install. */
export async function availableProducts(db: Db, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const clients = await db.findMany<WebClient>({
    model: "oauthClient",
    select: ["softwareId", "disabled", "metadata"],
    where: [
      { field: "softwareId", operator: "in", value: ids },
      { field: "applicationType", value: "web" },
    ],
    limit: ids.length + 1,
  });
  return new Set(clients.filter(c => !c.disabled && clientAppMetadata(c.metadata)?.appId === c.softwareId)
    .map(c => c.softwareId));
}

/** Current registrations for a workspace directory read. Each exchange still checks its own grant. */
export async function* installedProducts(db: Db, orgId: string) {
  for await (const page of activePages(db, orgId)) {
    const clients = await db.findMany<WebClient>({
      model: "oauthClient",
      select: ["softwareId", "name", "clientId", "scopes", "disabled", "metadata"],
      where: [
        { field: "softwareId", operator: "in", value: page.map((item) => item.appId) },
        { field: "applicationType", value: "web" },
      ],
      limit: page.length + 1,
    });
    const byApp = new Map(clients.map((client) => [client.softwareId, client]));
    // The registrar maintains one web client per id. On inconsistent data use
    // the exchange path for this page, including any rows displaced by duplicates.
    const ambiguous = byApp.size !== clients.length;
    for (const installation of page) {
      const { appId } = installation;
      const app = ambiguous ? await findApp(db, appId) : webApp(appId, byApp.get(appId));
      if (app) yield { installation, app };
    }
  }
}

function fromRow(row: Installation): Installation {
  return { ...row, scopes: list(row.scopes) as Scope[], subscribes: row.subscribes == null ? null : list(row.subscribes), tools: pinnedTools(row.tools) };
}

/** The pinned declarations of a row: null when none were recorded, and only declarations that still parse. */
export function pinnedTools(raw: unknown): ToolPolicyDeclaration[] | null {
  if (raw == null) return null;
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? v.flatMap((d) => (ToolPolicyDeclaration.safeParse(d).success ? [ToolPolicyDeclaration.parse(d)] : [])) : [];
}

/**
 * The tool declarations an installation answers with (ADR 0026): the pin,
 * never looser than what the app declares now (`effectiveTools`), the
 * changes waiting for an org admin, and the digest of the app's current
 * declarations that an approval must name.
 */
export async function installedTools(
  installation: Pick<Installation, "tools">,
  current: readonly ToolPolicyDeclaration[],
): Promise<{ effective: ToolPolicyDeclaration[]; pending: ToolChange[]; digest: string }> {
  const pin = installation.tools ?? [];
  return { effective: effectiveTools(pin, current), pending: pendingToolChanges(pin, current), digest: await toolsDigest(current) };
}

/** What an approval did: the changes it accepted, or why it accepted none. */
export type ToolApproval = { ok: true; changes: ToolChange[] } | { ok: false; reason: "not_installed" | "stale" | "nothing_pending" };

/**
 * An org admin accepts the app's current tool declarations: the pin becomes
 * exactly what the app declares now. `digest` is what the admin was shown
 * (`installedTools`); if the app has registered again since, nothing changes.
 * The caller has already decided `by` may do this, and audits it.
 */
export async function approveTools(db: Writable, input: { orgId: string; appId: string; digest: string; by: string }): Promise<ToolApproval> {
  const [installation, app] = await Promise.all([activeInstallation(db, input.orgId, input.appId), findApp(db, input.appId)]);
  if (!installation || !app) return { ok: false, reason: "not_installed" };
  const current = app.mcpTools ?? [];
  if ((await toolsDigest(current)) !== input.digest) return { ok: false, reason: "stale" };
  const changes = toolChanges(installation.tools ?? [], current);
  if (!changes.length && installation.tools) return { ok: false, reason: "nothing_pending" };
  const accepted = await db.update({ model: "appInstallation", where: atObservation(installation),
    update: { tools: JSON.stringify(current), updatedAt: new Date() } });
  return accepted ? { ok: true, changes } : { ok: false, reason: "stale" };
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
  return installation && app ? grantOf(installation, app.subscribes, app.legacySubscribes) : null;
}

function lifetime({ id, generation }: Installation): InstallationLifetime {
  return InstallationLifetime.parse({ id, generation });
}

/** What an installation row grants on the bus, given the filters its app's manifest declares now. */
function grantOf(installation: Installation, declared: readonly string[], legacy = declared): InstallationGrant {
  const scopes: string[] = installation.scopes;
  if (!scopes.includes("events:subscribe")) return { scopes, subscribes: [] };
  // Preserve the old rule only for endpoint declarations supported then.
  // New receive filters need a recorded installation decision.
  const granted = installation.subscribes ?? legacy;
  return { installation: lifetime(installation), scopes, subscribes: granted.filter((g) => declared.some((d) => filterCovers(d, g))) };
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
  return { ...grantOf(installation, app.subscribes, app.legacySubscribes), removedAt: new Date(installation.removedAt).getTime() };
}

/**
 * Install (or reinstall) an app in an org, granting its machine scopes and the
 * event types it subscribes to as declared now. The caller has already decided
 * `by` may do this.
 */
export async function install(
  db: Writable,
  input: { orgId: string; appId: string; declared: readonly string[]; subscribes?: readonly string[]; tools?: readonly ToolPolicyDeclaration[]; by: string },
): Promise<Installation> {
  const scopes = machineScopes(input.declared);
  const subscribes = [...new Set(input.subscribes ?? [])];
  // The tool declarations are granted with the scopes: what the admin installed is what the gateway checks (ADR 0026).
  const tools = [...(input.tools ?? [])];
  const now = new Date();
  const existing = await findInstallation(db, input.orgId, input.appId);
  if (existing) {
    const update = { scopes, subscribes, tools: JSON.stringify(tools), status: INSTALLATION_STATUS.active, installedBy: input.by, updatedAt: now, removedAt: null, removedBy: null };
    // A delayed refresh of a live row must never reactivate it after removal.
    const changed = await db.update({
      model: "appInstallation",
      where: atObservation(existing),
      update,
    });
    if (!changed) throw new InstallationChanged();
    // An UPDATE ... RETURNING can still show the value before an AFTER trigger.
    if (existing.status !== INSTALLATION_STATUS.active) {
      const live = await activeInstallation(db, input.orgId, input.appId);
      if (!live || live.id !== existing.id || live.generation !== existing.generation + 1) throw new InstallationChanged();
      return live;
    }
    return { ...existing, ...update, tools };
  }
  const data = {
    organizationId: input.orgId,
    appId: input.appId,
    scopes,
    subscribes,
    tools: JSON.stringify(tools),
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
export async function removeInstallation(db: Writable, input: { orgId: string; appId: string; by: string }): Promise<Installation | null> {
  const row = await activeInstallation(db, input.orgId, input.appId);
  if (!row) return null;
  const now = new Date();
  // Tie the removal notice to the observed lifetime even if a concurrent
  // admin removes and reinstalls between the read and the mutation.
  const changed = await db.update({
    model: "appInstallation",
    where: atObservation(row),
    update: { status: INSTALLATION_STATUS.removed, removedAt: now, removedBy: input.by, updatedAt: now },
  });
  return changed ? row : null;
}

export async function uninstall(db: Writable, input: { orgId: string; appId: string; by: string }): Promise<boolean> {
  return (await removeInstallation(db, input)) !== null;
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
  return OrgClaim.parse({
    id: org.id, slug: org.slug, name: org.name, role: APP_ROLE,
    ...(scopes.includes("events:subscribe") && { installation: lifetime(installation) }),
  });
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
