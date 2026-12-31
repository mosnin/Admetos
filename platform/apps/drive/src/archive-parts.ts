import { ArchivePart, type ArchivePlan, type ArchiveRecord } from "@admetos/contracts";
import { enforceTree } from "./access/authority.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { readContent } from "./items/content.js";
import { archiveTree } from "./items/zip.js";
import { zipStream, type ZipEntry } from "./zip.js";

const limit = 4000;
const maxEntries = 80; // Each streamed object goes through fresh authorization.
const maxParts = 150;
const maxPath = 3072;
const encode = new TextEncoder();
const tooLarge = () => new DriveError("too_large", "Select fewer files or use larger ZIP parts");
const gone = () => new DriveError("not_found", "Download expired or unavailable");
type Stored = { id: string; path: string; parent: string | null; name: string; root?: string; version?: string; number?: number; bytes: number };
const pack = (e: Stored): ArchiveRecord => ({ path: e.path, folder: !e.version, bytes: e.bytes, ...(e.number ? { version: e.number } : {}) });
const manifest = (part: number) => "Files manifest " + part + ".json";

function safeName(input: string) {
  const raw =
    input
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, "_")
      .replace(/[ .]+$/, "") || "_";
  const safe = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(raw) ? "_" + raw : raw;
  if (encode.encode(safe).length <= 225) return safe;
  const dot = safe.lastIndexOf(".");
  const ext = dot > 0 && safe.length - dot < 18 ? safe.slice(dot) : "";
  let bytes = encode.encode(ext).length,
    head = "";
  for (const c of safe) {
    bytes += encode.encode(c).length;
    if (bytes > 222) break;
    head += c;
  }
  return head + "…" + ext;
}
function unique(taken: Set<string>, directory: string, name: string) {
  const base = safeName(name);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base,
    ext = dot > 0 ? base.slice(dot) : "";
  let path = directory + base;
  for (let i = 2; taken.has(path.toLowerCase()); i++) path = directory + stem + " (" + i + ")" + ext;
  if (encode.encode(path).length > maxPath) throw tooLarge();
  taken.add(path.toLowerCase());
  return path;
}
export async function planArchive(d: Drive, p: Person, selection: string[], mib: number): Promise<ArchivePlan> {
  if (p.guest) throw gone();
  const ids = [...new Set(selection)];
  if (!ids.length || ids.length > 250 || ![128, 512, 1024, 2048].includes(mib)) throw new DriveError("invalid", "Invalid archive");
  const taken = new Set(Array.from({ length: maxParts }, (_, i) => manifest(i + 1).toLowerCase()));
  const seen = new Set<string>();
  const pending: Stored[] = [];
  let skipped = 0,
    cost = 0;
  const add = (entry: Stored) => {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    cost += encode.encode(JSON.stringify(entry)).length;
    if (cost > 5 * 1024 ** 2 || seen.size > limit) throw tooLarge();
    pending.push(entry);
  };
  // Do not duplicate a nested selection. A limited folder is physically
  // separate and is never traversed by selecting its visible parent.
  const trees = [];
  let work = 0;
  for (const id of ids.filter((i) => i.startsWith("fld_"))) {
    const tree = await archiveTree(d, p, id, limit);
    work += tree.folders.length + tree.files.length;
    if (work > limit * 2) throw tooLarge();
    trees.push(tree);
  }
  trees.sort((a, b) => b.folders.length - a.folders.length);
  for (const tree of trees) {
    const root = tree.folders[0]!.row.id;
    if (seen.has(root)) continue;
    const dirs = new Map<string, string>();
    for (const { row } of tree.folders) {
      const path = unique(taken, dirs.get(row.parent_id ?? "") ?? "", row.name) + "/";
      dirs.set(row.id, path);
      add({ id: row.id, parent: row.parent_id, name: row.name, bytes: 0, path, root });
    }
    for (const row of tree.files) {
      if (row.scan !== "clean") {
        skipped++;
        continue;
      }
      const path = unique(taken, dirs.get(row.folder_id!)!, row.name);
      add({ id: row.id, parent: row.folder_id, name: row.name, path, root, bytes: row.bytes, number: row.version, version: row.version_id });
    }
  }
  const direct = ids.filter((id) => id.startsWith("fil_") && !seen.has(id));
  const allowed = await visiblePage(d, p, direct);
  for (const id of direct) {
    const file = allowed.get(id)?.file;
    if (!file) {
      skipped++;
      continue;
    }
    add({
      id,
      parent: file.folderId,
      name: file.name,
      bytes: file.bytes,
      number: file.version,
      version: file.versionId,
      path: unique(taken, "", file.name),
    });
  }
  await enforceTree(d,p,p.orgId,[...seen],["download"]);
  const id = "zip_" + crypto.randomUUID().replaceAll("-", "");
  const expires = d.now() + 60 * 60 * 1000;
  const plan: ArchivePlan = { id, expires: new Date(expires).toISOString(), bytes: 0, files: 0, folders: 0, skipped, parts: [], entries: [] };
  const chunks: Stored[][] = [];
  const size = mib * 1024 ** 2;
  for (const entry of pending) {
    if (entry.version) plan.files++;
    else plan.folders++;
    plan.bytes += entry.bytes;
    if (entry.version && entry.bytes > size) {
      plan.entries.push({ ...pack(entry), individual: { id: entry.id, version: entry.version } });
      continue;
    }
    let part = plan.parts.at(-1);
    if (!part || part.bytes + entry.bytes > size || part.files + part.folders >= maxEntries) {
      if (chunks.length >= maxParts) throw tooLarge();
      part = { number: chunks.length + 1, files: 0, folders: 0, bytes: 0 };
      chunks.push([]);
      plan.parts.push(part);
    }
    if (entry.version) part.files++;
    else part.folders++;
    part.bytes += entry.bytes;
    chunks.at(-1)!.push(entry);
    plan.entries.push({ ...pack(entry), part: part.number });
  }
  const writes = chunks.map((entries, i) =>
    d.db
      .prepare(
        `INSERT INTO files_archive_part(id,part,org_id,actor,entries,expires_at)
    VALUES(?,?,?,?,?,?)`,
      )
      .bind(id, i + 1, p.orgId, p.userId, JSON.stringify(entries), expires),
  );
  // A bounded per-person queue. Expire abandoned plans even when no one
  // returns to this screen. Cap planned entries per user by part count.
  if (writes.length)
    await d.db.batch([
      d.db
        .prepare(
          `DELETE FROM files_archive_part WHERE rowid IN (
    SELECT rowid FROM files_archive_part WHERE org_id=? AND actor=? ORDER BY expires_at DESC,rowid DESC LIMIT -1 OFFSET 200)`,
        )
        .bind(p.orgId, p.userId),
      ...writes,
      auditStmt(d, p.orgId, actorOf(p), "archive.planned", id, { files: plan.files, parts: plan.parts.length, bytes: plan.bytes }),
    ]);
  return plan;
}

