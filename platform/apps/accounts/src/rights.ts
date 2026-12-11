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

async function membershipsOf(db: Adapter, userId: string): Promise<{ member: MemberRow; org: OrgRow; members: MemberRow[] }[]> {
  const rows = await db.findMany<MemberRow>({ model: "member", where: [{ field: "userId", value: userId }] });
  const out = [];
  for (const member of rows) {
    const org = await db.findOne<OrgRow>({ model: "organization", where: [{ field: "id", value: member.organizationId }] });
    if (!org) continue;
    const members = await db.findMany<MemberRow>({ model: "member", where: [{ field: "organizationId", value: org.id }] });
    out.push({ member, org, members });
  }
  return out;
}

/** Workspaces where the person is the only owner and someone else is a member. Erasing waits until they hand it over or delete it. */
export async function eraseBlockers(db: Adapter, userId: string): Promise<EraseBlocker[]> {
  const blockers: EraseBlocker[] = [];
  for (const { member, org, members } of await membershipsOf(db, userId)) {
    if (strongestRole(member.role) !== "owner") continue;
    const owners = members.filter((m) => strongestRole(m.role) === "owner").length;
    if (owners <= 1 && members.length > 1) blockers.push({ slug: org.slug, name: org.name });
  }
  return blockers.sort((a, b) => a.name.localeCompare(b.name));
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
  }>({ model: "user", where: [{ field: "id", value: userId }] });
  if (!user) return undefined;

  const accounts = await db.findMany<{ providerId: string; accountId: string; password?: string | null; createdAt: Date }>({
    model: "account",
    where: [{ field: "userId", value: userId }],
  });
  const memberships = await membershipsOf(db, userId);

  const ownedWorkspaces = [];
  for (const { member, org, members } of memberships) {
    if (strongestRole(member.role) !== "owner") continue;
    const installs = await db.findMany<{ appId: string; scopes: unknown; status: string; createdAt: Date }>({
      model: "appInstallation",
      where: [{ field: "organizationId", value: org.id }],
    });
    ownedWorkspaces.push({
      id: org.id,
      slug: org.slug,
      name: org.name,
      personal: isPersonal(org.metadata),
      createdAt: iso(org.createdAt),
      members: members.length,
      apps: installs.map((i) => ({ appId: i.appId, scopes: words(i.scopes), status: i.status, installedAt: iso(i.createdAt) })),
    });
  }

  const sessions = await db.findMany<{ id: string; createdAt: Date; expiresAt: Date; userAgent?: string | null; ipAddress?: string | null; activeOrganizationId?: string | null }>({
    model: "session",
    where: [{ field: "userId", value: userId }],
  });

  const consents = await db.findMany<{ clientId: string; referenceId?: string | null; scopes: unknown; createdAt: Date }>({
    model: "oauthConsent",
    where: [{ field: "userId", value: userId }],
  });
  const grants = await db.findMany<{ clientId: string; referenceId?: string | null; scopes: unknown; createdAt: Date; expiresAt: Date; revoked?: Date | null }>({
    model: "oauthRefreshToken",
    where: [{ field: "userId", value: userId }],
  });
  const live = grants.filter((g) => !g.revoked && new Date(g.expiresAt) > now);
  const clientIds = [...new Set([...consents, ...live].map((c) => c.clientId))];
  const clients = clientIds.length
    ? await db.findMany<{ clientId: string; name?: string | null; softwareId?: string | null }>({ model: "oauthClient", where: [{ field: "clientId", operator: "in", value: clientIds }] })
    : [];
  const clientById = new Map(clients.map((c) => [c.clientId, c]));
  const pairs = new Map<string, { clientId: string; organizationId: string | null; scopes: string[]; consentedAt: string }>();
  for (const c of consents) pairs.set(`${c.clientId} ${c.referenceId ?? ""}`, { clientId: c.clientId, organizationId: c.referenceId ?? null, scopes: words(c.scopes), consentedAt: iso(c.createdAt) });
  for (const g of live) {
    const key = `${g.clientId} ${g.referenceId ?? ""}`;
    if (!pairs.has(key)) pairs.set(key, { clientId: g.clientId, organizationId: g.referenceId ?? null, scopes: [], consentedAt: "" });
  }
  const connectedApps = [...pairs.entries()].map(([key, p]) => ({
    ...p,
    appId: clientById.get(p.clientId)?.softwareId ?? null,
    name: clientById.get(p.clientId)?.name ?? null,
    activeGrants: live
      .filter((g) => `${g.clientId} ${g.referenceId ?? ""}` === key)
      .map((g) => ({ scopes: words(g.scopes), issuedAt: iso(g.createdAt), expiresAt: iso(g.expiresAt) })),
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
      password: accounts.some((a) => a.providerId === "credential" && a.password),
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
  const blockers = await eraseBlockers(db, userId);
  if (blockers.length) throw new EraseBlocked(blockers);
  const email = user.email.toLowerCase();

  // Every workspace: leave it as a person leaving does, then tell its apps the person is gone.
  for (const { member, org, members } of await membershipsOf(db, userId)) {
    const alone = members.every((m) => m.id === member.id);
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
  const sessions = await db.findMany<{ token: string }>({ model: "session", where: [{ field: "userId", value: userId }] });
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
