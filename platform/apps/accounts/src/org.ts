import type { DBAdapter } from "better-auth";
import { generateRandomString } from "better-auth/crypto";
import { OrgClaim, type MemberRole } from "@admetos/contracts";

/** The read side of Better Auth's adapter, independent of the options it was built with. */
export type Db = Pick<DBAdapter, "findOne" | "findMany">;

interface MemberRow {
  role: string;
}
interface OrgRow {
  id: string;
  slug: string;
  name: string;
  metadata?: unknown;
}

export function activeOrgId(session: Record<string, unknown>): string | undefined {
  const id = session.activeOrganizationId;
  return typeof id === "string" && id ? id : undefined;
}

/** Better Auth stores multiple roles comma-separated; the claim carries the strongest. */
export function strongestRole(role: string): MemberRole {
  const roles = role.split(",").map((r) => r.trim());
  if (roles.includes("owner")) return "owner";
  if (roles.includes("admin")) return "admin";
  return "member";
}

/** The org claim for a user in an org, or undefined if they are not a member. */
export async function findOrgClaim(db: Db, orgId: string, userId: string): Promise<OrgClaim | undefined> {
  const member = await db.findOne<MemberRow>({
    model: "member",
    where: [
      { field: "organizationId", value: orgId },
      { field: "userId", value: userId },
    ],
  });
  if (!member) return undefined;
  const org = await db.findOne<OrgRow>({ model: "organization", where: [{ field: "id", value: orgId }] });
  if (!org) return undefined;
  const claim = OrgClaim.safeParse({ id: org.id, slug: org.slug, name: org.name, role: strongestRole(member.role) });
  return claim.success ? claim.data : undefined;
}

/** Resolve an `org_hint` (id or slug) to an org the user belongs to. */
export async function resolveOrgHint(db: Db, hint: string, userId: string): Promise<string | undefined> {
  const org =
    (await db.findOne<OrgRow>({ model: "organization", where: [{ field: "id", value: hint }] })) ??
    (await db.findOne<OrgRow>({ model: "organization", where: [{ field: "slug", value: hint }] }));
  if (!org) return undefined;
  return (await findOrgClaim(db, org.id, userId)) ? org.id : undefined;
}

/** The user's orgs: their personal space first, then teams by name. */
export async function listUserOrgs(db: Db, userId: string): Promise<(OrgRow & { personal: boolean })[]> {
  // The adapter defaults to 100 rows and D1 to 100 SQL parameters.
  // Page by workspace id so consent and editing agree beyond that limit.
  const orgs: OrgRow[] = [];
  const limit = 80;
  let after = "";
  for (;;) {
    const members = await db.findMany<{ organizationId: string }>({
      model: "member", select: ["organizationId"], limit,
      where: [{ field: "userId", value: userId }, { field: "organizationId", operator: "gt", value: after }],
      sortBy: { field: "organizationId", direction: "asc" },
    });
    if (!members.length) break;
    const ids = [...new Set(members.map(m => m.organizationId))];
    orgs.push(...await db.findMany<OrgRow>({
      model: "organization", select: ["id", "slug", "name", "metadata"], limit,
      where: [{ field: "id", operator: "in", value: ids }],
    }));
    if (members.length < limit) break;
    after = members.at(-1)!.organizationId;
  }
  return orgs
    .map((o) => ({ ...o, personal: isPersonal(o.metadata) }))
    .sort((a, b) => Number(b.personal) - Number(a.personal) || a.name.localeCompare(b.name));
}

/**
 * The org a token is for when the person has not chosen one: their only org.
 * With several, they choose on /select-org (personal first).
 */
export async function soleOrgId(db: Db, userId: string): Promise<string | undefined> {
  const orgs = await listUserOrgs(db, userId);
  return orgs.length === 1 ? orgs[0]!.id : undefined;
}

// ---- personal spaces: every account has one, so nobody has to start a company to use an app

/** Organization metadata marking a personal space. */
export const PERSONAL_METADATA = JSON.stringify({ personal: true });

/** A personal workspace's name before its owner has given theirs. */
export const UNNAMED_SPACE = "Personal workspace";

export function personalSpaceName(personName: string): string {
  const name = personName.trim();
  return name ? `${name}'s workspace` : UNNAMED_SPACE;
}

/** A contract Slug no one chose: `p-` and 12 lowercase letters and digits. */
export function personalSlug(): string {
  return `p-${generateRandomString(12, "a-z", "0-9")}`;
}

/** Org metadata as Better Auth hands it over: a JSON string, or already parsed. */
export function isPersonal(metadata: unknown): boolean {
  let value = metadata;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return false;
    }
  }
  return Boolean(value && typeof value === "object" && (value as { personal?: unknown }).personal === true);
}

type Store = Pick<DBAdapter, "findOne" | "findMany" | "create" | "update">;

/** Create the user's personal space, owned by them. */
export async function createPersonalSpace(db: Store, user: { id: string; name: string }): Promise<void> {
  const now = new Date();
  const org = await db.create<Record<string, unknown>, { id: string }>({
    model: "organization",
    data: { name: personalSpaceName(user.name), slug: personalSlug(), metadata: PERSONAL_METADATA, createdAt: now },
  });
  await db.create({ model: "member", data: { organizationId: org.id, userId: user.id, role: "owner", createdAt: now } });
}

/** Give the personal space its owner's name, once they have said it. */
export async function namePersonalSpace(db: Store, userId: string, personName: string): Promise<void> {
  const personal = (await listUserOrgs(db, userId)).find((o) => o.personal);
  if (personal) await db.update({ model: "organization", where: [{ field: "id", value: personal.id }], update: { name: personalSpaceName(personName) } });
}
