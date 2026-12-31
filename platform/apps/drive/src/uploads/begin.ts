import {
  DRIVE_PART_BYTES,
  DriveName,
  type DriveFile,
  type DriveSpace,
  type DriveUploadTicket,
  type FileCollision,
} from "@admetos/contracts";
import { fileFor } from "../access/authority.js";
import { placeFor } from "../access/destinations.js";
import { CONTRIBUTE } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";
import type { FileRow } from "../core/rows.js";
import { beginDrop, reviewReplacement } from "../drop.js";
import { checkContentLock } from "../items/locks.js";
import { beginProduct } from "../products.js";
import { beginExcerpts } from "../source-access.js";
import { checkSize, ensureOrg } from "../storage/capacity.js";
import { beginSync } from "../sync.js";
import { completeUpload } from "./complete.js";
import { putPart } from "./parts.js";
import { openUpload } from "./reservations.js";
import { canonicalJson, newId, sha256Hex } from "../util.js";

/** Resolve exact destinations beyond the first visible page. Return the newest
 * match and multiplicity, so an ambiguous replacement can never be implicit. */
export async function preflight(
  d: Drive,
  p: Principal,
  input: { folder: string | null; space: string; names: string[]; reviewReplacement?: true },
): Promise<FileCollision[]> {
  if (p.kind !== "person") throw new DriveError("forbidden", "Only people can upload here");
  const space: DriveSpace =
    input.space === "private"
      ? { kind: "private", userId: p.userId }
      : input.space === "workspace"
        ? { kind: "workspace" }
        : { kind: "team", teamId: input.space.slice(5) };
  const target = await placeFor(d, p, space, input.folder);
  const names = JSON.stringify(input.names.map((n) => n.trim()));
  const rows = await d.db
    .prepare(
      `WITH matches AS (
    SELECT id,name,version_id,bytes,updated_at FROM file
      WHERE org_id=?1 AND space_kind=?2 AND space_ref=?3 AND folder_id IS ?4 AND trashed_at IS NULL
        AND scan='clean' AND name COLLATE NOCASE IN (SELECT value FROM json_each(?5))
    UNION ALL SELECT id,name,NULL,NULL,coalesce(updated_at,created_at) FROM folder
      WHERE org_id=?1 AND space_kind=?2 AND space_ref=?3 AND parent_id IS ?4 AND trashed_at IS NULL
        AND name COLLATE NOCASE IN (SELECT value FROM json_each(?5))
    ), ranked AS (
      SELECT *,count(*) OVER(PARTITION BY lower(name)) AS copies,
        row_number() OVER(PARTITION BY lower(name) ORDER BY updated_at DESC,id) AS n FROM matches
    ) SELECT * FROM ranked WHERE n=1`,
    )
    .bind(p.orgId, target.kind, target.ref, target.folderId, names)
    .all<{ id: string; name: string; version_id: string | null; bytes: number | null; updated_at: number; copies: number }>();
  return Promise.all(
    rows.results.map(async (r) => {
      const audience =
        input.reviewReplacement && r.version_id && r.copies === 1
          ? await reviewReplacement(d, p, r.id, r.version_id, target.folderId)
          : undefined;
      return {
        id: r.id,
        name: r.name,
        updatedAt: iso(r.updated_at),
        matches: r.copies,
        ...(audience ? { audience } : {}),
        ...(r.version_id ? { versionId: r.version_id, bytes: r.bytes! } : {}),
      };
    }),
  );
}

