import { FilesSettings, type FilesCommand, type FilesLabel, type FilesProfile, type FilesReply } from "@admetos/contracts";
import { DriveError, actorOf, auditStmt, canRead, placeFor, visibleItem, visiblePage, type Principal, type Drive } from "./drive.js";

type Person = Extract<Principal, { kind: "person" }>;
type Organize = Extract<
  FilesCommand,
  { op: "profile" | "dismiss" | "collection" | "bookmark" | "shortcuts" | "unlink" | "metadata" | "defineLabel" | "deleteLabel" | "label" }
>;
const unavailable = () => new DriveError("not_found", "Item unavailable");
const id = (prefix: string) => prefix + "_" + crypto.randomUUID().replaceAll("-", "");
const defaults: FilesSettings = { start: "overview", density: "comfortable", rail: true, suggestions: true };
function parseLabel(row: { id: string; name: string; choices: string }): FilesLabel {
  return { ...row, choices: JSON.parse(row.choices) as string[] };
}
export async function checkCollection(d: Drive, p: Person, where: string) {
  if (
    !/^col_[a-zA-Z0-9]{16,40}$/.test(where) ||
    !(await d.db.prepare("SELECT 1 FROM file_collection WHERE org_id=? AND user_id=? AND id=?").bind(p.orgId, p.userId, where).first())
  )
    throw unavailable();
}
export async function checkLocation(d: Drive, p: Person, where: string) {
  if (where.startsWith("col_")) return checkCollection(d, p, where);
  if (where.startsWith("fld_")) {
    if (!(await visibleItem(d, p, where))?.folder) throw unavailable();
    return;
  }
  if (p.personal && where !== "workspace") throw unavailable();
  if (where.startsWith("team:")) await placeFor(d, p, { kind: "team", teamId: where.slice(5) }, null);
}
async function profile(d: Drive, p: Person, value?: FilesSettings): Promise<FilesProfile> {
  const own = [p.orgId, p.userId];
  if (value) {
    if (p.personal && value.start === "private") throw new DriveError("invalid", "Personal files already belong to you");
    await d.db
      .prepare(
        "INSERT INTO files_personal(org_id,user_id,settings) VALUES(?,?,?) ON CONFLICT(org_id,user_id) DO UPDATE SET settings=excluded.settings",
      )
      .bind(...own, JSON.stringify(value))
      .run();
  }
  const [row, groups, options] = await Promise.all([
    d.db
      .prepare("SELECT settings FROM files_personal WHERE org_id=? AND user_id=?")
      .bind(...own)
      .first<{ settings: string }>(),
    d.db
      .prepare(
        `SELECT c.id,c.name,count(r.id) AS count FROM file_collection c LEFT JOIN file_reference r ON r.org_id=c.org_id AND r.user_id=c.user_id AND r.location=c.id
       WHERE c.org_id=? AND c.user_id=? GROUP BY c.id ORDER BY c.name`,
      )
      .bind(...own)
      .all<FilesProfile["collections"][number]>(),
    d.db
      .prepare("SELECT id,name,choices FROM files_label WHERE org_id=? ORDER BY name")
      .bind(p.orgId)
      .all<{ id: string; name: string; choices: string }>(),
  ]);
  const settings = row ? (FilesSettings.safeParse({ ...defaults, ...JSON.parse(row.settings) }).data ?? defaults) : defaults;
  return { settings, collections: groups.results, labels: options.results.map(parseLabel) };
}

