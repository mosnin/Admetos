import { spentReadTickets } from "./mcp-read-slots.js";
import { exportBoundaries, exportFirstReads } from "./mcp-boundaries.js";
import type { DBAdapter, GenericEndpointContext } from "better-auth";
import { ACCOUNTS_EVENT_TYPES, accountsUrn } from "@admetos/contracts";
import { sql } from "kysely";
import { revokeOrgAccess } from "./members.js";
import { UNNAMED_SPACE, isPersonal, strongestRole } from "./org.js";
import { bumpMembershipVersion, recordMemberGone, type Security } from "./security.js";

/**
 * Data rights for the one account every product uses (ADR 0020,
 * specs/console.md "Your data"): a person downloads what Accounts holds about
 * them, and deletes their account.
 *
 * The export is theirs and nobody else's: no secret, hash, token or code, no
 * other person's name or address, no other person's IP.
 *
 * Erasing ends every way back in (sessions, with back-channel logout; refresh
 * tokens; consents; device codes; two-step secrets), leaves every workspace
 * through the same `member.removed` (reason `left`) a person leaving gets,
 * publishes `person.erased` in each so products erase their copies, and then
 * deletes the person. A workspace left with nobody in it (their personal one,
 * or a team only they were in) is renamed if it carried their name and is
 * deleted by the retention job once its events are sent (retention.ts), so the
 * apps installed there still receive them. Audit rows stay, by id, without the IP.
 */

/** Exports per person per hour. */
export const EXPORTS_MAX = 5;
export const EXPORTS_WINDOW_SECONDS = 60 * 60;
/** Audit rows in one export; past it the export says it is truncated. */
export const EXPORT_AUDIT_MAX = 10_000;

/** A workspace the person cannot leave by erasing: they are its only owner and others are in it. */
export interface EraseBlocker {
  slug: string;
  name: string;
}

interface MemberRow {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  createdAt: Date;
}

interface OrgRow {
  id: string;
  slug: string;
  name: string;
  metadata?: unknown;
  createdAt: Date;
}

type Adapter = Pick<DBAdapter, "findOne" | "findMany">;

// The adapter defaults to 100 records. A person's memberships and the
// other owners must be complete for both permission portability and the
// last-owner check. Move role counts across the boundary, never a list of
// everybody's names or identifiers. Apply the same role parser as auth.
async function membershipsOf(db: Security["db"], userId: string) {
  type Record = {
    memberId: string; role: string; joinedAt: string | number;
    id: string; slug: string; name: string; metadata: unknown; createdAt: string | number;
    peerRole: string; total: number;
  };
  const { rows } = await sql<Record>`
    select mine."id" as "memberId", mine."role", mine."createdAt" as "joinedAt",
      o."id", o."slug", o."name", o."metadata", o."createdAt",
      peer."role" as "peerRole", count(*) as "total"
    from "member" mine
    join "organization" o on o."id" = mine."organizationId"
    join "member" peer on peer."organizationId" = mine."organizationId"
    where mine."userId" = ${userId}
    group by mine."id", peer."role"`.execute(db);
  const found = new Map<string, { member: MemberRow; org: OrgRow; members: number; owners: number }>();
  for (const r of rows) {
    const group = found.get(r.memberId) ?? {
      member: { id: r.memberId, organizationId: r.id, userId, role: r.role, createdAt: new Date(r.joinedAt) },
      org: { id: r.id, name: r.name, slug: r.slug, createdAt: new Date(r.createdAt), metadata: r.metadata },
      members: 0, owners: 0,
    };
    group.members += Number(r.total);
    if (strongestRole(r.peerRole) === "owner") group.owners += Number(r.total);
    found.set(r.memberId, group);
  }
  return [...found.values()].sort((a, b) => Number(isPersonal(b.org.metadata)) - Number(isPersonal(a.org.metadata)) ||
    a.org.name.localeCompare(b.org.name) || a.org.id.localeCompare(b.org.id));
}

/** Workspaces where the person is the only owner and someone else is a member. Erasing waits until they hand it over or delete it. */
export async function eraseBlockers(db: Security["db"], userId: string): Promise<EraseBlocker[]> {
  return blockingWorkspaces(await membershipsOf(db, userId));
}

