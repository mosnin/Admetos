import { DRIVE_DEFAULT_QUOTA, DRIVE_EDIT_LINK_UPLOADS, DRIVE_FREE_BYTES, DRIVE_MAX_FILE_BYTES } from "@admetos/contracts";
import { DriveError, type Drive } from "../core/context.js";

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Record today's peak as it stands after the statements before it in the same batch. */
export function peakStmt(d: Drive, orgId: string): D1PreparedStatement {
  return d.db
    .prepare(
      "INSERT INTO storage_day (org_id, day, peak_bytes, statement_version) SELECT org_id, ?, used_bytes, 1 FROM org_usage WHERE org_id = ? ON CONFLICT (org_id, day) DO UPDATE SET peak_bytes = max(peak_bytes, excluded.peak_bytes)",
    )
    .bind(utcDay(d.now()), orgId);
}

/** A workspace's usage row, made on first touch: a personal Drive needs no setup. */
export async function ensureOrg(d: Drive, orgId: string, personal: boolean): Promise<void> {
  await d.db
    .prepare("INSERT OR IGNORE INTO org_usage (org_id, personal, quota_bytes) VALUES (?, ?, ?)")
    .bind(orgId, personal ? 1 : 0, personal ? DRIVE_DEFAULT_QUOTA.personal : DRIVE_DEFAULT_QUOTA.team)
    .run();
}

export function budgetError(e: unknown) {
  const message = String(e);
  if (message.includes("team_move_stale")) return new DriveError("conflict", "The library changed. Review the destination again.");
  if (message.includes("files_space_full")) return new DriveError("quota_exceeded", "The destination has reached its storage budget");
  if (message.includes("files_org_full")) return new DriveError("quota_exceeded", "This workspace has reached its storage limit");
  if (message.includes("files_org_closed")) return new DriveError("not_found", "This workspace is being deleted");
  if (message.includes("files_hold_unpaid"))
    return new DriveError("payment_required", "Storage past the free allowance needs a wallet balance");
  if (message.includes("files_request_full")) return new DriveError("quota_exceeded", "This request takes no more files");
  if (message.includes("files_edit_full"))
    return new DriveError("link_exhausted", `This link takes at most ${DRIVE_EDIT_LINK_UPLOADS} uploads`);
  return e;
}

// Avoid even opening a multipart object for an upload known not to fit.
// The authoritative check is atomic with the upload row below.
export async function checkRoom(d: Drive, orgId: string, bytes: number) {
  const u = await d.db
    .prepare("SELECT used_bytes, reserved_bytes, quota_bytes, writes_held, deleting FROM org_usage WHERE org_id = ?")
    .bind(orgId)
    .first<{ used_bytes: number; reserved_bytes: number; quota_bytes: number; writes_held: number; deleting: number }>();
  if (!u || u.deleting) throw new DriveError("not_found", "This workspace is being deleted");
  if (u.used_bytes + u.reserved_bytes + bytes > u.quota_bytes)
    throw new DriveError("quota_exceeded", "This workspace has reached its storage limit");
  if (u.writes_held && u.used_bytes + u.reserved_bytes + bytes > DRIVE_FREE_BYTES)
    throw new DriveError("payment_required", "Storage past the free allowance needs a wallet balance");
}

export function uploadLimit(d: Drive) {
  return Math.min(DRIVE_MAX_FILE_BYTES, d.scanner?.maxFileBytes ?? DRIVE_MAX_FILE_BYTES);
}

export function checkSize(d: Drive, size: number) {
  const max = uploadLimit(d);
  if (size > max)
    throw new DriveError(
      "too_large",
      max === DRIVE_MAX_FILE_BYTES ? "A file may be at most 5 GiB" : "File inspection allows up to " + max / 1024 ** 2 + " MiB per file",
    );
}
