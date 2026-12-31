import {
  DRIVE_BULK_UNDO_DAYS,
  type RecoveryCommand,
  type RecoveryReplies,
  type RecoveryPreview,
  type RecoveryIssue,
  type RecoveryProgress,
  type FileOperation,
  type VersionStorage,
} from "@admetos/contracts";
import { accessReport } from "./access/review.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { restoreVersion } from "./items/versions.js";
import { reviewVersions } from "./version-review.js";
const day = 86400000;
const span = DRIVE_BULK_UNDO_DAYS * day;
const iso = (n: number) => new Date(n).toISOString();
const key = () => "rwd_" + crypto.randomUUID().replaceAll("-", "");
const invalid = () => new DriveError("invalid", "Choose files and a time before now");
const stale = () => new DriveError("conflict", "Files changed. Review the selection again.");
const unavailable = () => new DriveError("not_found", "This file or recovery is no longer available");
const denied = () => new DriveError("forbidden", "This version cannot be changed");
type Candidate = {
  id: string;
  revision: number;
  version_id: string;
  created_at: number;
  modified: number;
  target: string | null;
  target_time: number | null;
  target_number: number | null;
  target_bytes: number | null;
  identical: number;
  locked: number;
  pending: number;
};
type Entry = { file: string; prior: string; revision: number; target: string };
type Plan = {
  id: string;
  org_id: string;
  actor: string;
  items: string;
  as_of: number;
  created_at: number;
  started_at: number | null;
  applied_at: number | null;
  expires_at: number;
  undo_of: string | null;
};
type Outcome = {
  plan_id: string;
  file_id: string;
  prior_id: string;
  new_id: string | null;
  revision: number | null;
  skipped: RecoveryIssue | null;
};

