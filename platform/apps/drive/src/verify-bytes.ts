import { DRIVE_PART_BYTES, type FilesCommand, type FilesReplies } from "@admetos/contracts";
import { enforce } from "./access/authority.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import type { Person } from "./core/identity.js";
import { currentActor } from "./current.js";
import { canonicalJson, hmacSha256Hex, sha256Hex } from "./util.js";

/** Only a member entitled to save this revision can inspect its digests.
 * The browser never submits device paths, local hashes or partial bytes. */
export async function verifyBytes(
  d: Drive,
  p: Person,
  { id, version, actor, includeParts }: Extract<FilesCommand, { op: "verifyBytes" }>,
): Promise<FilesReplies["verifyBytes"]> {
  const missing = () => new DriveError("not_found", "No such version");
  if (p.guest || p.consent || p.userId !== actor.person || p.orgId !== actor.workspace) throw missing();
  const live = await currentActor(d, p);
  if (live?.kind !== "person") throw missing();
  const file = (await visibleItem(d, live, id))?.file;
  if (!file || file.space.kind === "app") throw missing();
  await enforce(d, live, p.orgId, id, ["download", "offline", "copy"]);
  const v = await d.db
    .prepare(
      "SELECT v.bytes, v.version, v.sha256, f.version_id, length(p.digests) AS size, CASE WHEN ? THEN p.digests END AS digests " +
        "FROM file_version v JOIN file f ON f.id=v.file_id AND f.org_id=v.org_id " +
        "LEFT JOIN files_download_parts p ON p.org_id=v.org_id AND p.object_key=v.object_key " +
        "WHERE v.id=? AND v.file_id=? AND v.org_id=? AND v.scan='clean' AND f.trashed_at IS NULL AND f.scan='clean'",
    )
    .bind(includeParts ? 1 : 0, version, id, p.orgId)
    .first<{ bytes: number; version: number; sha256: string; version_id: string; size: number | null; digests: string | null }>();
  if (!v || !/^[0-9a-f]{64}$/.test(v.sha256)) throw missing();
  const count = Math.ceil(v.bytes / DRIVE_PART_BYTES);
  const indexed = count > 1 && v.size === count * 64;
  // Independent of a browser login so the same person can resume after
  // signing back in. A copied file and a second reader get different keys.
  // Rotating the service secret retires previous progress directories.
  const progressKey = indexed
    ? await hmacSha256Hex(d.urlSecret, canonicalJson(["files.download.local.v1", p.orgId, p.userId, id, version, v.sha256]))
    : undefined;
  return {
    version,
    number: v.version,
    current: version === v.version_id,
    bytes: v.bytes,
    storage: v.sha256,
    partBytes: DRIVE_PART_BYTES,
    ...(progressKey ? { progressId: (await sha256Hex(progressKey)).slice(0, 16) } : {}),
    ...(progressKey && v.digests ? { progressKey, parts: v.digests.match(/[0-9a-f]{64}/g) ?? [] } : {}),
  };
}
