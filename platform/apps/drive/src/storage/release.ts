import type { Drive } from "../core/context.js";
import { previewKey } from "./keys.js";

export type CleanupTicket = { ref: string; generation: string };

/** A receipt covers the generation present when the external call began.
 * A replacement request for the same key must survive a late reply. When
 * only previews were removed, retain the job if its hold has since ended. */
async function acknowledge(d: Drive, kind: "object" | "index", done: (CleanupTicket & { held?: number })[]) {
  if (!done.length) return;
  await d.db
    .prepare(
      `DELETE FROM file_cleanup WHERE rowid IN (
    SELECT q.rowid FROM json_each(?1) j CROSS JOIN file_cleanup q
    WHERE q.kind=?2 AND q.ref=json_extract(j.value,'$.ref')
      AND q.generation=json_extract(j.value,'$.generation')
      AND (coalesce(json_extract(j.value,'$.held'),0)=0 OR
        EXISTS(SELECT 1 FROM files_hold_archive WHERE object_key=q.ref))
  )`,
    )
    .bind(JSON.stringify(done), kind)
    .run();
}

/** References can only be copied from rows still present in the same
 * transaction. Once no version references an object, it cannot acquire a
 * new reference. An active preservation hold still keeps the original. */
export async function releaseObjects(d: Drive, keys: string[]): Promise<void> {
  if (!keys.length) return;
  // An eager delete may precede an unconfirmed PUT. Do not even take a
  // receipt for a deferred first attempt. Maintenance could claim it while
  // we are waiting for R2, making a check at acknowledgement too late.
  const { results } = await d.db
    .prepare(
      `SELECT DISTINCT value AS ref,
    (SELECT generation FROM file_cleanup WHERE kind='object' AND ref=value
      AND (retry_at=0 OR attempts>0)) generation,
    EXISTS(SELECT 1 FROM files_hold_archive WHERE object_key=value) held
    FROM json_each(?) WHERE NOT EXISTS (SELECT 1 FROM file_version WHERE object_key=value)`,
    )
    .bind(JSON.stringify(keys))
    .all<{ ref: string; held: number; generation: string | null }>();
  if (!results.length) return;
  const gone = results.map((r) => r.ref);
  const originals = results.filter((r) => !r.held).map((r) => r.ref);
  // Remove preview records first. A racing producer finds its record gone
  // and removes its own output.
  await d.db.prepare("DELETE FROM preview WHERE object_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(gone)).run();
  await d.blobs.delete([...originals, ...gone.flatMap((k) => [previewKey(k, "thumbnail"), previewKey(k, "text")])]);
  await acknowledge(
    d,
    "object",
    results.flatMap(({ ref, held, generation }) => (generation === null ? [] : [{ ref, held, generation }])),
  );
}

export async function removeSearch(d: Drive, org: string, ids: string[], claimed?: CleanupTicket[]) {
  if (!ids.length) return;
  const tickets =
    claimed ??
    (
      await d.db
        .prepare(
          `SELECT ref,generation FROM file_cleanup
    WHERE kind='index' AND org_id=? AND ref IN (SELECT value FROM json_each(?))`,
        )
        .bind(org, JSON.stringify(ids))
        .all<CleanupTicket>()
    ).results;
  await d.text.remove(ids);
  if (d.semantic) await d.semantic.remove(org, ids);
  await acknowledge(d, "index", tickets);
}

/** Use only after D1 committed the change and retained a file_cleanup
 * job. External failures cannot change the user's receipt. The scheduler
 * uses the strict operations above to report unacknowledged work. */
export async function releaseCommittedObjects(d: Drive, keys: string[]) {
  await releaseObjects(d, keys).catch(() => undefined);
}

export async function removeCommittedSearch(d: Drive, org: string, ids: string[]) {
  await removeSearch(d, org, ids).catch(() => undefined);
}
