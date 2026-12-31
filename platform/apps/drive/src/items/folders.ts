import { DRIVE_EVENT_TYPES, DRIVE_MAX_DEPTH, DriveName, driveUrn, type DriveFolder, type DriveSpace } from "@admetos/contracts";
import { ancestors, folderFor, folderRow } from "../access/authority.js";
import { placeFor } from "../access/destinations.js";
import { CONTRIBUTE } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Principal } from "../core/identity.js";
import { auditStmt, evActor, eventStmt } from "../core/journal.js";
import { folderView } from "../core/rows.js";
import { beginDrop } from "../drop.js";
import { ensureOrg } from "../storage/capacity.js";
import { existingTreeFolder, isTreeConflict, treeSlotWrites } from "../uploads/tree-slots.js";
import { newId } from "../util.js";

export async function limitedFolder(d: Drive, p: Principal, location: string, name: string) {
  if (p.kind !== "person" || p.personal || p.guest) throw new DriveError("forbidden", "Limited folders are for team workspaces");
  const parent = location.startsWith("fld_") ? location : null;
  const space: DriveSpace = location.startsWith("team:") ? { kind: "team", teamId: location.slice(5) } : { kind: "workspace" };
  const place = await placeFor(d, p, space, parent);
  if (location === "private" || !["workspace", "team"].includes(place.kind))
    throw new DriveError("invalid", "Choose a workspace or team location");
  const result = await buildFolder(d, p, { space: { kind: "private", userId: p.userId }, parentId: null, name }, location);
  return { id: result.id };
}

export async function createFolder(
  d: Drive,
  p: Principal,
  input: { drop?: import("@admetos/contracts").DropApproval; space?: DriveSpace; parentId: string | null; name: string },
): Promise<DriveFolder> {
  return buildFolder(d, p, input);
}

async function buildFolder(
  d: Drive,
  p: Principal,
  input: { drop?: import("@admetos/contracts").DropApproval; space?: DriveSpace; parentId: string | null; name: string },
  anchor?: string,
): Promise<DriveFolder> {
  const name = DriveName.safeParse(input.name);
  if (!name.success) throw new DriveError("invalid", "A folder needs a name without slashes");
  await ensureOrg(d, p.orgId, p.kind !== "agent" && p.personal);
  const place = await placeFor(d, p, input.space, input.parentId);
  const drop = input.drop ? await beginDrop(d, p, place, input.drop, undefined, "folder") : undefined;
  if (input.drop?.tree) {
    const previous = await existingTreeFolder(d, input.drop, p.orgId, place.folderId, name.data);
    if (previous) {
      const found = await folderFor(d, p, previous, CONTRIBUTE);
      if (
        found.folder.trashed_at !== null ||
        found.folder.parent_id !== place.folderId ||
        found.folder.name !== name.data ||
        found.folder.space_kind !== place.kind ||
        found.folder.space_ref !== place.ref
      )
        throw new DriveError("conflict", "Check the original upload folder");
      return folderView(found.folder);
    }
  }
  if (place.folderId && (await ancestors(d, place.folderId)).length >= DRIVE_MAX_DEPTH - 1)
    throw new DriveError("invalid", "Folders nest at most 32 deep");
  const id = newId("fld");
  const actor = actorOf(p);
  await d.db
    .batch([
      ...(drop?.guards ?? []),
      ...treeSlotWrites(d, input.drop, "folder", id, name.data),
      d.db
        .prepare(
          "INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at,drop_batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,?)",
        )
        .bind(id, p.orgId, place.kind, place.ref, place.folderId, name.data, actor.type, actor.id, d.now(), drop?.batch ?? null),
      ...(anchor
        ? [
            d.db.prepare("UPDATE folder SET limited_id=id WHERE id=?").bind(id),
            d.db
              .prepare("INSERT INTO files_anchor(root,org_id,location,created_by,created_at) VALUES (?,?,?,?,?)")
              .bind(id, p.orgId, anchor, actor.id, d.now()),
            auditStmt(d, p.orgId, actor, "folder.limited", id),
          ]
        : []),
      eventStmt(d, p.orgId, DRIVE_EVENT_TYPES.folderCreated, driveUrn("folder", id), {
        org: p.orgId,
        folderId: id,
        space: place.kind,
        by: evActor(actor),
      }),
      auditStmt(d, p.orgId, actor, "folder.created", id),
    ])
    .catch((err) => {
      if (isTreeConflict(err)) throw new DriveError("conflict", "Review the current upload destination and sharing again");
      throw err;
    });
  return folderView((await folderRow(d, id))!);
}
