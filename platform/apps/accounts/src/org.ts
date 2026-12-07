import type { DBAdapter } from "better-auth";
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

export async function listUserOrgs(db: Db, userId: string): Promise<OrgRow[]> {
  const members = await db.findMany<{ organizationId: string }>({ model: "member", where: [{ field: "userId", value: userId }] });
  if (!members.length) return [];
  return db.findMany<OrgRow>({
    model: "organization",
    where: [{ field: "id", operator: "in", value: members.map((m) => m.organizationId) }],
  });
}
