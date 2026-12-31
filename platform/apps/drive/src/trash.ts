import type { TrashCommand, TrashProgress, TrashReplies, TrashReview, TrashSummary } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { detachDeleted, drainDeletions } from "./jobs/deletions.js";
import { newId } from "./util.js";

type Job = TrashSummary & { expires: number; confirmed: number | null; remaining: number };
type Scope = { where: string; ref: string; space: string; guard: D1PreparedStatement };
const stale = () => new DriveError("conflict", "The Trash review changed or expired. Review the current contents again.");
const unavailable = () => new DriveError("forbidden", "This Trash belongs to another space or requires a higher role");
const reviewLife = 10 * 60_000;
const history = 24 * 60 * 60_000;
const summary = ({ id, space, roots, files, folders, versions, bytes, skipped }: Job): TrashSummary => ({
  id,
  space,
  roots,
  files,
  folders,
  versions,
  bytes,
  skipped,
});
const progress = (row: Job): TrashProgress => ({
  ...summary(row),
  startedAt: new Date(row.confirmed!).toISOString(),
  remaining: row.remaining,
});

function context(d: Drive, p: Person, space: string): Scope {
  if (p.guest || !p.filesSession || !canWrite(p)) throw unavailable();
  const manager = p.role === "owner" || p.role === "admin";
  const team = space.startsWith("team:");
  if (space === "apps" && !manager) throw unavailable();
  const kind = team ? "team" : space === "apps" ? "app" : space === "workspace" ? "workspace" : "private";
  const ref = team ? space.slice(5) : space === "private" ? p.userId : "";
  const where = `org_id=?1 AND space_kind='${kind}' AND (?2=space_ref OR '${kind}'='app')
  AND trashed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=n.id)`;
  // Recheck the library role in the same transaction as every read and
  // confirmation. Acting through a grant on a child never confers this power.
  const guard = d.db
    .prepare(
      `INSERT INTO files_trash_guard(valid)
  SELECT NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=?1 AND deleting=1)
  AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)
  AND (?3=0 OR EXISTS(SELECT 1 FROM team t WHERE org_id=?1 AND team_id=?4
   AND (?5=1 OR (deleted_at IS NULL AND EXISTS(SELECT 1 FROM team_member m
     WHERE m.org_id=?1 AND m.team_id=?4 AND m.user_id=?2 AND m.library_role IN ('curator','editor','librarian'))))))`,
    )
    .bind(p.orgId, p.userId, Number(team), ref, Number(manager));
  return { space, ref, where, guard };
}

function translated(err: unknown): never {
  const msg = String(err);
  if (msg.includes("files_preserved")) throw new DriveError("preserved", "A preservation hold protects these records");
  if (msg.includes("trash_review_changed") || msg.includes("file_deletion.target_id")) throw stale();
  throw err;
}

async function review(d: Drive, p: Person, scope: Scope): Promise<TrashReview> {
  const id = newId("del"),
    now = d.now(),
    { where, space, ref } = scope;
  // Keep held trees intact. A root that contains a quarantined item also
  // stays separate, and a quarantined root is never part of the Trash list.
  const nodes = `WITH nodes(id,via,is_file,clean,held) AS (
   SELECT n.id,n.trashed_via,1,n.scan='clean',EXISTS(SELECT 1 FROM files_hold_item h WHERE h.file_id=n.id)
    FROM file n WHERE ${where}
   UNION ALL SELECT n.id,n.trashed_via,0,1,0 FROM folder n WHERE ${where}
 ), blocked(id) AS (SELECT coalesce(via,id) FROM nodes WHERE held OR NOT clean),
 roots AS (SELECT id FROM nodes WHERE via IS NULL AND clean AND id NOT IN(SELECT id FROM blocked))`;
  const result = await d.db
    .batch<Job>([
      scope.guard,
      // Only one outstanding review per user and space. An earlier tab will
      // have to ask again. Confirmed work is never replaced.
      d.db
        .prepare("DELETE FROM files_trash_job WHERE org_id=? AND user_id=? AND space=? AND confirmed IS NULL")
        .bind(p.orgId, p.userId, space),
      d.db
        .prepare(
          `INSERT INTO files_trash_job(id,org_id,user_id,space,session_key,created,expires)
     VALUES(?,?,?,?,?,?,?)`,
        )
        .bind(id, p.orgId, p.userId, space, p.filesSession, now, now + reviewLife),
      d.db
        .prepare(
          `${nodes} INSERT INTO files_trash_pick(job,target,is_file,is_root)
    SELECT ?3,id,is_file,via IS NULL FROM nodes WHERE coalesce(via,id) IN(SELECT id FROM roots)`,
        )
        .bind(p.orgId, ref, id),
      d.db
        .prepare(
          `UPDATE files_trash_job SET
     (roots,files,folders)=(SELECT coalesce(sum(is_root),0),coalesce(sum(is_file),0),count(*)-coalesce(sum(is_file),0)
       FROM files_trash_pick WHERE job=?1),
     (versions,bytes)=(SELECT count(*),coalesce(sum(v.bytes),0) FROM files_trash_pick k
       JOIN file_version v ON v.file_id=k.target WHERE k.job=?1 AND k.is_file=1)
     WHERE id=?1`,
        )
        .bind(id),
      d.db
        .prepare(
          `UPDATE files_trash_job SET skipped=
    (SELECT count(*) FROM folder n WHERE ${where} AND n.trashed_via IS NULL)+
    (SELECT count(*) FROM file n WHERE ${where} AND n.trashed_via IS NULL AND n.scan='clean')-roots
    WHERE id=?3`,
        )
        .bind(p.orgId, ref, id),
      d.db.prepare("SELECT * FROM files_trash_job WHERE id=?").bind(id),
    ])
    .catch(translated);
  const row = result.at(-1)?.results[0];
  if (!row) throw stale();
  return { ...summary(row), expiresAt: new Date(row.expires).toISOString() };
}
const pending = `SELECT t.*,(SELECT count(*) FROM file_deletion q WHERE q.batch_id=t.id) AS remaining
 FROM files_trash_job t WHERE t.org_id=?1 AND t.user_id=?2 AND t.space=?3 AND t.confirmed IS NOT NULL`;

