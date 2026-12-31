import type { Drive } from "../core/context.js";
import { releaseObjects, removeSearch, type CleanupTicket } from "../storage/release.js";
import type { Maintenance } from "./maintenance.js";

type Job = CleanupTicket & { org_id: string; attempts: number };

/** Reserve fresh and retry slots independently so a sustained backlog
 * cannot crowd out either. UPDATE RETURNING makes overlapping invocations
 * disjoint. Unacknowledged rows retry after 5, 10, 20, 40 and 60 minutes. */
async function claim(d: Drive, kind: "index" | "object") {
  const { results } = await d.db
    .prepare(
      `WITH
    fresh AS (SELECT rowid FROM file_cleanup WHERE kind=?1 AND retry_at=0 ORDER BY rowid LIMIT 100),
    due AS (SELECT rowid FROM file_cleanup WHERE kind=?1 AND retry_at>0 AND retry_at<=?2 ORDER BY retry_at,rowid LIMIT 16)
    UPDATE file_cleanup SET retry_at=?2+min(300000*(1 << min(attempts,4)),3600000), attempts=min(31,attempts+1)
    WHERE rowid IN (SELECT rowid FROM fresh UNION ALL SELECT rowid FROM due)
    RETURNING org_id,ref,generation,attempts`,
    )
    .bind(kind, d.now())
    .all<Job>();
  return results;
}

/** Batch normal deletes. Retry each failed key separately so a single
 * failing object cannot keep an entire group in the queue. */
export async function cleanObjects(d: Drive, jobs: Maintenance) {
  const batch = await claim(d, "object");
  const fresh = batch.filter((j) => j.attempts === 1);
  if (fresh.length)
    await jobs.run("objects", () =>
      releaseObjects(
        d,
        fresh.map((j) => j.ref),
      ),
    );
  for (const job of batch) if (job.attempts > 1) await jobs.run("objects", () => releaseObjects(d, [job.ref]));
}

export async function cleanIndexes(d: Drive, jobs: Maintenance) {
  const groups = new Map<string, Job[]>();
  const batch = await claim(d, "index");
  for (const job of batch) {
    if (job.attempts > 1) {
      await jobs.run("indexes", () => removeSearch(d, job.org_id, [job.ref], [job]));
      continue;
    }
    const group = groups.get(job.org_id) ?? [];
    group.push(job);
    groups.set(job.org_id, group);
  }
  for (const [org, group] of groups)
    await jobs.run("indexes", () =>
      removeSearch(
        d,
        org,
        group.map((job) => job.ref),
        group,
      ),
    );
}