export async function readPart(d: Drive, p: Person, input: ArchivePart): Promise<Response> {
  const parsed = ArchivePart.safeParse(input);
  if (!parsed.success || p.guest) throw gone();
  const { plan, part } = parsed.data;
  const row = await d.db
    .prepare(
      "SELECT entries,(SELECT COUNT(*) FROM files_archive_part b WHERE b.id=a.id) AS total FROM files_archive_part a WHERE id=? AND part=? AND org_id=? AND actor=? AND expires_at>?",
    )
    .bind(plan, part, p.orgId, p.userId, d.now())
    .first<{ entries: string; total: number }>();
  if (!row) throw gone();
  const files = JSON.parse(row.entries) as Stored[];
  const roots = await visiblePage(d, p, [...new Set(files.flatMap((e) => (e.root ? [e.root] : [])))]);
  const added: ArchiveRecord[] = [];
  const entries: ZipEntry[] = files.map((e) => ({
    path: e.path,
    open: async () => {
      try {
        if (e.root && !roots.has(e.root)) return null;
        if (!e.version) {
          const current = (await visibleItem(d, p, e.id))?.folder;
          if (!current || current.name !== e.name || current.parentId !== e.parent) return null;
          added.push(pack(e));
          return new Blob([]).stream();
        }
        const result = await readContent(d, p, e.id, { versionId: e.version });
        if (
          result.file.version_id !== e.version ||
          result.file.trashed_at !== null ||
          result.file.name !== e.name ||
          result.file.folder_id !== e.parent
        ) {
          await result.object.body.cancel();
          return null;
        }
        added.push(pack(e));
        return result.object.body;
      } catch (error) {
        if (error instanceof DriveError) return null;
        throw error;
      }
    },
  }));
  // Names of unavailable entries are intentionally absent, even when a file
  // was accessible to this person at the time the plan was prepared.
  entries.push({
    path: manifest(part),
    open: async () =>
      new Blob([
        JSON.stringify(
          {
            part,
            entries: added,
            omitted: files.length - added.length,
            ...(added.length === files.length ? {} : { notice: "Some items changed or were unavailable when this download started." }),
          },
          null,
          2,
        ),
      ]).stream(),
  });
  return new Response(zipStream(entries, d.now()), {
    headers: {
      "cache-control": "private, no-store",
      "content-type": "application/zip",
      "content-disposition":
        row.total === 1 ? 'attachment; filename="Files.zip"' : 'attachment; filename="Files-' + String(part).padStart(3, "0") + '.zip"',
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