export async function organize(d: Drive, p: Person, a: Organize): Promise<FilesReply> {
  if (!canRead(p)) throw unavailable();
  const own = [p.orgId, p.userId];
  const statement = (sql: string) => d.db.prepare(sql);
  const now = d.now();
  const managed = () => {
    if (p.role === "member") throw new DriveError("forbidden", "Only workspace managers can define labels");
  };
  switch (a.op) {
    case "profile":
      return profile(d, p, a.settings);
    case "dismiss": {
      if (a.id === null) {
        await statement("UPDATE file_preference SET dismissed_at=NULL WHERE org_id=? AND user_id=?")
          .bind(...own)
          .run();
      } else {
        if (!(await visibleItem(d, p, a.id))) throw unavailable();
        await statement(`INSERT INTO file_preference(org_id,user_id,target_id,dismissed_at) VALUES(?,?,?,?)
           ON CONFLICT(org_id,user_id,target_id) DO UPDATE SET dismissed_at=excluded.dismissed_at`)
          .bind(...own, a.id, now)
          .run();
      }
      return null;
    }
    case "collection": {
      const cid = a.id ?? id("col");
      if (a.id) await checkCollection(d, p, cid);
      if (!a.name) {
        if (!a.id) throw unavailable();
        await statement("DELETE FROM file_collection WHERE org_id=? AND user_id=? AND id=?")
          .bind(...own, cid)
          .run();
      } else {
        const result = a.id
          ? await statement("UPDATE OR IGNORE file_collection SET name=? WHERE org_id=? AND user_id=? AND id=?")
              .bind(a.name, ...own, cid)
              .run()
          : await statement(`INSERT OR IGNORE INTO file_collection(id,org_id,user_id,name,created_at) SELECT ?,?,?,?,?
             WHERE (SELECT count(*) FROM file_collection WHERE org_id=? AND user_id=?)<100`)
              .bind(cid, ...own, a.name, now, ...own)
              .run();
        if (!result.meta.changes) throw new DriveError("conflict", "Choose a unique name and keep up to 100 collections");
      }
      return { id: cid };
    }
    case "bookmark": {
      const location = a.location;
      await checkLocation(d, p, location);
      const ids = [...new Set(a.ids)];
      if (a.remove) {
        const result = await statement(
          `DELETE FROM file_reference WHERE org_id=? AND user_id=? AND location=? AND target_id IN (SELECT value FROM json_each(?))`,
        )
          .bind(...own, location, JSON.stringify(ids))
          .run();
        return { changed: result.meta.changes };
      }
      if (ids.includes(location)) throw new DriveError("invalid", "A folder cannot link to itself");
      const items = await visiblePage(d, p, ids);
      if (items.size !== ids.length) throw unavailable();
      const rows = ids.map((target) => [id("ref"), target]);
      // Limit each directory to 100 shortcuts. Collections paginate with the library.
      const limit = location.startsWith("col_") ? 10000 : 100;
      const result = await statement(`INSERT OR IGNORE INTO file_reference(id,org_id,user_id,location,target_id,created_at)
        SELECT json_extract(value,'$[0]'),?1,?2,?3,json_extract(value,'$[1]'),?4 FROM json_each(?5)
        WHERE (SELECT count(*) FROM file_reference WHERE org_id=?1 AND user_id=?2 AND location=?3)
           + (SELECT count(*) FROM json_each(?5) WHERE json_extract(value,'$[1]') NOT IN
              (SELECT target_id FROM file_reference WHERE org_id=?1 AND user_id=?2 AND location=?3))<=?6
        AND (substr(?3,1,4)<>'col_' OR EXISTS(SELECT 1 FROM file_collection WHERE id=?3 AND org_id=?1 AND user_id=?2))`)
        .bind(...own, location, now, JSON.stringify(rows), limit)
        .run();
      if (!result.meta.changes) {
        const existing = await statement(
          "SELECT count(*) AS n FROM file_reference WHERE org_id=? AND user_id=? AND location=? AND target_id IN (SELECT value FROM json_each(?))",
        )
          .bind(...own, location, JSON.stringify(ids))
          .first<{ n: number }>();
        if (existing?.n !== ids.length) throw new DriveError("too_large", "This location has reached its reference limit");
      }
      return { changed: result.meta.changes };
    }
    case "shortcuts": {
      await checkLocation(d, p, a.location);
      const rows = await statement(
        "SELECT id,target_id FROM file_reference WHERE org_id=? AND user_id=? AND location=? ORDER BY created_at DESC,id LIMIT 100",
      )
        .bind(...own, a.location)
        .all<{ id: string; target_id: string }>();
      const items = await visiblePage(
        d,
        p,
        rows.results.map((r) => r.target_id),
      );
      return rows.results.map((r) => {
        const node = items.get(r.target_id),
          original = node?.file ?? node?.folder;
        return { id: r.id, ...(original ? { target: { id: original.id, name: original.name, folder: !!node?.folder } } : {}) };
      });
    }
    case "unlink": {
      await statement("DELETE FROM file_reference WHERE org_id=? AND user_id=? AND id=?")
        .bind(...own, a.id)
        .run();
      return null;
    }
    case "metadata": {
      const item = await visibleItem(d, p, a.id);
      if (!item) throw unavailable();
      if (a.description !== undefined) {
        if (!item.writable) throw new DriveError("forbidden", "Only editors can change this description");
        await d.db.batch([
          statement(`INSERT INTO file_details(org_id,target_id,description,updated_by,updated_at) VALUES(?,?,?,?,?)
             ON CONFLICT(org_id,target_id) DO UPDATE SET description=excluded.description,updated_by=excluded.updated_by,updated_at=excluded.updated_at`).bind(
            p.orgId,
            a.id,
            a.description,
            p.userId,
            now,
          ),
          auditStmt(d, p.orgId, actorOf(p), "file.described", a.id),
        ]);
      }
      const [details, labels, cols] = await Promise.all([
        statement("SELECT description FROM file_details WHERE org_id=? AND target_id=?").bind(p.orgId, a.id).first<{ description: string }>(),
        statement("SELECT label_id,value FROM file_assignment WHERE org_id=? AND target_id=?")
          .bind(p.orgId, a.id)
          .all<{ label_id: string; value: string }>(),
        statement("SELECT location FROM file_reference WHERE org_id=? AND user_id=? AND target_id=? AND location GLOB 'col_*'")
          .bind(...own, a.id)
          .all<{ location: string }>(),
      ]);
      return {
        writable: item.writable,
        description: details?.description ?? "",
        labels: Object.fromEntries(labels.results.map((r) => [r.label_id, r.value])),
        collections: cols.results.map((r) => r.location),
      };
    }
    case "defineLabel": {
      managed();
      const label = { id: id("lbl"), name: a.name, choices: [...new Set(a.choices)] };
      const result = await statement(
        "INSERT OR IGNORE INTO files_label(id,org_id,name,choices) SELECT ?,?,?,? WHERE (SELECT count(*) FROM files_label WHERE org_id=?)<50",
      )
        .bind(label.id, p.orgId, label.name, JSON.stringify(label.choices), p.orgId)
        .run();
      if (!result.meta.changes) throw new DriveError("conflict", "Choose a unique name and keep up to 50 labels");
      await auditStmt(d, p.orgId, actorOf(p), "label.defined", label.id).run();
      return label;
    }
    case "deleteLabel": {
      managed();
      if(await statement("SELECT 1 FROM files_data_rule WHERE org_id=? AND label=?").bind(p.orgId,a.id).first())throw new DriveError("conflict","Remove this label’s data rules first");
      await d.db.batch([
        statement("DELETE FROM files_label WHERE org_id=? AND id=?").bind(p.orgId, a.id),
        auditStmt(d, p.orgId, actorOf(p), "label.removed", a.id, {}, { when: "changes()=1", args: [] }),
      ]);
      return null;
    }
    case "label": {
      if(p.role==="member" && await statement("SELECT 1 FROM files_data_rule WHERE org_id=? AND label=? AND mode='block'").bind(p.orgId,a.id).first())
       throw new DriveError("forbidden","Ask a manager to change a protected label");
      const label = await statement("SELECT choices FROM files_label WHERE org_id=? AND id=?").bind(p.orgId, a.id).first<{ choices: string }>();
      if (!label) throw unavailable();
      if (a.value !== null && !(JSON.parse(label.choices) as string[]).includes(a.value))
        throw new DriveError("invalid", "Choose an allowed value");
      const ids = [...new Set(a.ids)];
      const items = await visiblePage(d, p, ids);
      const selected = ids.filter((i) => items.get(i)?.writable),
        skipped = ids.filter((i) => !items.get(i)?.writable);
      if (!selected.length) return { changed: 0, skipped };
      const values = JSON.stringify(selected);
      const stmt =
        a.value === null
          ? statement("DELETE FROM file_assignment WHERE org_id=? AND label_id=? AND target_id IN (SELECT value FROM json_each(?))").bind(
              p.orgId,
              a.id,
              values,
            )
          : statement(`INSERT INTO file_assignment(org_id,target_id,label_id,value,updated_by,updated_at) SELECT ?,value,?,?,?,? FROM json_each(?) WHERE true
          ON CONFLICT(org_id,target_id,label_id) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at`).bind(
              p.orgId,
              a.id,
              a.value,
              p.userId,
              now,
              values,
            );
      const [result] = await d.db.batch([stmt, ...selected.map((i) => auditStmt(d, p.orgId, actorOf(p), "file.labeled", i, { label: a.id }))]);
      return { changed: result!.meta.changes, skipped };
    }
  }
}
