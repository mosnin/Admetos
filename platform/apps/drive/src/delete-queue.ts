import { DRIVE_EVENT_DATA, DRIVE_EVENT_TYPES, driveUrn } from "@admetos/contracts";
import { outboundTraceparent } from "@admetos/sdk/trace";
import type { Drive } from "./core/context.js";
import { newId } from "./util.js";

type Pending = { id: string; org_id: string; space_kind: string; space_ref: string; erased_by: string; batch_id: string };
type Result = { removed: number; objects: string[]; ids: Map<string, string[]> };
const columns = `f.id,f.org_id,f.space_kind,f.space_ref,q.user_id AS erased_by,q.batch_id`;
const empty = `NOT EXISTS (SELECT 1 FROM file WHERE folder_id=f.id) AND NOT EXISTS (SELECT 1 FROM folder child WHERE child.parent_id=f.id)`;
const list = "SELECT value FROM json_each(?1)";
// Each selected file is already irreversibly queued. Guard the *queue*
// as well as the current revision, so two Workers selecting the same page
// cannot both debit bytes or emit a second audit entry.
function current(d: Drive, kind: "file" | "folder", rows: Pending[]) {
  return d.db
    .prepare(
      `INSERT INTO files_trash_guard(valid)
 SELECT count(*)=json_array_length(?1) FROM json_each(?1) j
 JOIN file_deletion q ON q.target_id=json_extract(j.value,'$.id')
 JOIN ${kind} f ON f.id=q.target_id
 WHERE f.trashed_at IS NOT NULL AND f.org_id=q.org_id
 AND q.batch_id=json_extract(j.value,'$.batch_id') AND q.org_id=json_extract(j.value,'$.org_id')
 AND q.user_id=json_extract(j.value,'$.erased_by')
 AND f.space_kind=json_extract(j.value,'$.space_kind') AND f.space_ref=json_extract(j.value,'$.space_ref')
 AND ${kind === "folder" ? empty : "f.revision=json_extract(j.value,'$.revision')"}`,
    )
    .bind(JSON.stringify(rows));
}

function audit(d: Drive, kind: "file" | "folder", rows: Pending[]) {
  const values = rows.map((r) => [
    newId("aud"),
    r.org_id,
    r.erased_by,
    r.id,
    JSON.stringify({ reason: "purged", space: r.space_kind, ref: r.space_ref }),
  ]);
  return d.db
    .prepare(
      `INSERT INTO audit_log(id,at,org_id,actor_type,actor_id,action,target,detail,trace_id)
  SELECT json_extract(value,'$[0]'),?2,json_extract(value,'$[1]'),'user',json_extract(value,'$[2]'),?3,
   json_extract(value,'$[3]'),json_extract(value,'$[4]'),?4 FROM json_each(?1)`,
    )
    .bind(JSON.stringify(values), d.now(), kind + ".deleted", outboundTraceparent() ?? null);
}

function events(d: Drive, rows: Pending[]) {
  const type = DRIVE_EVENT_TYPES.fileDeleted;
  const values = rows.map((r) => [
    newId("dev"),
    r.org_id,
    driveUrn("file", r.id),
    JSON.stringify(
      DRIVE_EVENT_DATA[type].parse({
        org: r.org_id,
        fileId: r.id,
        space: r.space_kind,
        by: { type: "user", id: r.erased_by },
        reason: "purged",
      }),
    ),
  ]);
  return d.db
    .prepare(
      `INSERT INTO outbox(id,org_id,type,subject,data,trace_id,created_at)
  SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),?2,json_extract(value,'$[2]'),
   json_extract(value,'$[3]'),?3,?4 FROM json_each(?1)`,
    )
    .bind(JSON.stringify(values), type, outboundTraceparent() ?? null, d.now());
}

function race(e: unknown): false {
  if (!String(e).includes("trash_review_changed")) throw e;
  return false;
}

/** Reclaim a bounded group in a single D1 transaction. Compare survivors
 * against the entire page, including duplicate revisions and copies that
 * share an object. The oldest remaining version assumes its storage cost.
 * The file_cleanup triggers retain any keys beyond the immediate R2 limit
 * as well as unfinished external work if the Worker closes after commit. */
