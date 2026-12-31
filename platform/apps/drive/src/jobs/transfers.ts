import { fileRow } from "../access/authority.js";
import { DriveError, type Drive } from "../core/context.js";
import { abort, abortClaim, releaseMultipart } from "../uploads/abort.js";
import { claimStranded, manifest, ownsClaim, STRANDED_MS } from "../uploads/claims.js";
import { finish } from "../uploads/complete.js";
import { mayFinish } from "../uploads/eligibility.js";
import { PendingScan, type UploadRow } from "../uploads/record.js";
import { heldWeb } from "../uploads/recovery.js";
import type { Maintenance } from "./maintenance.js";

export async function expireTransfers(d: Drive, now: number, jobs: Maintenance) {
  let count = 0;
  const { results: expired } = await d.db
    .prepare("SELECT * FROM upload WHERE status = 'open' AND expires_at <= ? ORDER BY expires_at,id LIMIT 100")
    .bind(now)
    .all<UploadRow>();
  for (const u of expired)
    await jobs.run("uploads", async () => {
      await abort(d, u);
      count++;
    });
  return count;
}

export async function recoverTransfers(d: Drive, now: number, jobs: Maintenance) {
  let count = 0;
  // A held personal upload needs a deliberate retry. Do not publish it
  // automatically or let it starve interrupted completions in this batch.
  const { results: stuck } = await d.db
    .prepare(
      `SELECT * FROM upload WHERE status='completing'
    AND completing_at<=? AND NOT (${heldWeb} AND expires_at>?) ORDER BY completing_at,id LIMIT 20`,
    )
    .bind(now - STRANDED_MS, now)
    .all<UploadRow>();
  for (const candidate of stuck)
    await jobs.run("completions", async () => {
      const u = await claimStranded(d, candidate);
      if (!u) return;
      const parts = await manifest(d, u);
      if ((await fileRow(d, u.file_id))?.version_id === u.version_id) {
        const guard = ownsClaim(u);
        await d.db
          .prepare(`UPDATE upload SET status = 'completed' WHERE ${guard.when}`)
          .bind(...guard.args)
          .run();
      } else if (!parts || (u.scan_wait && u.expires_at <= now) || !(await mayFinish(d, u))) await abortClaim(d, u);
      else {
        try {
          await finish(d, u, parts, u.by_type === "link" ? "retain" : "reject", "recovery");
        } catch (err) {
          if (err instanceof PendingScan) return;
          // These terminal outcomes have already cleaned up the upload.
          if (!(err instanceof DriveError && (err.code === "blocked" || err.code === "conflict"))) throw err;
        }
      }
      count++;
    });
  return count;
}

export async function releaseAbandoned(d: Drive, jobs: Maintenance) {
  const abandoned = await d.db
    .prepare("SELECT * FROM upload WHERE status='aborted' AND store_upload_id IS NOT NULL LIMIT 20")
    .all<UploadRow>();
  for (const u of abandoned.results) await jobs.run("multipart", () => releaseMultipart(d, u));
}