function blockingWorkspaces(memberships: Awaited<ReturnType<typeof membershipsOf>>): EraseBlocker[] {
  const blockers: EraseBlocker[] = [];
  for (const { member, org, members, owners } of memberships) {
    if (strongestRole(member.role) === "owner" && owners <= 1 && members > 1) blockers.push({ slug: org.slug, name: org.name });
  }
  return blockers.sort((a, b) => a.name.localeCompare(b.name));
}

// Export only key metadata belonging to this user. Even display hints,
// membership versions and cryptographic fingerprints are excluded.
async function keyInventory(db: Security["db"], userId: string) {
  type Key = {
    id: string; organizationId: string; name: string; scopes: string; requiresSelection: number; fixedRead: number;
    readGrantLimit: number | null; readGrantsUsed: number; readGrantMask: number | null; together: number | null;
    createdAt: number; expiresAt: number; revokedAt: number | null; lastUsedAt: number | null;
  };
  const { rows } = await sql<Key>`
    select "id", "organizationId", "name", "scopes", "readGrantLimit", "readGrantsUsed", "readGrantMask", "requiresSelection", ("fixedReadDigest" is not null) as "fixedRead",
      "createdAt", "expiresAt", "revokedAt", "lastUsedAt",
      (select json_extract(b.boundary,'$.fixedReadInputs.issueTogether') from "mcpBoundary" b
        where b."organizationId"=k."organizationId" and b.selector=json_array('key',k."userId",k.id)) as together
    from "mcpAccessKey" k where "userId" = ${userId} order by "createdAt" desc, "id"`.execute(db);
  return rows.map(k => ({
    id: k.id, organizationId: k.organizationId, name: k.name, scopes: words(k.scopes), requiresSelection: k.requiresSelection === 1,
    ...(k.readGrantLimit !== null ? { readGrantLimit: k.readGrantLimit, readGrantsUsed: k.readGrantsUsed } : {}),
    ...(k.readGrantMask !== null && {
      oncePerTool: true, ...(k.together === 1 && { issueTogether: true }), spentReadTickets: spentReadTickets(k.readGrantMask, k.readGrantLimit!, k.readGrantsUsed),
    }),
    fixedRead: k.fixedRead === 1, createdAt: iso(k.createdAt), expiresAt: iso(k.expiresAt),
    revokedAt: k.revokedAt === null ? null : iso(k.revokedAt),
    lastUsedAt: k.lastUsedAt === null ? null : iso(k.lastUsedAt),
  }));
}

// Keyset pages of selected fields keep refresh and session tokens out of
// download memory. Only the erasure hook explicitly selects session tokens. Use at most 80 filter ids per page for D1.
async function exportRows<T>(
  db: Adapter, model: string, fields: string[], field: string, ids: string[],
) {
  const result: T[] = [];
  for (let i = 0; i < ids.length; i += 80) {
    const group = ids.slice(i, i + 80);
    let after = "";
    for (;;) {
      const page = await db.findMany<T & { id: string }>({
        model, select: ["id", ...fields], limit: 256, sortBy: { field: "id", direction: "asc" },
        where: [{ field, operator: "in", value: group }, { field: "id", operator: "gt", value: after }],
      });
      result.push(...page);
      if (page.length < 256) break;
      const next = page.at(-1)?.id;
      if (!next || next === after) throw Error("Account export page did not advance");
      after = next;
    }
  }
  return result;
}

/** What a download holds. Version 1; fields are only ever added. */
export interface AccountExport {
  format: "admetos.account-export";
  version: 1;
  exportedAt: string;
  profile: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    image: string | null;
    twoFactorEnabled: boolean;
    createdAt: string;
    updatedAt: string;
  };
  signIn: { password: boolean; providers: { provider: string; accountId: string | null; linkedAt: string }[] };
  memberships: { memberId: string; organizationId: string; slug: string; name: string; personal: boolean; role: string; joinedAt: string }[];
  ownedWorkspaces: {
    id: string;
    slug: string;
    name: string;
    personal: boolean;
    createdAt: string;
    members: number;
    apps: { appId: string; scopes: string[]; status: string; installedAt: string }[];
  }[];
  sessions: { id: string; createdAt: string; expiresAt: string; userAgent: string | null; ipAddress: string | null; organizationId: string | null; current: boolean }[];
  mcpPermissions: Awaited<ReturnType<typeof exportBoundaries>>;
  mcpFirstReadApprovals: Awaited<ReturnType<typeof exportFirstReads>>;
  mcpKeys: Awaited<ReturnType<typeof keyInventory>>;
  connectedApps: {
    clientId: string;
    appId: string | null;
    name: string | null;
    organizationId: string | null;
    scopes: string[];
    consentedAt: string;
    activeGrants: { scopes: string[]; issuedAt: string; expiresAt: string }[];
  }[];
  audit: {
    entries: {
      id: string;
      at: string;
      action: string;
      outcome: string;
      organizationId: string | null;
      actorType: string;
      actorId: string;
      target: string | null;
      ip: string | null;
      detail: Record<string, unknown> | null;
    }[];
    truncated: boolean;
  };
}

