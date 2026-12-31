import type { FilesContext, FileLibraryRole, LibraryMemberRole, LibraryRoleCommand, LibraryRoleReplies } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
const hidden = () => new DriveError("not_found", "Team unavailable");
const denied = () => new DriveError("forbidden", "Only a workspace manager can change team roles");
export async function handleLibraryRoles(
  d: Drive,
  p: Person,
  a: LibraryRoleCommand,
  context: FilesContext,
): Promise<LibraryRoleReplies[keyof LibraryRoleReplies]> {
  if (p.personal || p.guest || !canRead(p)) throw hidden();
  const manager = p.role !== "member";
  const current = await d.db
    .prepare(
      `SELECT (SELECT library_role FROM team_member m
  WHERE m.org_id=t.org_id AND m.team_id=t.team_id AND m.user_id=?3) mine FROM team t
  WHERE t.org_id=?1 AND t.team_id=?2 AND t.deleted_at IS NULL`,
    )
    .bind(p.orgId, a.team, p.userId)
    .first<{ mine: FileLibraryRole | null }>();
  if (!current || (!manager && !current.mine)) throw hidden();
  if (a.op === "libraryRoles") {
    if (!manager) return { manager: false, mine: current.mine ?? "none", items: [] };
    const offset = a.offset ?? 0;
    const { results } = await d.db
      .prepare(
        `SELECT m.user_id user,m.library_role role,m.role_revision revision,COALESCE(k.version,0) membership
    FROM team_member m LEFT JOIN member_mark k ON k.org_id=m.org_id AND k.user_id=m.user_id
    WHERE m.org_id=? AND m.team_id=? ORDER BY m.user_id LIMIT 51 OFFSET ?`,
      )
      .bind(p.orgId, a.team, offset)
      .all<LibraryMemberRole>();
    const more = results.length > 50;
    if (more) results.pop();
    return { manager: true, mine: "admin", items: results, ...(more ? { next: offset + 50 } : {}) };
  }
  if (!manager || p.userId === a.user || context.memberRole !== "member" || !canWrite(p)) throw denied();
  const [write] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE team_member SET library_role=?4,role_revision=role_revision+1
   WHERE org_id=?1 AND team_id=?2 AND user_id=?3 AND role_revision=?5
   AND COALESCE((SELECT version FROM member_mark WHERE org_id=?1 AND user_id=?3),0)=?6
   AND EXISTS(SELECT 1 FROM team WHERE org_id=?1 AND team_id=?2 AND deleted_at IS NULL)`,
      )
      .bind(p.orgId, a.team, a.user, a.role, a.revision, a.membership),
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      "library.role",
      a.team,
      { user: a.user, role: a.role, revision: a.revision + 1 },
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (!write?.meta.changes) throw new DriveError("conflict", "Check the latest team membership before saving a role");
  return { user: a.user, role: a.role, revision: a.revision + 1, membership: a.membership };
}
