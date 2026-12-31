import { DriveError, type Drive } from "../core/context.js";
import type { Principal } from "../core/identity.js";

export function lockConflict(err: unknown): never {
  if (String(err).includes("files_content_locked")) throw new DriveError("conflict", "Unlock the file first");
  throw err;
}

// Fail before reserving storage. The version trigger rechecks at publication,
// which also covers links, long-running transfers and older integrations.
export async function checkContentLock(d: Drive, id: string, p?: Principal, base?: string) {
  const lock = await d.db
    .prepare("SELECT holder,mode,version_id,token FROM files_content_lock WHERE file_id=? AND (expires_at IS NULL OR expires_at>?)")
    .bind(id, d.now())
    .first<{ holder: string; mode: string; version_id: string; token: string }>();
  if (!lock) return;
  if (lock.mode === "checkout" && p?.kind === "person" && !p.guest && p.userId === lock.holder && base === lock.version_id)
    return lock.token;
  throw new DriveError("conflict", "Unlock the file or check in the current revision first");
}