export async function startUpload(
  d: Drive,
  p: Principal,
  input: {
    space?: DriveSpace;
    folderId?: string | null;
    name: string;
    bytes: number;
    mediaType?: string | undefined;
    replaceFileId?: string | undefined;
    baseVersionId?: string;
    checkoutToken?: string;
    resumable?: boolean;
    startIntent?: string;
    drop?: import("@admetos/contracts").DropApproval;
    sync?: import("@admetos/contracts").SyncUpload;
    product?: import("@admetos/contracts").FileCreationApproval;
  },
): Promise<DriveUploadTicket> {
  const name = DriveName.safeParse(input.name);
  if (!name.success) throw new DriveError("invalid", "A file needs a name without slashes");
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) throw new DriveError("invalid", "bytes must be a whole number");
  checkSize(d, input.bytes);
  await ensureOrg(d, p.orgId, p.kind !== "agent" && p.personal);
  if (
    input.mediaType === "application/x-age" &&
    (p.kind !== "person" ||
      p.guest ||
      input.product ||
      !(await d.db.prepare("SELECT 1 FROM files_accept_encrypted WHERE org_id=?").bind(p.orgId).first()))
  )
    throw new DriveError("forbidden", "Encrypted uploads are disabled in this workspace");
  if (p.kind === "app" && p.selection && (!input.baseVersionId || input.replaceFileId !== p.selection.file))
    throw new DriveError("forbidden", "Select a current file to replace");
  if (p.kind === "person" && p.guest && (!input.replaceFileId || !input.baseVersionId || input.replaceFileId !== p.guest.item))
    throw new DriveError("forbidden", "An invited editor may replace only the selected revision");
  let place: { kind: FileRow["space_kind"]; ref: string; folderId: string | null };
  let fileId: string;
  let checkoutToken: string | undefined;
  if (input.checkoutToken !== undefined && (!input.baseVersionId || !/^lck_[0-9a-f]{32}$/.test(input.checkoutToken)))
    throw new DriveError("invalid", "Check-in needs a valid check-out and base version");
  if (input.baseVersionId && !input.replaceFileId) throw new DriveError("invalid", "Only replacements can name a base version");
  if (input.replaceFileId) {
    const { file } = await fileFor(d, p, input.replaceFileId, CONTRIBUTE);
    if (input.baseVersionId && file.version_id !== input.baseVersionId) throw new DriveError("conflict", "The file has changed");
    checkoutToken = await checkContentLock(d, file.id, p, input.baseVersionId);
    if (input.checkoutToken !== undefined && checkoutToken !== input.checkoutToken)
      throw new DriveError("conflict", "The check-out changed. Review the file again");
    if (file.trashed_at !== null) throw new DriveError("conflict", "That file is in the trash");
    place = { kind: file.space_kind, ref: file.space_ref, folderId: file.folder_id };
    fileId = file.id;
  } else {
    place = await placeFor(d, p, input.space, input.folderId ?? null);
    fileId = newId("fil");
  }
  if (input.product && (input.replaceFileId || p.kind !== "person")) throw new DriveError("forbidden", "Create a new file as a person");
  if (input.sync && (input.product || p.kind !== "person" || p.guest || input.folderId !== place.folderId))
    throw new DriveError("forbidden", "Choose a sync folder");
  if (input.drop && (input.sync || input.product || input.checkoutToken || (input.replaceFileId && !input.baseVersionId)))
    throw new DriveError("invalid", "A reviewed drop needs a destination and current version");
  const drop = input.drop
    ? await beginDrop(
        d,
        p,
        place,
        input.drop,
        input.replaceFileId ? { id: input.replaceFileId, version: input.baseVersionId! } : undefined,
        "file",
      )
    : undefined;
  const sync =
    input.sync && p.kind === "person"
      ? await beginSync(d, p, input.sync, { ...input, name: name.data, folderId: place.folderId })
      : undefined;
  const product =
    input.product && p.kind === "person"
      ? await beginProduct(d, p, input.product, place, name.data, input.bytes, input.mediaType)
      : undefined;
  const excerpts = input.drop?.sources ? await beginExcerpts(d, p, input.drop.sources) : undefined;
  const resumable =
    !excerpts &&
    !sync &&
    !product &&
    input.mediaType !== "application/x-age" &&
    !!input.resumable &&
    p.kind === "person" &&
    !p.guest &&
    !p.consent &&
    !input.replaceFileId;
  if (input.drop?.tree && (!resumable || !input.startIntent)) throw new DriveError("invalid", "Use a new resumable folder entry");
  let startKey: string | undefined;
  if (input.startIntent !== undefined) {
    if (
      !resumable ||
      p.kind !== "person" ||
      p.guest ||
      typeof input.startIntent !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.startIntent)
    ) {
      throw new DriveError("invalid", "Only a new personal upload can retry its initial request");
    }
    startKey = await sha256Hex(
      canonicalJson(["files.upload.start.v1", p.orgId, p.userId, input.startIntent, ...(input.drop?.tree ? [input.drop.tree] : [])]),
    );
  }
  return openUpload(
    d,
    p.orgId,
    place,
    fileId,
    {
      name: name.data,
      bytes: input.bytes,
      mediaType: input.mediaType,
      replaceFileId: input.replaceFileId,
      baseVersionId: input.baseVersionId,
      ...(checkoutToken ? { checkoutToken } : {}),
      ...(drop ? { dropReview: drop.stamp } : {}),
      ...(input.drop?.tree ? { tree: input.drop } : {}),
      ...(excerpts ? { excerpts } : {}),
      ...(startKey ? { startKey } : {}),
      resumable,
    },
    actorOf(p),
    `${d.publicUrl}/v1/uploads`,
    p.kind === "person" ? p.role : null,
    p.kind === "person" ? p.guest?.invitation : undefined,
    p.kind === "app" ? p.selection?.id : undefined,
    product,
    sync,
  );
}

/** One call for small content (agents' `create_file`, products' attachments): start, one part, complete. */
export async function writeFile(
  d: Drive,
  p: Principal,
  input: { space?: DriveSpace; folderId?: string | null; name: string; bytes: Uint8Array; mediaType?: string; replaceFileId?: string },
): Promise<DriveFile> {
  const t = await startUpload(d, p, {
    ...(input.space ? { space: input.space } : {}),
    folderId: input.folderId ?? null,
    name: input.name,
    bytes: input.bytes.length,
    mediaType: input.mediaType,
    replaceFileId: input.replaceFileId,
  });
  for (let n = 1; n <= t.parts; n++)
    await putPart(d, t.uploadId, t.token, n, input.bytes.subarray((n - 1) * DRIVE_PART_BYTES, n * DRIVE_PART_BYTES));
  return completeUpload(d, t.uploadId, t.token);
}
