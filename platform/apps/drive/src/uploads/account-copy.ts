import { DRIVE_PART_BYTES, type DriveSpace } from "@admetos/contracts";
import { placeFor } from "../access/destinations.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { checkSize } from "../storage/capacity.js";
import { abort } from "./abort.js";
import { finishOpen } from "./complete.js";
import { statusOf, storePart } from "./parts.js";
import type { UploadRow } from "./record.js";
import { openUpload } from "./reservations.js";
import { newId } from "../util.js";

// These server-side jobs never return an upload token, R2 key or part
// credential to either account. Each step follows a fresh identity, policy
// and version check in transfers.ts. Stored parts are resumable by receipt.
const copyRow = (d: Drive, id: string) =>
  d.db
    .prepare(
      `SELECT * FROM upload WHERE
  account_copy IS NOT NULL AND status IN ('open','completing','completed')
  AND json_extract(account_copy,'$.id')=?`,
    )
    .bind(id)
    .first<UploadRow>();

export async function abortCopy(d: Drive, id: string) {
  const row = await copyRow(d, id);
  if (row?.status === "open") await abort(d, row);
}

export async function advanceCopy(
  d: Drive,
  p: Extract<Principal, { kind: "person" }>,
  job: {
    id: string;
    review: string;
    expires: number;
    name: string;
    bytes: number;
    mediaType: string;
    sourceKey: string;
  },
): Promise<import("@admetos/contracts").CopyProgress> {
  let u = await copyRow(d, job.id);
  if (!u) {
    checkSize(d, job.bytes);
    const space: DriveSpace = p.personal ? { kind: "workspace" } : { kind: "private", userId: p.userId };
    const place = await placeFor(d, p, space, null);
    await openUpload(
      d,
      p.orgId,
      place,
      newId("fil"),
      { name: job.name, bytes: job.bytes, mediaType: job.mediaType },
      actorOf(p),
      "",
      p.role,
      undefined,
      undefined,
      undefined,
      undefined,
      job,
    );
    u = await copyRow(d, job.id);
  }
  const changed = () => new DriveError("conflict", "Check the receiving session and review the copy again");
  if (
    !u ||
    u.org_id !== p.orgId ||
    u.by_id !== p.userId ||
    u.account_copy !== job.review ||
    u.status !== "open" ||
    u.bytes !== job.bytes ||
    u.expires_at <= d.now()
  )
    throw changed();
  const done = new Set((await statusOf(d, u)).received);
  const size = (n: number) => Math.min(DRIVE_PART_BYTES, job.bytes - (n - 1) * DRIVE_PART_BYTES);
  let remaining = 4;
  for (let n = 1; n <= u.parts && remaining > 0; n++) {
    if (done.has(n)) continue;
    const object = await d.blobs.get(job.sourceKey, job.bytes ? { offset: (n - 1) * DRIVE_PART_BYTES, length: size(n) } : undefined);
    if (!object) throw changed();
    await storePart(d, u, n, new Uint8Array(await new Response(object.body).arrayBuffer()));
    done.add(n);
    remaining--;
  }
  if (done.size !== u.parts) return { transferred: [...done].reduce((sum, n) => sum + size(n), 0) };
  const latest = await copyRow(d, job.id);
  if (!latest || latest.id !== u.id) throw changed();
  const saved = await finishOpen(d, latest, "reject");
  return { transferred: saved.bytes, file: saved.id };
}