async function lifecycle(
  d: Drive,
  p: Person,
  a: Extract<RecoveryCommand, { op: "versionStorage" | "retention" }>,
): Promise<VersionStorage | null> {
  const item = await visibleItem(d, p, a.id);
  if (!item?.file || !item.writable) throw unavailable();
  const manager = (await accessReport(d, p, a.id)).manager;
  const now = d.now();
  const v = await d.db
    .prepare(
      `SELECT v.bytes,v.retained_by,v.retained_for,v.retained_at,v.retain_until,v.retain_reason,v.undo_until,
   CASE WHEN NOT EXISTS(SELECT 1 FROM file_version o WHERE o.object_key=v.object_key AND o.id<>v.id) THEN v.bytes ELSE 0 END AS exclusive_bytes,
   (SELECT count(*) FROM files_record WHERE version_id=v.id AND kind='signature' AND state='completed') AS signatures,
   (SELECT count(*) FROM files_approval WHERE version_id=v.id AND (state='approved' OR (state='pending' AND due_at>?1))) AS approvals,
   (SELECT count(*) FROM files_app_grant WHERE file_id=v.file_id AND version_id=v.id AND expires_at>?1 AND revoked_at IS NULL) AS apps,
   (SELECT count(*) FROM files_suggestion WHERE file_id=v.file_id AND version_id=v.id AND state='pending') AS proposals,
   (SELECT count(*) FROM files_draft WHERE source_id=v.file_id AND user_id=?2 AND org_id=v.org_id AND expires_at>?1
      AND json_extract(metadata,'$.source.version')=v.id) AS drafts
   FROM file_version v WHERE v.org_id=?3 AND v.file_id=?4 AND v.id=?5 AND v.scan='clean'`,
    )
    .bind(now, p.userId, p.orgId, a.id, a.version)
    .first<{
      bytes: number;
      retained_by: string | null;
      retained_for: string | null;
      retained_at: number | null;
      retain_until: number | null;
      retain_reason: string | null;
      undo_until: number | null;
      exclusive_bytes: number;
      apps: number;
      approvals: number;
      signatures: number;
      drafts: number;
      proposals: number;
    }>();
  if (!v) throw unavailable();
  const canChange = (!v.retained_by || manager || v.retained_by === p.userId) && !v.approvals && !v.signatures && !v.apps && !v.retained_for;
  if (a.op === "versionStorage") {
    return {
      bytes: v.bytes,
      exclusive: v.exclusive_bytes,
      pinned: v.retained_at !== null,
      ...(v.retain_until ? { expires: iso(v.retain_until) } : {}),
      ...(v.retain_reason ? { reason: v.retain_reason } : {}),
      ...(v.undo_until && v.undo_until > now ? { undoUntil: iso(v.undo_until) } : {}),
      approvals: v.approvals,
      signatures: v.signatures,
      apps: v.apps,
      proposals: v.proposals,
      drafts: v.drafts,
      canChange,
    };
  }
  if (!canChange) throw denied();
  const until = a.days ? now + a.days * day : null;
  const [write] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE file_version SET retained_by=COALESCE(retained_by,?),retained_at=COALESCE(retained_at,?),retain_reason=?,retain_until=?
    WHERE id=? AND file_id=? AND org_id=? AND retained_at IS ? AND retain_until IS ? AND retain_reason IS ? AND retained_for IS NULL
    AND NOT EXISTS(SELECT 1 FROM files_record WHERE version_id=file_version.id AND kind='signature' AND state='completed')
    AND NOT EXISTS(SELECT 1 FROM files_approval WHERE version_id=file_version.id AND (state='approved' OR (state='pending' AND due_at>?)))
    AND EXISTS(SELECT 1 FROM file WHERE id=? AND trashed_at IS NULL AND scan='clean')`,
      )
      .bind(p.userId, now, a.reason || null, until, a.version, a.id, p.orgId, v.retained_at, v.retain_until, v.retain_reason, now, a.id),
    auditStmt(d, p.orgId, actorOf(p), "version.retention", a.id, { version: a.version, until }, { when: "changes()=1", args: [] }),
  ]);
  if (!write?.meta.changes) throw stale();
  return null;
}

async function preview(d: Drive, p: Person, a: Extract<RecoveryCommand, { op: "previewRecovery" }>): Promise<RecoveryPreview> {
  const at = Date.parse(a.at),
    now = d.now();
  if (!Number.isFinite(at) || at > now || !!a.files === !!a.space || (a.files && a.before)) throw invalid();
  const ids = a.files ? [...new Set(a.files)] : null;
  const kind = a.space?.split(":")[0] ?? "";
  const ref = kind === "private" ? p.userId : (a.space?.split(":")[1] ?? "");
  if (
    kind === "team" &&
    p.role === "member" &&
    !(await d.db.prepare("SELECT 1 FROM team_member WHERE org_id=? AND team_id=? AND user_id=?").bind(p.orgId, ref, p.userId).first())
  )
    throw unavailable();
  const candidates = await d.db
    .prepare(
      `SELECT f.id,f.revision,f.version_id,f.created_at,current.created_at AS modified,
     old.id AS target, old.version AS target_number,old.created_at AS target_time,old.bytes AS target_bytes,
     (old.sha256=f.sha256) AS identical,
     EXISTS(SELECT 1 FROM files_content_lock l WHERE l.file_id=f.id AND (l.expires_at IS NULL OR l.expires_at>?3)) AS locked,
     EXISTS(SELECT 1 FROM files_approval ap WHERE ap.file_id=f.id AND ap.state='pending' AND ap.due_at>?3) AS pending
    FROM ${ids ? "json_each(?4) picks CROSS JOIN " : ""}file f JOIN file_version current ON current.id=f.version_id
    LEFT JOIN file_version old ON old.id=(SELECT v.id FROM file_version v WHERE v.file_id=f.id AND v.created_at<=?2 AND v.scan='clean' ORDER BY v.version DESC LIMIT 1)
    WHERE f.org_id=?1 AND f.scan='clean' AND f.trashed_at IS NULL AND
      ${
        ids
          ? "f.id=picks.value"
          : `f.space_kind=?4 AND f.space_ref=?5 AND current.created_at>?2
       AND (?6 IS NULL OR (current.created_at,f.id)<(?6,?7))`
      }
     ORDER BY modified DESC,f.id DESC LIMIT ${ids ? 100 : 41}`,
    )
    .bind(p.orgId, at, now, ...(ids ? [JSON.stringify(ids)] : [kind, ref, a.before ? Date.parse(a.before.time) : null, a.before?.id ?? null]))
    .all<Candidate>();
  const rows = candidates.results;
  const more = !ids && rows.length > 40;
  if (more) rows.pop();
  const visible = await visiblePage(
    d,
    p,
    rows.map((row) => row.id),
  );
  const items: RecoveryPreview["items"] = [],
    entries: Entry[] = [];
  for (const row of rows) {
    const item = visible.get(row.id);
    if (!item?.file || item.file.versionId !== row.version_id) continue;
    const issue: RecoveryIssue | undefined = !item.writable
      ? "readOnly"
      : row.locked
        ? "locked"
        : row.pending
          ? "approvals"
          : !row.target
            ? row.created_at > at
              ? "createdLater"
              : "noVersion"
            : row.identical
              ? "same"
              : undefined;
    items.push({
      id: row.id,
      name: item.file.name,
      current: item.file.version,
      currentBytes: item.file.bytes,
      ...(row.target ? { versionId: row.target, version: row.target_number!, when: iso(row.target_time!), bytes: row.target_bytes! } : {}),
      ...(issue ? { issue } : {}),
    });
    if (!issue && row.target) entries.push({ file: row.id, prior: row.version_id, target: row.target, revision: row.revision });
  }
  const result: RecoveryPreview = {
    items,
    ...(ids ? { hidden: ids.length - items.length } : {}),
    ...(more ? { before: { time: iso(rows.at(-1)!.modified), id: rows.at(-1)!.id } } : {}),
  };
  if (entries.length) {
    const plan = key(),
      expires = now + 15 * 60000;
    await d.db
      .prepare("INSERT INTO files_rewind(id,org_id,actor,as_of,created_at,expires_at,items) VALUES (?,?,?,?,?,?,?)")
      .bind(plan, p.orgId, p.userId, at, now, expires, JSON.stringify(entries))
      .run();
    result.plan = plan;
    result.expires = iso(expires);
  }
  return result;
}

async function get(d: Drive, p: Person, id: string) {
  const plan = await d.db
    .prepare("SELECT * FROM files_rewind WHERE id=? AND org_id=? AND actor=? AND expires_at>?")
    .bind(id, p.orgId, p.userId, d.now())
    .first<Plan>();
  if (!plan) throw unavailable();
  return plan;
}
const outcomes = async (d: Drive, id: string) =>
  (await d.db.prepare("SELECT * FROM files_rewind_item WHERE plan_id=?").bind(id).all<Outcome>()).results;
function progress(plan: Plan, rows: Outcome[], entries: Entry[]): RecoveryProgress {
  const counts = new Map<RecoveryIssue, number>();
  for (const row of rows) if (row.skipped) counts.set(row.skipped, (counts.get(row.skipped) ?? 0) + 1);
  return {
    plan: plan.id,
    total: entries.length,
    done: rows.length,
    applied: rows.filter((r) => r.new_id).length,
    issues: [...counts].map(([issue, count]) => ({ issue, count })),
    expires: iso(plan.expires_at),
  };
}
async function apply(d: Drive, p: Person, id: string, files?: string[]): Promise<RecoveryProgress> {
  if (!canWrite(p)) throw denied();
  let plan = await get(d, p, id);
  const now = d.now();
  if (plan.started_at === null) {
    if (!files) throw invalid();
    const selected = new Set(files);
    const entries = (JSON.parse(plan.items) as Entry[]).filter((e) => selected.has(e.file));
    if (entries.length !== selected.size || !entries.length) throw invalid();
    await d.db
      .prepare("UPDATE files_rewind SET items=?,started_at=?,expires_at=? WHERE id=? AND started_at IS NULL AND expires_at>?")
      .bind(JSON.stringify(entries), now, now + span, id, now)
      .run();
    plan = await get(d, p, id);
  }
  const entries = JSON.parse(plan.items) as Entry[];
  if (files && (files.length !== entries.length || entries.some((e) => !files.includes(e.file)))) throw stale();
  const prior = await outcomes(d, id);
  if (plan.applied_at) return progress(plan, prior, entries);
  const done = new Set(prior.map((i) => i.file_id));
  // Short batches stay within Worker subrequest limits. Concurrent or retried
  // calls are harmless because the version insert and receipt are guarded.
  for (const e of entries.filter((x) => !done.has(x.file)).slice(0, 5)) {
    try {
      await restoreVersion(d, p, e.file, e.target, { plan: id, expected: e.prior, revision: e.revision, until: plan.expires_at });
    } catch (err) {
      if (!(err instanceof DriveError) || !["not_found", "conflict", "forbidden"].includes(err.code)) throw err;
      const issue = err.code === "conflict" ? "changed" : "unavailable";
      await d.db
        .prepare("INSERT OR IGNORE INTO files_rewind_item(plan_id,file_id,prior_id,skipped) VALUES(?,?,?,?)")
        .bind(id, e.file, e.prior, issue)
        .run();
    }
  }
  const rows = await outcomes(d, id);
  if (rows.length === entries.length)
    await d.db.prepare("UPDATE files_rewind SET applied_at=? WHERE id=? AND applied_at IS NULL").bind(d.now(), id).run();
  return progress(plan, rows, entries);
}
async function undo(d: Drive, p: Person, id: string) {
  const original = await get(d, p, id);
  if (!original.applied_at || original.undo_of) throw stale();
  const entries = (await outcomes(d, id)).flatMap((row) =>
    row.new_id ? [{ file: row.file_id, prior: row.new_id, revision: row.revision!, target: row.prior_id }] : [],
  );
  if (!entries.length) throw stale();
  const now = d.now();
  await d.db
    .prepare(
      `INSERT OR IGNORE INTO files_rewind(id,org_id,actor,as_of,created_at,expires_at,started_at,items,undo_of)
     SELECT ?,org_id,actor,created_at,?,?,?,?,id FROM files_rewind WHERE id=? AND org_id=? AND actor=? AND expires_at>?`,
    )
    .bind(key(), now, now + span, now, JSON.stringify(entries), id, p.orgId, p.userId, now)
    .run();
  const result = await d.db
    .prepare("SELECT id FROM files_rewind WHERE undo_of=? AND org_id=? AND actor=?")
    .bind(id, p.orgId, p.userId)
    .first<{ id: string }>();
  if (!result) throw stale();
  return apply(d, p, result.id);
}

async function operations(d: Drive, p: Person, offset = 0): Promise<RecoveryReplies["operations"]> {
  const now = d.now(),
    limit = 20;
  type Row = {
    id: string;
    op: FileOperation["op"];
    at: number;
    expires: number;
    total: number;
    applied: number;
    skipped: number;
    running: number;
    undoing: number;
    next_id: string | null;
    digest: string | null;
    amount: number | null;
  };
  const rows = (
    await d.db
      .prepare(
        `SELECT b.id,b.op,b.applied_at AS at,b.expires_at AS expires,b.count AS total,
  json_array_length(b.result,'$.applied') AS applied,json_array_length(b.result,'$.skipped') AS skipped,
  0 AS running,b.undoes IS NOT NULL AS undoing,u.id AS next_id,u.digest,u.count AS amount
  FROM bulk_plan b LEFT JOIN bulk_plan u ON u.id=json_extract(b.result,'$.undo.plan') AND u.org_id=b.org_id AND u.actor=b.actor
    AND u.expires_at>?3 AND u.applied_at IS NULL AND u.count>0
  WHERE b.org_id=?1 AND b.actor='user:'||?2 AND b.applied_at IS NOT NULL AND b.expires_at>?3
  UNION ALL
  SELECT r.id,'rewind',COALESCE(r.applied_at,r.started_at),r.expires_at,json_array_length(r.items),
   (SELECT count(*) FROM files_rewind_item i WHERE i.plan_id=r.id AND i.new_id IS NOT NULL),
   (SELECT count(*) FROM files_rewind_item i WHERE i.plan_id=r.id AND i.skipped IS NOT NULL),
   r.applied_at IS NULL,r.undo_of IS NOT NULL,
   CASE WHEN r.undo_of IS NULL AND NOT EXISTS(SELECT 1 FROM files_rewind u WHERE u.undo_of=r.id) THEN r.id END,NULL,NULL
  FROM files_rewind r WHERE r.org_id=?1 AND r.actor=?2 AND r.started_at IS NOT NULL AND r.expires_at>?3
  ORDER BY at DESC,id DESC LIMIT ?4 OFFSET ?5`,
      )
      .bind(p.orgId, p.userId, now, limit + 1, offset)
      .all<Row>()
  ).results;
  const more = rows.length > limit;
  if (more) rows.pop();
  return {
    items: rows.map((r) => ({
      id: r.id,
      op: r.op,
      total: r.total,
      applied: r.applied,
      skipped: r.skipped,
      at: iso(r.at),
      expires: iso(r.expires),
      state: r.running ? "running" : "complete",
      undoing: !!r.undoing,
      ...(r.next_id && r.digest && r.amount ? { undo: { plan: r.next_id, digest: r.digest, count: r.amount } } : {}),
      ...(r.op === "rewind" && r.next_id && r.applied && !r.running ? { canUndo: true } : {}),
    })),
    ...(more ? { next: offset + limit } : {}),
  };
}
export async function handleRecovery(d: Drive, p: Person, a: RecoveryCommand): Promise<RecoveryReplies[keyof RecoveryReplies]> {
  if (p.guest) throw denied();
  switch (a.op) {
    case "reviewVersions":
      return reviewVersions(d, p, a);
    case "retention":
    case "versionStorage":
      return lifecycle(d, p, a);
    case "previewRecovery":
      return preview(d, p, a);
    case "runRecovery":
      return apply(d, p, a.plan, a.files);
    case "undoRecovery":
      return undo(d, p, a.plan);
    case "operations":
      return operations(d, p, a.offset);
  }
}