async function status(d: Drive, p: Person, scope: Scope, id?: string) {
  const args = [p.orgId, p.userId, scope.space];
  const result = await d.db
    .batch<Job>([
      scope.guard,
      d.db
        .prepare(
          `${pending} ${id ? "AND t.id=?4" : "AND (t.expires>?4 OR remaining>0)"}
     ORDER BY (remaining>0) DESC,t.confirmed DESC LIMIT 5`,
        )
        .bind(...args, id ?? d.now()),
    ])
    .catch(translated);
  return result[1]!.results.map(progress);
}

async function advance(d: Drive, p: Person, scope: Scope, id: string, continuing = false) {
  // An already authorized queue also runs during scheduled cleanup, even
  // when every tab is closed. A visible progress panel can help it along.
  const now = d.now();
  const result = await d.db
    .batch([
      scope.guard,
      d.db
        .prepare(
          `UPDATE files_trash_job SET lease_until=? WHERE id=? AND org_id=? AND user_id=? AND space=?
   AND confirmed IS NOT NULL AND coalesce(lease_until,0)<=?
   AND EXISTS(SELECT 1 FROM file_deletion WHERE batch_id=files_trash_job.id)`,
        )
        .bind(now + 30000, id, p.orgId, p.userId, scope.space, now),
    ])
    .catch(translated);
  const ownsLease = result[1]!.meta.changes === 1;
  const release = () =>
    d.db
      .prepare("UPDATE files_trash_job SET lease_until=? WHERE id=? AND lease_until=?")
      .bind(d.now() + 1200, id, now + 30000)
      .run();
  if (ownsLease) {
    try {
      await drainDeletions(d, id, continuing);
    } catch {
      /* The queue survives a failed cleanup. Progress below is the durable count. */
    }
  }
  const [out] = await status(d, p, scope, id);
  if (!out) throw stale();
  if (ownsLease) {
    if (out.remaining > 0 && d.defer) {
      // Do useful work after returning the first receipt. Leave room before
      // the Worker and lease deadlines. A termination simply frees the queue
      // for the next scheduled pass once this short lease expires.
      const background = async () => {
        try {
          for (let i = 0; i < 8 && d.now() < now + 20000; i++) {
            const left = await d.db.prepare("SELECT 1 FROM file_deletion WHERE batch_id=? LIMIT 1").bind(id).first();
            if (!left) break;
            await drainDeletions(d, id, true);
          }
        } finally {
          await release();
        }
      };
      d.defer(background());
    } else await release();
  }
  return out;
}

async function confirm(d: Drive, p: Person, scope: Scope, a: Extract<TrashCommand, { op: "trashConfirm" }>) {
  const { id, items } = a,
    now = d.now();
  // No re-listing and no fresh match against "all in Trash". Only the exact
  // set shown in this session is eligible. SQL triggers invalidate entries
  // on change, and the preservation guard can abort the entire queue insert.
  await d.db
    .batch([
      scope.guard,
      d.db
        .prepare(
          `INSERT INTO files_trash_guard(valid)
    SELECT EXISTS(SELECT 1 FROM files_trash_job t
    WHERE id=?1 AND org_id=?2 AND user_id=?3 AND session_key=?4 AND space=?5 AND confirmed IS NULL AND expires>?6
     AND files+folders=?7 AND ?7=(SELECT count(*) FROM files_trash_pick k WHERE k.job=t.id))`,
        )
        .bind(id, p.orgId, p.userId, p.filesSession, scope.space, now, items),
      d.db
        .prepare(
          `INSERT INTO file_deletion(target_id,batch_id,org_id,user_id,requested_at)
    SELECT target,job,?,?,? FROM files_trash_pick WHERE job=?`,
        )
        .bind(p.orgId, p.userId, now, id),
      d.db.prepare("INSERT INTO files_trash_guard(valid) SELECT changes()=?").bind(items),
      ...detachDeleted(d, p.orgId, id),
      d.db.prepare("UPDATE files_trash_job SET confirmed=?,expires=?,session_key=NULL WHERE id=?").bind(now, now + history, id),
      d.db.prepare("DELETE FROM files_trash_pick WHERE job=?").bind(id),
      auditStmt(d, p.orgId, actorOf(p), "trash.confirmed", id, { items, space: scope.space }),
    ])
    .catch(translated);
  return advance(d, p, scope, id);
}

export async function handleTrash(d: Drive, p: Person, a: TrashCommand): Promise<TrashReplies[TrashCommand["op"]]> {
  const scope = context(d, p, a.space);
  switch (a.op) {
    case "trashReview":
      return review(d, p, scope);
    case "trashConfirm":
      return confirm(d, p, scope, a);
    case "trashProgress":
      return status(d, p, scope);
    case "trashContinue":
      return advance(d, p, scope, a.id, true);
  }
}
