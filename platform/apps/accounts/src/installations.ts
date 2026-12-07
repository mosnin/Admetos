import { APIError } from "better-auth/api";
import type { DBAdapter } from "better-auth";
import { APP_ROLE, OrgClaim, PERSON_SCOPES, SCOPES, type Scope } from "@admetos/contracts";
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
  return [...new Set(declared)].filter((s): s is Scope => s in SCOPES && !(PERSON_SCOPES as readonly string[]).includes(s));
}

/** The app's web (confidential) client: its name, declared scopes, agent scopes, MCP endpoint and first-party flag, by manifest id. */
export async function findApp(
  db: Db,
  appId: string,
): Promise<{ appId: string; name: string; clientId: string; scopes: string[]; firstParty: boolean; agentScopes?: Scope[]; mcpUrl?: string } | undefined> {
  const client = await db.findOne<{ clientId: string; name?: string | null; scopes?: unknown; metadata?: unknown; disabled?: boolean | null }>({
    model: "oauthClient",
    where: [
      { field: "softwareId", value: appId },
      { field: "applicationType", value: "web" },
    ],
  });
  const meta = client && !client.disabled ? clientAppMetadata(client.metadata) : undefined;
  if (!client || !meta || meta.appId !== appId) return undefined;
  const agentScopes = meta.agentScopes ? machineScopes(meta.agentScopes) : undefined;
  return {
    appId,
    name: client.name ?? appId,
    clientId: client.clientId,
    scopes: list(client.scopes),
    firstParty: meta.firstParty,
    ...(agentScopes ? { agentScopes } : {}),
    ...(meta.mcpUrl ? { mcpUrl: meta.mcpUrl } : {}),
  };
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
  return row ? { ...row, scopes: list(row.scopes) as Scope[] } : undefined;
}

export async function activeInstallation(db: Db, orgId: string, appId: string): Promise<Installation | undefined> {
  const row = await findInstallation(db, orgId, appId);
  return row?.status === INSTALLATION_STATUS.active ? row : undefined;
}

export async function listInstallations(db: Db, orgId: string): Promise<Installation[]> {
  const rows = await db.findMany<Installation>({
    model: "appInstallation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "status", value: INSTALLATION_STATUS.active },
    ],
  });
  return rows.map((r) => ({ ...r, scopes: list(r.scopes) as Scope[] }));
}

/**
 * Install (or reinstall) an app in an org, granting its machine scopes as
 * declared now. The caller has already decided `by` may do this.
 */
export async function install(db: Writable, input: { orgId: string; appId: string; declared: readonly string[]; by: string }): Promise<Installation> {
  const scopes = machineScopes(input.declared);
  const now = new Date();
  const existing = await findInstallation(db, input.orgId, input.appId);
  if (existing) {
    const update = { scopes, status: INSTALLATION_STATUS.active, installedBy: input.by, updatedAt: now, removedAt: null, removedBy: null };
    await db.update({ model: "appInstallation", where: [{ field: "id", value: existing.id }], update });
    return { ...existing, ...update };
  }
  const data = {
    organizationId: input.orgId,
    appId: input.appId,
    scopes,
    status: INSTALLATION_STATUS.active,
    installedBy: input.by,
    createdAt: now,
    updatedAt: now,
  };
  const row = await db.create<typeof data, Installation>({ model: "appInstallation", data });
  return { ...row, scopes };
}

/** Remove an app from an org. New machine tokens fail at once; issued ones live until they expire. */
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
