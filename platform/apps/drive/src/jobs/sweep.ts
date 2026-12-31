import type { Drive } from "../core/context.js";
import { pruneVersions } from "../items/retention.js";
import { expireChecks } from "../label-checks.js";
import { sweepHolds } from "../preservation.js";
import { backfillLocations } from "../search-locations.js";
import { indexSaved, makePreviews, queueEarlierCovers } from "../storage/previews.js";
import { continueSections } from "../text-sections.js";
import { cleanObjects, cleanIndexes } from "./cleanup.js";
import { expireMetadata, expireAccess, expirePlans, expireVersions } from "./expiry.js";
import { Maintenance } from "./maintenance.js";
import { syncMemory } from "./memory.js";
import { expireTransfers, recoverTransfers, releaseAbandoned } from "./transfers.js";
import { drainTrash, expireFolders, expireTrash } from "./trash.js";

async function repairSearch(d: Drive, now: number, jobs: Maintenance) {
  // Reindex old and interrupted clean uploads in bounded chunks. A per-file
  // failure cannot stop the trash sweep or suppress processing of other files.
  const pending = await d.db
    .prepare(
      `SELECT id,version_id FROM file WHERE (indexed_version IS NULL OR indexed_version<>version_id)
    AND index_failures<3 AND index_retry_at<=? AND scan='clean' AND trashed_at IS NULL ORDER BY updated_at,id LIMIT 12`,
    )
    .bind(now)
    .all<{ id: string; version_id: string }>();
  for (const row of pending.results) await jobs.run("search", () => indexSaved(d, row.id, row.version_id, "scheduled"));
}

async function syncRemembered(d: Drive, jobs: Maintenance) {
  // What Stored is told about remembered folders, caught up with every change since the last run (decision 26).
  // Least recently synced first, so every workspace gets its turn however many there are.
  const { results: remembering } = await d.db
    .prepare(
      `SELECT org_id FROM org_usage WHERE org_id IN (SELECT org_id FROM folder WHERE remember_by IS NOT NULL UNION SELECT org_id FROM memory_file)
       ORDER BY memory_synced_at IS NOT NULL, memory_synced_at, org_id LIMIT 50`,
    )
    .all<{ org_id: string }>();
  for (const r of remembering) await jobs.run("memory", () => syncMemory(d, r.org_id));
}

/** Sequence independent queues to bound pressure on D1 and R2. Each
 * operation rechecks its own retention and access conditions. A failure
 * cannot authorize later work or cancel a different queue. */
export async function sweep(d: Drive): Promise<{ aborted: number; finished: number; purged: number; previews: number }> {
  const now = d.now();
  const jobs = new Maintenance();
  await jobs.run("expiry", () => expireMetadata(d, now));
  await jobs.run("holds", () => sweepHolds(d, pruneVersions));
  await jobs.run("checks", () => expireChecks(d));
  await jobs.run("versions", () => expireVersions(d, now, jobs));
  await jobs.run("links", () => expireAccess(d, now));

  const aborted = await jobs.run("uploads", () => expireTransfers(d, now, jobs));
  const finished = await jobs.run("completions", () => recoverTransfers(d, now, jobs));
  await jobs.run("multipart", () => releaseAbandoned(d, jobs));
  await jobs.run("objects", () => cleanObjects(d, jobs));
  await jobs.run("indexes", () => cleanIndexes(d, jobs));

  const deleted = await jobs.run("deletions", () => drainTrash(d));
  const expired = await jobs.run("trash", () => expireTrash(d, now, jobs));
  await jobs.run("folders", () => expireFolders(d, now));
  await jobs.run("plans", () => expirePlans(d, now));

  await jobs.run("search", () => repairSearch(d, now, jobs));
  await jobs.run("sections", () => continueSections(d));
  await jobs.run("locations", () => backfillLocations(d));
  await jobs.run("covers", () => queueEarlierCovers(d));
  const previews = await jobs.run("previews", () => makePreviews(d));
  await jobs.run("memory", () => syncRemembered(d, jobs));
  jobs.finish();
  return { aborted: aborted ?? 0, finished: finished ?? 0, purged: (deleted ?? 0) + (expired ?? 0), previews: previews ?? 0 };
}