export async function takeFiles(d: Drive, batch: string | undefined, limit: number): Promise<Result> {
  const result: Result = { removed: 0, objects: [], ids: new Map() };
  const rows = (
    await d.db
      .prepare(
        `SELECT ${columns},f.revision FROM file_deletion q JOIN file f ON f.id=q.target_id
   WHERE f.trashed_at IS NOT NULL ${batch ? "AND q.batch_id=?" : ""}
   ORDER BY q.requested_at,q.target_id LIMIT ?`,
      )
      .bind(...(batch ? [batch] : []), limit)
      .all<Pending & { revision: number }>()
  ).results;
  if (!rows.length) return result;
  const ids = JSON.stringify(rows.map((r) => r.id));
  const orgs = JSON.stringify([...new Set(rows.map((r) => r.org_id))]);
  const survivor = `FROM file_version o WHERE o.object_key=v.object_key AND o.file_id NOT IN (${list})`;
  const saved = await d.db
    .batch<{ object_key: string }>([
      current(d, "file", rows),
      d.db.prepare(`SELECT DISTINCT object_key FROM file_version WHERE file_id IN (${list}) LIMIT 320`).bind(ids),
      d.db
        .prepare(
          `INSERT INTO storage_day(org_id,day,peak_bytes,statement_version)
    SELECT org_id,?2,used_bytes,1 FROM org_usage WHERE org_id IN (${list})
    ON CONFLICT(org_id,day) DO UPDATE SET peak_bytes=max(peak_bytes,excluded.peak_bytes)`,
        )
        .bind(orgs, new Date(d.now()).toISOString().slice(0, 10)),
      d.db
        .prepare(
          `WITH charges AS MATERIALIZED (
     SELECT v.org_id,sum(v.bytes) AS released FROM file_version v
     WHERE v.file_id IN (${list}) AND v.counted=1 AND NOT EXISTS (SELECT 1 ${survivor})
     GROUP BY v.org_id
    ) UPDATE org_usage SET used_bytes=max(0,used_bytes-(SELECT released FROM charges c WHERE c.org_id=org_usage.org_id))
      WHERE org_id IN (SELECT org_id FROM charges)`,
        )
        .bind(ids),
      d.db
        .prepare(
          `UPDATE file_version SET counted=1 WHERE id IN (
      SELECT (SELECT o.id ${survivor} ORDER BY o.created_at,o.id LIMIT 1) FROM file_version v
       WHERE v.file_id IN (${list}) AND v.counted=1)`,
        )
        .bind(ids),
      d.db.prepare(`DELETE FROM share WHERE target_kind='file' AND target_id IN (${list})`).bind(ids),
      d.db.prepare(`DELETE FROM file_version WHERE file_id IN (${list})`).bind(ids),
      d.db.prepare(`DELETE FROM file WHERE id IN (${list}) AND trashed_at IS NOT NULL`).bind(ids),
      d.db.prepare("INSERT INTO files_trash_guard(valid) SELECT changes()=?").bind(rows.length),
      events(d, rows),
      audit(d, "file", rows),
    ])
    .catch(race);
  if (!saved) return result;
  for (const r of rows) {
    const group = result.ids.get(r.org_id) ?? [];
    group.push(r.id);
    result.ids.set(r.org_id, group);
  }
  result.removed = rows.length;
  result.objects = saved[1]!.results.map((r) => r.object_key);
  return result;
}

/** Only remove leaves. A concurrent sweep or a late child rolls the page
 * back without creating audit entries for folders that are still present. */
export async function takeFolders(d: Drive, batch: string | undefined, limit: number) {
  const rows = (
    await d.db
      .prepare(
        `SELECT ${columns} FROM file_deletion q JOIN folder f ON f.id=q.target_id
   WHERE q.target_id GLOB 'fld_*' AND f.trashed_at IS NOT NULL AND ${empty} ${batch ? "AND q.batch_id=?" : ""}
   ORDER BY q.requested_at,q.target_id LIMIT ?`,
      )
      .bind(...(batch ? [batch] : []), limit)
      .all<Pending>()
  ).results;
  if (!rows.length) return 0;
  const saved = await d.db
    .batch([
      current(d, "folder", rows),
      d.db.prepare(`DELETE FROM folder WHERE id IN (${list}) AND trashed_at IS NOT NULL`).bind(JSON.stringify(rows.map((r) => r.id))),
      d.db.prepare("INSERT INTO files_trash_guard(valid) SELECT changes()=?").bind(rows.length),
      audit(d, "folder", rows),
    ])
    .catch(race);
  return saved ? rows.length : 0;
}
