import { DRIVE_PART_BYTES, type FilesCommand, type FilesReplies } from "@admetos/contracts";
import type { Person } from "./guest.js";
import { currentActor } from "./current.js";
import { DriveError, type Drive, visibleItem } from "./drive.js";
import { enforce } from "./delivery.js";

/** Return only the digest of a selected, downloadable revision. The local
 * comparison file, its digest, size and name never need to leave the tab.
 * The browser repeats this call before showing the outcome of a long read. */
export async function verifyBytes(
  d: Drive,
  p: Person,
  { id, version, actor }: Extract<FilesCommand, { op: "verifyBytes" }>,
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
      "SELECT v.bytes, v.version, v.sha256, f.version_id FROM file_version v JOIN file f ON f.id=v.file_id AND f.org_id=v.org_id " +
        "WHERE v.id=? AND v.file_id=? AND v.org_id=? AND v.scan='clean' AND f.trashed_at IS NULL AND f.scan='clean'",
    )
    .bind(version, id, p.orgId)
    .first<{ bytes: number; version: number; sha256: string; version_id: string }>();
  if (!v || !/^[0-9a-f]{64}$/.test(v.sha256)) throw missing();
  return { version, number: v.version, current: version === v.version_id, bytes: v.bytes, storage: v.sha256, partBytes: DRIVE_PART_BYTES };
}
