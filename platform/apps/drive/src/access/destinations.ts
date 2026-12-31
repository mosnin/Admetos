import type { DriveSpace } from "@admetos/contracts";
import { folderFor, levelOn } from "./authority.js";
import { CONTRIBUTE, LIBRARIAN, REMOVE, VIEWER } from "./roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { canRead, canWrite, type Principal } from "../core/identity.js";
import { spaceKey, type FileRow } from "../core/rows.js";

/** Read a directory's own role without reading its children or assuming
 * that a reader can add items to a team root. */
export async function shortcutDestination(d: Drive, p: Extract<Principal, { kind: "person" }>, location: string) {
  const missing = () => new DriveError("not_found", "Location unavailable");
  if (!canRead(p) || p.guest || p.consent) throw missing();
  let level: number;
  if (location.startsWith("fld_")) {
    const found = await folderFor(d, p, location, VIEWER);
    if (found.folder.org_id !== p.orgId || found.folder.trashed_at !== null || found.folder.space_kind === "app") throw missing();
    level = found.level;
  } else {
    if (p.personal && location !== "workspace") throw missing();
    const space: DriveSpace =
      location === "workspace"
        ? { kind: "workspace" }
        : location === "private"
          ? { kind: "private", userId: p.userId }
          : { kind: "team", teamId: location.slice(5) };
    const key = spaceKey(space);
    level = await levelOn(d, p, {
      kind: "folder",
      id: "root:" + key.kind + ":" + key.ref,
      org_id: p.orgId,
      space_kind: key.kind,
      space_ref: key.ref,
      parent: null,
    });
    if (level < VIEWER) throw missing();
  }
  const shared = !p.personal && location !== "private";
  const write = canWrite(p) && shared;
  return { shared, create: write && level >= CONTRIBUTE, manage: write && level >= REMOVE, cleanup: write && level >= LIBRARIAN };
}

/** The space `p` writes into when it names `space` and `folderId`, checked. An app always writes into its own. */
export async function placeFor(
  d: Drive,
  p: Principal,
  space: DriveSpace | undefined,
  folderId: string | null,
): Promise<{ kind: FileRow["space_kind"]; ref: string; folderId: string | null }> {
  if (!canWrite(p)) throw new DriveError("forbidden", "This token cannot write to Files");
  if (folderId) {
    const { folder } = await folderFor(d, p, folderId, CONTRIBUTE);
    if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
    return { kind: folder.space_kind, ref: folder.space_ref, folderId };
  }
  const s = p.kind === "app" ? ({ kind: "app", appId: p.appId } as const) : (space ?? ({ kind: "workspace" } as const));
  const key = spaceKey(s);
  const level = await levelOn(d, p, {
    kind: "folder",
    id: `root:${key.kind}:${key.ref}`,
    org_id: p.orgId,
    space_kind: key.kind,
    space_ref: key.ref,
    parent: null,
  });
  // A team's space is as hidden as anything else out of reach: one answer whether or not the team exists.
  if (key.kind === "team" && level < VIEWER) throw new DriveError("not_found", "No such space");
  if (level < CONTRIBUTE) throw new DriveError("forbidden", "You may not add files there");
  return { kind: key.kind, ref: key.ref, folderId: null };
}