function iso(value: unknown): string {
  const d = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function words(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // a space-separated list
  }
  return value.split(/[\s,]+/).filter(Boolean);
}

/** Everything Accounts holds about one person, as they may see it. */
export async function exportAccount(db: Adapter, security: Security, userId: string, currentSessionId?: string, now = new Date()): Promise<AccountExport | undefined> {
  const user = await db.findOne<{
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    image?: string | null;
    twoFactorEnabled?: boolean | null;
    createdAt: Date;
    updatedAt: Date;
  }>({ model: "user", select: ["id", "name", "email", "emailVerified", "image", "twoFactorEnabled", "createdAt", "updatedAt"],
    where: [{ field: "id", value: userId }] });
  if (!user) return undefined;

  const { rows: accounts } = await sql<{
    providerId: string; accountId: string; hasPassword: number; createdAt: number | string;
  }>`select "providerId", "accountId", "createdAt",
        case when "providerId" = 'credential' and length("password") > 0 then 1 else 0 end as "hasPassword"
      from "account" where "userId" = ${userId} order by "id"`.execute(security.db);
  const memberships = await membershipsOf(security.db, userId);
  const owned = memberships.filter(m => strongestRole(m.member.role) === "owner");
  type Installation = { organizationId: string; appId: string; scopes: unknown; status: string; createdAt: Date };
  const installed = await exportRows<Installation>(db, "appInstallation",
    ["organizationId", "appId", "scopes", "status", "createdAt"], "organizationId", owned.map(m => m.org.id));
  const byOrg = new Map<string, Installation[]>();
  for (const i of installed) {
    const group = byOrg.get(i.organizationId);
    if (group) group.push(i);
    else byOrg.set(i.organizationId, [i]);
  }
  const ownedWorkspaces = [];
  for (const { org, members } of owned) {
    const installs = byOrg.get(org.id) ?? [];
    ownedWorkspaces.push({
      id: org.id,
      slug: org.slug,
      name: org.name,
      personal: isPersonal(org.metadata),
      createdAt: iso(org.createdAt),
      members,
      apps: installs.map((i) => ({ appId: i.appId, scopes: words(i.scopes), status: i.status, installedAt: iso(i.createdAt) })),
    });
  }

  const sessions = await exportRows<{
    id: string; createdAt: Date; expiresAt: Date; userAgent?: string | null;
    ipAddress?: string | null; activeOrganizationId?: string | null;
  }>(db, "session", ["createdAt", "expiresAt", "userAgent", "ipAddress", "activeOrganizationId"], "userId", [userId]);

  type Consent = { clientId: string; referenceId?: string | null; scopes: unknown; createdAt: Date };
  const fields = ["clientId", "referenceId", "scopes", "createdAt"];
  const consents = await exportRows<Consent>(db, "oauthConsent", fields, "userId", [userId]);
  const grants = await exportRows<Consent & { expiresAt: Date; revoked?: Date | null }>(
    db, "oauthRefreshToken", [...fields, "expiresAt", "revoked"], "userId", [userId]);
  const live = grants.filter(g => !g.revoked && new Date(g.expiresAt) > now);
  const clientIds = [...new Set([...consents, ...live].map(c => c.clientId))];
  const clients = await exportRows<{ clientId: string; name?: string | null; softwareId?: string | null }>(
    db, "oauthClient", ["clientId", "name", "softwareId"], "clientId", clientIds);
  const clientById = new Map(clients.map((c) => [c.clientId, c]));
  const pairs = new Map<string, { clientId: string; organizationId: string | null; scopes: string[]; consentedAt: string }>();
  for (const c of consents) pairs.set(JSON.stringify([c.clientId, c.referenceId ?? null]), { clientId: c.clientId, organizationId: c.referenceId ?? null, scopes: words(c.scopes), consentedAt: iso(c.createdAt) });
  const active = new Map<string, AccountExport["connectedApps"][number]["activeGrants"]>();
  for (const g of live) {
    const key = JSON.stringify([g.clientId, g.referenceId ?? null]);
    const group = active.get(key) ?? [];
    group.push({ scopes: words(g.scopes), issuedAt: iso(g.createdAt), expiresAt: iso(g.expiresAt) });
    active.set(key, group);
    if (!pairs.has(key)) pairs.set(key, { clientId: g.clientId, organizationId: g.referenceId ?? null, scopes: [], consentedAt: "" });
  }
  const connectedApps = [...pairs.entries()].map(([key, p]) => ({
    ...p,
    appId: clientById.get(p.clientId)?.softwareId ?? null,
    name: clientById.get(p.clientId)?.name ?? null,
    activeGrants: active.get(key) ?? [],
  }));

  const audit = await security.audit.aboutPerson(userId, EXPORT_AUDIT_MAX);

  return {
    format: "admetos.account-export",
    version: 1,
    exportedAt: now.toISOString(),
    profile: {
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: Boolean(user.emailVerified),
      image: user.image ?? null,
      twoFactorEnabled: Boolean(user.twoFactorEnabled),
      createdAt: iso(user.createdAt),
      updatedAt: iso(user.updatedAt),
    },
    signIn: {
      password: accounts.some(a => a.hasPassword === 1),
      providers: accounts
        .filter((a) => a.providerId !== "credential")
        .map((a) => ({ provider: a.providerId, accountId: a.accountId ?? null, linkedAt: iso(a.createdAt) })),
    },
    memberships: memberships.map(({ member, org }) => ({
      memberId: member.id,
      organizationId: org.id,
      slug: org.slug,
      name: org.name,
      personal: isPersonal(org.metadata),
      role: strongestRole(member.role),
      joinedAt: iso(member.createdAt),
    })),
    ownedWorkspaces,
    sessions: sessions
      .filter((s) => new Date(s.expiresAt) > now)
      .map((s) => ({
        id: s.id,
        createdAt: iso(s.createdAt),
        expiresAt: iso(s.expiresAt),
        userAgent: s.userAgent ?? null,
        ipAddress: s.ipAddress ?? null,
        organizationId: s.activeOrganizationId ?? null,
        current: s.id === currentSessionId,
      })),
    mcpPermissions: await exportBoundaries(security.db, user.id),
    mcpFirstReadApprovals: await exportFirstReads(security.db, user.id),
    mcpKeys: await keyInventory(security.db, user.id),
    connectedApps,
    audit: {
      entries: audit.entries.map((e) => ({
        id: e.id,
        at: new Date(e.at).toISOString(),
        action: e.action,
        outcome: e.outcome,
        organizationId: e.organizationId,
        actorType: e.actorType,
        actorId: e.actorId,
        target: e.target,
        ip: e.ip,
        detail: e.detail,
      })),
      truncated: audit.truncated,
    },
  };
}

