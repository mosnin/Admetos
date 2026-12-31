import type { Drive } from "../core/context.js";
import { previewKey } from "./keys.js";

/**
 * Delete the objects no version reads any more. Safe after the check: a reference is only ever copied from a
 * row that exists inside the same transaction (a restore, a shared upload), so an object nothing reads can
 * never be read again.
 */
export async function releaseObjects(d: Drive, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const rows = await d.db
    .prepare(
      `SELECT DISTINCT value AS key,
    EXISTS(SELECT 1 FROM files_hold_archive WHERE object_key=value) held FROM json_each(?)
    WHERE NOT EXISTS (SELECT 1 FROM file_version WHERE object_key=value)`,
    )
    .bind(JSON.stringify(keys))
    .all<{ key: string; held: number }>();
  const gone = rows.results.map((r) => r.key);
  if (!gone.length) return;
  const originals = rows.results.filter((r) => !r.held).map((r) => r.key);
  // Previews go with their bytes. The rows first: a preview being made right now then sees its row gone and deletes what it wrote.
  await d.db.prepare("DELETE FROM preview WHERE object_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(gone)).run();
  await d.blobs.delete([...originals, ...gone.flatMap((k) => [previewKey(k, "thumbnail"), previewKey(k, "text")])]);
  // A release racing the preview cleanup must keep its new delete job.
  await d.db
    .prepare(
      `DELETE FROM file_cleanup WHERE kind='object' AND ref IN (SELECT value FROM json_each(?))
    AND (ref IN (SELECT value FROM json_each(?)) OR EXISTS(SELECT 1 FROM files_hold_archive WHERE object_key=ref))`,
    )
    .bind(JSON.stringify(gone), JSON.stringify(originals))
    .run();
}

export async function removeSearch(d: Drive, org: string, ids: string[]) {
  await d.text.remove(ids);
  if (d.semantic) await d.semantic.remove(org, ids);
  await d.db
    .prepare("DELETE FROM file_cleanup WHERE kind='index' AND org_id=? AND ref IN (SELECT value FROM json_each(?))")
    .bind(org, JSON.stringify(ids))
    .run();
}
