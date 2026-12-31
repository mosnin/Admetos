import { DriveError, type Drive } from "../core/context.js";
import { invalidParts, multipartGone, storedSize } from "../storage/objects.js";
import { abortClaim } from "./abort.js";
import type { UploadClaim } from "./claims.js";

/** Confirm the exact reserved length at the unique key before scanning
 * or publishing. R2 can commit a multipart upload and lose the response.
 * The multipart handle alone cannot distinguish that from an expired upload.
 * On a transient store failure leave the claim recoverable by maintenance. */
export async function sealBytes(d: Drive, u: UploadClaim, parts: { n: number; etag: string }[]) {
  let uncertain = false;
  if (u.parts > 1 && !u.scan_wait) {
    try {
      await d.blobs.completeMultipart(
        u.object_key,
        u.store_upload_id!,
        parts.map(({ n, etag }) => ({ n, etag })),
      );
    } catch (error) {
      uncertain = !multipartGone(error) && !invalidParts(error);
    }
  }
  let actual: number | null;
  try {
    actual = await storedSize(d.blobs, u.object_key, u.bytes);
  } catch {
    throw new DriveError("unavailable", "Storage could not confirm the upload. Check the transfer again later.");
  }
  if (actual === u.bytes) return;
  if (actual === null && uncertain && u.expires_at > d.now())
    throw new DriveError("unavailable", "Storage is still confirming the upload. Check the transfer again later.");
  await abortClaim(d, u);
  throw new DriveError("unavailable", "The uploaded bytes were incomplete. Upload the file again.");
}