/** Thrown when erasing would leave a workspace with members and no owner. */
export class EraseBlocked extends Error {
  constructor(readonly blockers: EraseBlocker[]) {
    super("sole owner of a workspace with other members");
  }
}

/**
 * Erase a person. Runs inside a Better Auth endpoint (auth.ts `eraseAccount`),
 * so ending their sessions goes through the session hook and sends
 * back-channel logout to every app that had tokens in them.
 *
 * Order matters: memberships go first, each with its events, so an app hears
 * `member.removed` and `person.erased` while it is still installed; the
 * person's own rows go last. Returns false if there is no such person.
 */
export async function eraseAccount(ctx: GenericEndpointContext, security: Security, userId: string): Promise<boolean> {
  const db = ctx.context.adapter;
  const internal = ctx.context.internalAdapter;
  const user = await internal.findUserById(userId);
  if (!user) return false;
  const memberships = await membershipsOf(security.db, userId);
  const blockers = blockingWorkspaces(memberships);
  if (blockers.length) throw new EraseBlocked(blockers);
  const email = user.email.toLowerCase();

  // Every workspace: leave it as a person leaving does, then tell its apps the person is gone.
  for (const { member, org, members } of memberships) {
    const alone = members === 1;
    // A personal workspace is named after its owner; once they are gone it carries no name of theirs.
    const name = alone && isPersonal(org.metadata) ? UNNAMED_SPACE : org.name;
    if (name !== org.name) {
      await db.update({ model: "organization", where: [{ field: "id", value: org.id }], update: { name } });
      await security.outbox.renameOrg(org.id, name);
    }
    const target = { id: org.id, slug: org.slug, name };
    // The events are written before the membership goes, so the retention job never sees an empty
    // workspace with nothing waiting to be sent (it deletes those).
    await recordMemberGone(security, target, member, "left", userId, null);
    const membershipVersion = await bumpMembershipVersion(security.db, org.id, userId);
    await security.outbox.enqueue(target, ACCOUNTS_EVENT_TYPES.personErased, accountsUrn("person", userId), { org: org.id, userId, by: userId, membershipVersion });
    // Nobody is left: the workspace closes. Its installations stay until its events are sent, then the retention job deletes it.
    if (alone) await security.outbox.enqueue(target, ACCOUNTS_EVENT_TYPES.organizationDeleted, accountsUrn("organization", org.id), { org: org.id, by: userId });
    await revokeOrgAccess(db, org.id, userId);
    await db.delete({ model: "member", where: [{ field: "id", value: member.id }] });
    if (alone) await db.deleteMany({ model: "invitation", where: [{ field: "organizationId", value: org.id }] });
  }

  // Every session, through the hook: each app that had tokens in one gets a back-channel logout.
  const sessions = await exportRows<{ token: string }>(db, "session", ["token"], "userId", [userId]);
  for (const s of sessions) await internal.deleteSession(s.token);

  // Every grant and token, everywhere; then the rows that hold them.
  await db.updateMany({ model: "oauthRefreshToken", where: [{ field: "userId", value: userId }, { field: "revoked", value: null }], update: { revoked: new Date() } });
  await db.deleteMany({ model: "oauthAccessToken", where: [{ field: "userId", value: userId }] });
  await db.deleteMany({ model: "oauthRefreshToken", where: [{ field: "userId", value: userId }] });
  await db.deleteMany({ model: "oauthConsent", where: [{ field: "userId", value: userId }] });
  await db.deleteMany({ model: "oauthSessionClient", where: [{ field: "userId", value: userId }] });
  await db.deleteMany({ model: "deviceCode", where: [{ field: "userId", value: userId }] });
  await db.deleteMany({ model: "twoFactor", where: [{ field: "userId", value: userId }] });
  // Invitations they sent, and any addressed to them: both carry an address or their name.
  await db.deleteMany({ model: "invitation", where: [{ field: "inviterId", value: userId }] });
  await db.deleteMany({ model: "invitation", where: [{ field: "email", value: email }] });
  // An operator's registered apps belong to every operator; they outlive the person who registered them.
  await db.updateMany({ model: "oauthClient", where: [{ field: "userId", value: userId }], update: { userId: null } });

  // Pending codes and counters keyed on their address or id.
  await sql`
    delete from "verification"
     where "identifier" in (${`sign-in-otp-${email}`}, ${`email-verification-otp-${email}`}, ${`forget-password-otp-${email}`}, ${eraseCodeIdentifier(userId)})
        or "value" = ${userId}`.execute(security.db);
  await security.limits.forget([email, userId]);
  // Held calls they asked for: who asked is theirs too.
  await sql`delete from "approvalRequester" where "requesterId" = ${userId}`.execute(security.db);

  // Recorded without an address, like every row about them from here on.
  await security.audit.record({ action: "account.erased", actorType: "user", actorId: userId, userId, ip: null });
  await security.audit.forget(userId);

  await internal.deleteAccounts(userId);
  await internal.deleteUser(userId);
  return true;
}

/** Where a pending erase code lives (app.ts): one per person, hashed. */
export function eraseCodeIdentifier(userId: string): string {
  return `erase-account-${userId}`;
}
