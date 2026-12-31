import type { FileShortcut, FilesCommand } from "@admetos/contracts";
import { currentActor } from "./current.js";
import { shortcutDestination } from "./access/destinations.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";

type Action = Extract<FilesCommand, { op: "shortcuts" | "publishShortcut" | "openShortcut" | "changeShortcut" }>;
type Reference = { id: string; target_id: string; created_by: string; revision: number; label: string | null; shared: number };
const missing = () => new DriveError("not_found", "Shortcut unavailable");
const conflict = () => new DriveError("conflict", "Shortcut changed. Open the folder and review it again.");
const original = (node: Awaited<ReturnType<typeof visibleItem>> | undefined) => {
  const target = node?.folder ?? node?.file;
  return target ? { id: target.id, name: target.name, folder: !!node?.folder } : undefined;
};
const refs = `SELECT id,target_id,user_id created_by,revision,label,created_at,0 shared
 FROM file_reference WHERE org_id=?1 AND user_id=?2 AND location=?3
 UNION ALL
 SELECT id,target_id,created_by,revision,label,created_at,1 FROM files_folder_shortcut
 WHERE org_id=?1 AND location=?3 AND ?4`;

// A folder shortcut is a pointer, outside the folder tree. It is never
// followed while copying, sharing, moving, taking backups or deleting.
// List and open both require current access at each end. An unavailable
// target is only shown as a removable blank to its author or a manager.
export async function handleShortcut(d: Drive, p: Person, a: Action) {
  const person = await currentActor(d, p);
  if (!person || person.kind !== "person" || person.consent || person.guest) throw missing();
  const destination = await shortcutDestination(d, person, a.location);
  const where = [person.orgId, person.userId, a.location, +destination.shared] as const;
  const manages = (r: Reference) => !r.shared || destination.manage || (r.created_by === person.userId && destination.create);
  if (a.op === "shortcuts") {
    const rows = await d.db
      .prepare(`SELECT * FROM (${refs}) ORDER BY shared,created_at DESC,id LIMIT 200`)
      .bind(...where)
      .all<Reference>();
    const current = await visiblePage(
      d,
      person,
      rows.results.map((r) => r.target_id),
    );
    const items: FileShortcut[] = [];
    for (const r of rows.results) {
      const target = original(current.get(r.target_id));
      if (!target && r.shared && r.created_by !== person.userId && !destination.cleanup) continue;
      items.push({
        id: r.id,
        ...(r.shared ? { shared: true as const, manage: manages(r) } : {}),
        ...(r.revision ? { revision: r.revision } : {}),
        ...(target ? { target, ...(r.label ? { label: r.label } : {}) } : {}),
      });
    }
    return items;
  }
  if (a.op === "publishShortcut") {
    if (!destination.create) throw new DriveError("forbidden", "Choose a shared location where you can add items");
    if (a.target === a.location) throw new DriveError("invalid", "Choose another folder");
    if (!(await visibleItem(d, person, a.target))) throw missing();
    const id = "ref_" + crypto.randomUUID().replaceAll("-", "");
    const [saved] = await d.db.batch([
      d.db
        .prepare(
          `INSERT OR IGNORE INTO files_folder_shortcut (id,org_id,location,target_id,created_by,created_at)
       SELECT ?1,?2,?3,?4,?5,?6 WHERE
       (SELECT count(*) FROM files_folder_shortcut WHERE org_id=?2 AND location=?3)<100
       AND (substr(?3,1,4)<>'fld_' OR EXISTS(SELECT 1 FROM folder WHERE id=?3 AND org_id=?2 AND trashed_at IS NULL))
       AND (EXISTS(SELECT 1 FROM file WHERE id=?4 AND org_id=?2 AND scan='clean' AND trashed_at IS NULL)
         OR EXISTS(SELECT 1 FROM folder WHERE id=?4 AND org_id=?2 AND trashed_at IS NULL))`,
        )
        .bind(id, person.orgId, a.location, a.target, person.userId, d.now()),
      auditStmt(d, person.orgId, actorOf(person), "shortcut.added", a.location, { reference: id }, { when: "changes()=1", args: [] }),
    ]);
    if (!saved?.meta.changes) {
      const exists = await d.db
        .prepare("SELECT 1 FROM files_folder_shortcut WHERE org_id=? AND location=? AND target_id=?")
        .bind(person.orgId, a.location, a.target)
        .first();
      if (exists) return { changed: 0 };
      throw new DriveError("conflict", "Check this location and its limit of 100 folder shortcuts.");
    }
    return { changed: 1, id };
  }
  const row = await d.db
    .prepare(`SELECT * FROM (${refs}) WHERE id=?5`)
    .bind(...where, a.id)
    .first<Reference>();
  if (!row) throw missing();
  if (a.op === "openShortcut") {
    const target = original(await visibleItem(d, person, row.target_id));
    if (!target) throw missing();
    return target;
  }
  if (!canWrite(person) || !manages(row)) throw new DriveError("forbidden", "You can't change this shortcut");
  if (row.revision !== a.revision) throw conflict();
  const removing = a.change === "remove";
  if (!removing && !(await visibleItem(d, person, row.target_id))) throw missing();
  // Collections have their own controls. This action accepts only roots
  // and folders and never accepts an arbitrary identifier as the target.
  const table = row.shared ? "files_folder_shortcut" : "file_reference";
  const values = [person.orgId, a.location, row.id, row.revision, ...(row.shared ? [] : [person.userId])];
  const clause = ` WHERE org_id=?1 AND location=?2 AND id=?3 AND revision=?4${row.shared ? "" : " AND user_id=?5"}`;
  const edit = removing
    ? d.db.prepare(`DELETE FROM ${table}${clause}`).bind(...values)
    : d.db.prepare(`UPDATE ${table} SET label=?${values.length + 1},revision=revision+1 ${clause}`).bind(...values, a.label);
  const [done] = await d.db.batch([
    edit,
    ...(row.shared
      ? [
          auditStmt(
            d,
            person.orgId,
            actorOf(person),
            removing ? "shortcut.removed" : "shortcut.renamed",
            a.location,
            { reference: row.id },
            { when: "changes()=1", args: [] },
          ),
        ]
      : []),
  ]);
  if (!done?.meta.changes) throw conflict();
  return null;
}
