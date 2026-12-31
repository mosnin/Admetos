import type { HandoffCommand, HandoffReplies, ExitRow } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";

const iso = (n: number) => new Date(n).toISOString();
type Exit = Extract<HandoffCommand, { op: "exitReview" | "exitItems" | "exitSignoff" }>;
const subjects = `subjects(kind,ref,ended_at,space) AS (
 SELECT 'member',user_id,at,'private' FROM departed WHERE org_id=?1
 UNION ALL SELECT 'team',team_id,deleted_at,'team' FROM team WHERE org_id=?1 AND deleted_at IS NOT NULL
)`;
const size = 25;
export async function exitReview(d: Drive, p: Person, a: Exit): Promise<HandoffReplies[Exit["op"]]> {
  if (a.op === "exitSignoff") {
    if (!canWrite(p)) throw new DriveError("forbidden", "Ask a workspace administrator");
    const ended = Date.parse(a.at),
      now = d.now();
    const live = `EXISTS(WITH ${subjects} SELECT 1 FROM subjects WHERE kind=?2 AND ref=?3 AND ended_at=?4)`;
    const [done] = await d.db.batch([
      a.reviewed
        ? d.db
            .prepare(
              `INSERT INTO files_exit_review(org_id,kind,ref,ended_at,reviewed_by,reviewed_at,note)
       SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE ${live} ON CONFLICT(org_id,kind,ref,ended_at) DO NOTHING`,
            )
            .bind(p.orgId, a.kind, a.ref, ended, p.userId, now, a.note)
        : d.db
            .prepare(`DELETE FROM files_exit_review WHERE org_id=?1 AND kind=?2 AND ref=?3 AND ended_at=?4 AND ${live}`)
            .bind(p.orgId, a.kind, a.ref, ended),
      auditStmt(
        d,
        p.orgId,
        actorOf(p),
        a.reviewed ? "exit.reviewed" : "exit.reopened",
        a.ref,
        { type: a.kind },
        { when: "changes()=1", args: [] },
      ),
    ]);
    if (!done?.meta.changes) throw new DriveError("conflict", "The departure or review changed. Refresh and try again.");
    return { ok: true };
  }
  const offset = a.offset ?? 0;
  if (a.op === "exitItems") {
    const rows = await d.db
      .prepare(
        `WITH ${subjects},s AS (SELECT * FROM subjects WHERE kind=?2 AND ref=?3)
    SELECT f.id,f.name,0 folder,f.bytes FROM s JOIN file f ON f.org_id=?1 AND f.space_kind=s.space AND f.space_ref=s.ref
      WHERE f.folder_id IS NULL AND f.trashed_at IS NULL AND f.scan='clean'
    UNION ALL SELECT h.id,h.name,1,0 FROM s JOIN folder h ON h.org_id=?1 AND h.space_kind=s.space AND h.space_ref=s.ref
      WHERE h.parent_id IS NULL AND h.trashed_at IS NULL
    ORDER BY folder DESC,name COLLATE NOCASE,id LIMIT 26 OFFSET ?4`,
      )
      .bind(p.orgId, a.kind, a.ref, offset)
      .all<{ id: string; name: string; folder: number; bytes: number }>();
    return {
      items: rows.results.slice(0, size).map((r) => ({ ...r, folder: !!r.folder })),
      ...(rows.results.length > size ? { next: offset + size } : {}),
    };
  }
  type Row = Omit<ExitRow, "at" | "signoff"> & { ended_at: number; reviewed_at: number | null; reviewed_by: string | null; note: string | null };
  const { results } = await d.db
    .prepare(
      `WITH ${subjects},
 page AS (SELECT * FROM subjects ORDER BY ended_at DESC,ref LIMIT 26 OFFSET ?3),
 records AS (
  SELECT p.kind,p.ref,f.id,0 folder,f.trashed_at,f.bytes FROM page p JOIN file f ON f.org_id=?1 AND f.space_ref=p.ref AND f.space_kind=p.space
  UNION ALL SELECT p.kind,p.ref,h.id,1,h.trashed_at,0 FROM page p JOIN folder h ON h.org_id=?1 AND h.space_ref=p.ref AND h.space_kind=p.space
 ),
 counts AS (SELECT ref,sum(folder=0 AND trashed_at IS NULL) AS files,sum(folder=1 AND trashed_at IS NULL) AS folders,sum(trashed_at IS NOT NULL) AS trash,
    sum(CASE WHEN trashed_at IS NULL THEN bytes ELSE 0 END) AS bytes FROM records GROUP BY ref)
 SELECT p.kind,p.ref,p.ended_at,s.reviewed_by,s.reviewed_at,s.note,
  coalesce(c.files,0) files,coalesce(c.folders,0) folders,coalesce(c.trash,0) trash,coalesce(c.bytes,0) bytes,
  (SELECT count(*) FROM share g JOIN records r ON r.id=g.target_id WHERE r.ref=p.ref AND g.grantee_kind<>'link' AND (expires_at IS NULL OR expires_at>?2)) grants,
  (SELECT count(*) FROM share g JOIN records r ON r.id=g.target_id WHERE r.ref=p.ref AND g.grantee_kind='link' AND expires_at>?2) links,
  (SELECT count(*) FROM file_invitation g JOIN records r ON r.id=g.target_id WHERE r.ref=p.ref AND g.state IN ('pending','accepted') AND expires_at>?2) invitations,
  (SELECT count(*) FROM files_app_grant g JOIN records r ON r.id=g.file_id WHERE r.ref=p.ref AND g.revoked_at IS NULL AND expires_at>?2) apps,
  (SELECT count(*) FROM files_handoff g JOIN records r ON r.id=g.target_id WHERE r.ref=p.ref AND g.status='pending' AND expires_at>?2) pending
 FROM page p LEFT JOIN counts c ON c.ref=p.ref
 LEFT JOIN files_exit_review s ON s.org_id=?1 AND s.ref=p.ref AND s.kind=p.kind AND s.ended_at=p.ended_at
 ORDER BY p.ended_at DESC,p.ref`,
    )
    .bind(p.orgId, d.now(), offset)
    .all<Row>();
  return {
    items: results
      .slice(0, size)
      .map(({ ended_at, reviewed_at, reviewed_by, note, ...r }) => ({
        ...r,
        at: iso(ended_at),
        ...(reviewed_at !== null && reviewed_by ? { signoff: { by: reviewed_by, at: iso(reviewed_at), note: note ?? "" } } : {}),
      })),
    ...(results.length > size ? { next: offset + size } : {}),
  };
}
