import type { FilesIdentityRequest, FilesWorkspaceList } from "@admetos/contracts";
import { sql } from "kysely";
import type { Sql } from "./limits.js";
import { isPersonal, strongestRole } from "./org.js";

type Membership = {
  id: string;
  name: string;
  slug: string;
  metadata: unknown;
  role: string;
  verified: number;
  expires: string | number;
};

/** One consistent read of the current Accounts session and its memberships.
 * A file request reads only its own workspace. Only the workspace chooser
 * needs the other destinations. The browser cannot supply a user id. */
export async function filesIdentity(
  db: Sql,
  input: FilesIdentityRequest,
  now = Date.now(),
): Promise<(FilesWorkspaceList & { verified: boolean }) | null> {
  if (!input.session || !input.person || !input.workspace) return null;
  const { rows } = await sql<Membership>`
    SELECT o.id, o.name, o.slug, o.metadata, m.role, s."expiresAt" AS expires,
      CASE WHEN u."emailVerified"=1 AND lower(u.email)=lower(${input.email}) THEN 1 ELSE 0 END AS verified
    FROM "session" s
    JOIN "user" u ON u.id=s."userId"
    JOIN "member" m ON m."userId"=u.id
    JOIN "organization" o ON o.id=m."organizationId"
    WHERE s.id=${input.session} AND s."userId"=${input.person}
    ${input.list === true ? sql`` : sql`AND m."organizationId"=${input.workspace}`}
  `.execute(db);
  const current = rows.find((row) => row.id === input.workspace);
  if (!current || !(new Date(current.expires).getTime() > now)) return null;
  const workspaces = rows
    .map(({ id, slug, name, metadata, role }) => ({ id, slug, name, personal: isPersonal(metadata), role: strongestRole(role) }))
    .sort((a, b) => Number(b.personal) - Number(a.personal) || a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
  return { workspace: workspaces.find((o) => o.id === current.id)!, workspaces, verified: current.verified === 1 };
}
