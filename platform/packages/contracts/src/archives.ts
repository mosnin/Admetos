import * as z from "zod";
import { AppId } from "./ids.js";
import { ObjectKind, ObjectUrn, UniversalKind, parseUrn } from "./objects.js";
import { checkWorkspace } from "./placement.js";
import { Sha256Ref, canonicalJson } from "./policy.js";
import { OperationKey } from "./records.js";

/** Closed product inventory. The host checks all declared kinds, including those with no data. */
export const RecordInventory = z.strictObject({
  archiveVersion: z.literal(1),
  appId: AppId,
  orgId: z.string().min(1).max(128),
  snapshotId: OperationKey,
  kinds: z.array(z.strictObject({
    kind: ObjectKind, is: UniversalKind, schemaVersion: z.number().int().positive(),
    live: z.number().int().nonnegative(), deleted: z.number().int().nonnegative(),
  })).min(1).max(50),
}).superRefine(({ orgId, kinds }, ctx) => {
  try {
    checkWorkspace(orgId);
    if (/[\ud800-\udfff]/u.test(orgId)) throw new TypeError();
  } catch {
    ctx.addIssue({ code: "custom", message: "Expected a portable workspace id" });
  }
  let previous = "", count = 0;
  for (const { kind, live, deleted } of kinds) {
    if (kind <= previous) ctx.addIssue({ code: "custom", message: "List each kind once, in ascending order" });
    previous = kind;
    count += live + deleted;
  }
  if (!Number.isSafeInteger(count)) ctx.addIssue({ code: "custom", message: "Unsafe inventory total" });
});
export type RecordInventory = z.infer<typeof RecordInventory>;

/** One data line. A null value is an actual deletion. Never written records are absent. */
export const ArchivedRecord = z.strictObject({
  subject: ObjectUrn,
  version: z.number().int().positive(),
  value: z.record(z.string(), z.unknown()).nullable(),
}).refine(row => !!parseUrn(row.subject) && (row.value !== null || row.version > 1),
  "Expected a complete subject and a previous write before a deletion");
export type ArchivedRecord = z.infer<typeof ArchivedRecord>;

/** A detached description. Authenticate and approve it independently of the data file. */
export const RecordArchive = z.strictObject({
  inventory: RecordInventory,
  /** File bytes including the header and every terminating LF. */
  bytes: z.number().int().positive(),
  /** SHA-256 of the file. */
  digest: Sha256Ref,
  /** SHA-256 of every byte following the header line, including the final LF when present. */
  recordsDigest: Sha256Ref,
}).refine(({ inventory, bytes }) => {
  const header = new TextEncoder().encode(canonicalJson(inventory)).length + 1;
  const n = inventory.kinds.reduce((sum, k) => sum + k.live + k.deleted, 0);
  return n === 0 ? bytes === header : bytes - header >= n;
}, "Archive length cannot hold the declared records");
export type RecordArchive = z.infer<typeof RecordArchive>;
