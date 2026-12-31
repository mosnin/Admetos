import type { DriveGrantee } from "@admetos/contracts";
import { EDITOR, LIBRARIAN, MANAGER } from "./roles.js";
import { DriveError, type Drive } from "../core/context.js";
import type { Principal } from "../core/identity.js";
import type { FileRow, SpaceKind } from "../core/rows.js";

export async function isLimited(d: Drive, id: string) {
  return !!(await d.db.prepare("SELECT 1 FROM files_limited WHERE id=?").bind(id).first());
}

export async function sameBoundary(d: Drive, a: string | null, b: string | null) {
  if (a === b) return true;
  return !!(await d.db
    .prepare("SELECT 1 WHERE (SELECT limited_id FROM folder WHERE id=?) IS (SELECT limited_id FROM folder WHERE id=?)")
    .bind(a, b)
    .first());
}

export async function shareState(d: Drive, id: string) {
  const row = await d.db
    .prepare(
      `WITH RECURSIVE path(id) AS (
   SELECT ?1 UNION SELECT folder_id FROM file WHERE id=?1 AND folder_id IS NOT NULL
   UNION SELECT f.parent_id FROM folder f JOIN path x ON f.id=x.id WHERE f.parent_id IS NOT NULL
  ) SELECT EXISTS(SELECT 1 FROM files_limited WHERE id=?1) limited,
    EXISTS(SELECT 1 FROM files_share_lock WHERE target_id=?1) direct,
    EXISTS(SELECT 1 FROM files_share_lock WHERE target_id<>?1 AND target_id IN (SELECT id FROM path)) inherited`,
    )
    .bind(id)
    .first<{ limited: number; direct: number; inherited: number }>();
  if (!row) throw new DriveError("unavailable", "Sharing settings unavailable");
  return { limited: !!row.limited, locked: !!(row.limited || row.direct || row.inherited), inherited: !!row.inherited };
}

export async function requireShare(d: Drive, p: Principal, id: string, level: number, audience?: DriveGrantee["kind"]) {
  const rule = await shareState(d, id);
  if (rule.locked && (p.kind !== "person" || level < LIBRARIAN)) throw new DriveError("forbidden", "Only managers can change sharing here");
  if (rule.limited && audience && audience !== "team" && audience !== "person")
    throw new DriveError("forbidden", "Choose a workspace member or team for this limited folder");
}

/**
 * Who may put a link on a node: an editor in the workspace's space, the manager of any other space (a team's
 * included, so a team's members share inside the workspace and its owners and admins outside it). One rule
 * for view links and file requests, asked again of a request's maker on every call it answers.
 */
export function mayLink(kind: Principal["kind"], level: number, space: FileRow["space_kind"]): boolean {
  return level >= EDITOR && (kind !== "person" || level >= MANAGER || space === "workspace");
}

/** The source of a copy: one `p` reads, live, clean, and in `p`'s own workspace, since a copy shares its bytes. */
export function copyable(p: Principal, f: { org_id: string; trashed_at: number | null }, scan?: FileRow["scan"]): void {
  if (f.org_id !== p.orgId) throw new DriveError("invalid", "Copies stay in their workspace");
  if (f.trashed_at !== null) throw new DriveError("conflict", "That is in the trash");
  if (scan !== undefined && scan !== "clean")
    throw new DriveError("blocked", scan === "blocked" ? "This file was blocked by the scan" : "This file is still being scanned");
}

/**
 * Where a copy may land (decision 20, as amended). A person may copy anything they can read to anywhere they may
 * add to: putting what they can read where others can read it is theirs to choose, as it is when they download
 * and upload it. An agent or an app copies only within the space the source is in, so a machine never shows
 * anyone something its source's space did not already show them. Checked when a copy is made, planned and applied.
 */
export function copyStays(p: Principal, from: { space_kind: SpaceKind; space_ref: string }, to: { kind: SpaceKind; ref: string }): void {
  if (p.kind !== "person" && (from.space_kind !== to.kind || from.space_ref !== to.ref))
    throw new DriveError("copy_widens", "An agent or app copies only within the space it copies from");
}
