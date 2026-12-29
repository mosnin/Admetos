import { ClientError, type AdmetosClient } from "../../client/port";
import type { DriveItem } from "../../client/types";

export function archiveLost(error: unknown) {
  return error instanceof ClientError && ["forbidden", "not_found", "unauthenticated", "blocked"].includes(error.code);
}
export const lostArchive = "Access to this ZIP has changed. Check your permissions and reopen the file.";

/** Bytes in a browser, including previously extracted inner archives, are
 * not a new authorization to download, preview or save a separate copy. */
export async function checkArchive(
  client: Pick<AdmetosClient, "driveFile" | "driveRead">,
  item: DriveItem,
  copy: boolean,
  folderToken?: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const version = item.versionId;
  if (!version) throw new ClientError("not_found");
  if (folderToken) {
    if (copy || !item.sizeBytes) throw new ClientError("forbidden");
    // Anonymous folder links have no signed-in details endpoint. Use the
    // public grant with the exact version without downloading another ZIP.
    await client.driveRead(item.id, { version, folderToken, range: { offset: 0, length: 1, total: item.sizeBytes }, limit: 1, signal });
    return;
  }
  const detail = await client.driveFile(item.id);
  signal?.throwIfAborted();
  if (
    detail.item.id !== item.id ||
    detail.item.trashedAt ||
    (detail.item.versionId !== version && !detail.versions.some((row) => row.id === version))
  )
    throw new ClientError("not_found");
  const denied = detail.delivery?.denied;
  if (denied?.includes("download") || (copy && denied?.includes("copy"))) throw new ClientError("forbidden");
}
