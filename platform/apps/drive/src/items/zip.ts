import { DRIVE_BULK_MAX_ITEMS, DRIVE_SIGNED_URL_SECONDS, DRIVE_ZIP } from "@admetos/contracts";
import { fileFor, fileRow, folderFor } from "../access/authority.js";
import { enforce, enforceTree, forRecipient, restricted } from "../access/delivery.js";
import { VIEWER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import type { Principal } from "../core/identity.js";
import { iso } from "../core/journal.js";
import type { FileRow } from "../core/rows.js";
import { servable } from "./content.js";
import { treeOf } from "./copy.js";
import { constantTimeEqual, hmacSha256Hex, newId } from "../util.js";
import { zipStream } from "../zip.js";

/** What a folder's zip leaves out is named in a note inside it, so the archive says so itself. */
export const ZIP_NOTE = "Left out.txt";

const ZIP_NOTE_TEXT = "These files were not added because the scan blocked them, has not finished, or they changed:\n";

/** `name`, or `name (2).ext` and on, so no two entries of one folder share a path. */
function uniquePath(taken: Set<string>, dir: string, name: string): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let path = `${dir}${name}`;
  for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${dir}${stem} (${n})${ext}`;
  taken.add(path.toLowerCase());
  return path;
}

export async function archiveTree(d: Drive, p: Principal, id: string, max: number) {
  const { folder } = await folderFor(d, p, id, VIEWER);
  if (folder.org_id !== p.orgId || folder.trashed_at !== null) throw new DriveError("not_found", "Folder unavailable");
  return treeOf(d, folder, max, "A prepared download");
}

/** Unlike a public link, a multi-selection never creates a bearer ticket.
 * Authorize every file before streaming, pin each version, and skip anything
 * that changes or becomes unavailable by the time its turn comes. */
export async function streamSelection(d: Drive, p: Principal, files: string[]): Promise<Response> {
  if (!files.length || files.length > DRIVE_BULK_MAX_ITEMS) throw new DriveError("invalid", "Invalid selection size");
  const ids = [...new Set(files)];
  const taken = new Set([ZIP_NOTE.toLowerCase()]);
  const left: string[] = [];
  const entries: { path: string; open: () => Promise<ReadableStream<Uint8Array> | null> }[] = [];
  const added = new Set<string>();
  let total = 0;
  const include = (id: string) => {
    if (added.has(id)) return false;
    // Every streamed file gets a second, live permissions check. Keep the
    // combined selection bounded, including nested and empty directories.
    if (added.size >= DRIVE_BULK_MAX_ITEMS)
      throw new DriveError("too_large", "Choose up to 100 files and folders including their contents");
    added.add(id);
    return true;
  };
  const addFile = (file: FileRow, dir: string) => {
    if (!include(file.id)) return;
    const path = uniquePath(taken, dir, file.name);
    if (file.scan !== "clean") {
      left.push(path);
      return;
    }
    servable(p, file);
    total += file.bytes;
    if (total > DRIVE_ZIP.maxBytes) throw new DriveError("too_large", "Choose fewer files");
    entries.push({
      path,
      open: async () => {
        try {
          const { file: current } = await fileFor(d, p, file.id, VIEWER);
          await enforce(d, p, file.org_id, file.id, ["download"]);
          if (current.trashed_at !== null || current.version_id !== file.version_id || current.scan !== "clean") return null;
          const v = await d.db
            .prepare("SELECT object_key FROM file_version WHERE id=? AND file_id=? AND scan='clean'")
            .bind(file.version_id, file.id)
            .first<{ object_key: string }>();
          return v ? ((await d.blobs.get(v.object_key))?.body ?? null) : null;
        } catch (err) {
          if (err instanceof DriveError) return null;
          throw err;
        }
      },
    });
  };
  // Prefer the folder path when its file was also selected separately.
  const trees = [];
  for (const id of ids.filter((id) => id.startsWith("fld_"))) {
    const { folder } = await folderFor(d, p, id, VIEWER);
    if (folder.trashed_at !== null) throw new DriveError("not_found", "Folder unavailable");
    trees.push(await treeOf(d, folder, DRIVE_BULK_MAX_ITEMS, "A combined selection"));
  }
  // If both an ancestor and its descendant are selected, visit the ancestor first.
  trees.sort((a, b) => b.folders.length - a.folders.length);
  for (const tree of trees) {
    if (added.has(tree.folders[0]!.row.id)) continue;
    const dirs = new Map<string, string>();
    for (const { row } of tree.folders) {
      if (!include(row.id)) continue;
      const path = uniquePath(taken, dirs.get(row.parent_id ?? "") ?? "", row.name) + "/";
      dirs.set(row.id, path);
      entries.push({ path, open: async () => new Blob([]).stream() });
    }
    for (const f of tree.files) addFile(f, dirs.get(f.folder_id!)!);
  }
  for (const id of ids.filter((id) => !id.startsWith("fld_") && !added.has(id))) {
    const { file } = await fileFor(d, p, id, VIEWER);
    if (file.trashed_at !== null || file.scan !== "clean") throw new DriveError("not_found", "File unavailable");
    addFile(file, "");
  }
  await enforceTree(d, p, p.orgId, [...added], ["download"]);
  entries.push({ path: ZIP_NOTE, open: async () => (left.length ? new Blob([ZIP_NOTE_TEXT, left.join("\n")]).stream() : null) });
  return new Response(
    zipStream(entries, d.now(), (path) => path !== ZIP_NOTE && left.push(path)),
    {
      headers: {
        "cache-control": "private, no-store",
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="Files.zip"',
        "x-content-type-options": "nosniff",
      },
    },
  );
}

/**
 * A URL that downloads a folder, with everything live in it, as one zip, for five minutes (as `signedUrl`).
 * Holds the files `p` may read as they are now, each by its current version; a file the scan blocked or has
 * not cleared is left out and named in a note inside the archive. Bounded by DRIVE_ZIP: past it, refused.
 */
export async function zipUrl(
  d: Drive,
  p: Principal,
  folderId: string,
): Promise<{ url: string; expiresAt: string; files: number; left: number }> {
  const { folder } = await folderFor(d, p, folderId, VIEWER);
  if (folder.trashed_at !== null) throw new DriveError("conflict", "That folder is in the trash");
  if (folder.limited_id) throw new DriveError("forbidden", "Download this folder through Files while signed in");
  const tree = await treeOf(d, folder, DRIVE_ZIP.maxFiles + 1000, "A download");
  await enforceTree(
    d,
    forRecipient(p),
    folder.org_id,
    [...tree.folders.map((f) => f.row.id), ...tree.files.map((f) => f.id)],
    ["download", "external"],
  );
  if (tree.files.length > DRIVE_ZIP.maxFiles) throw new DriveError("too_large", `A download holds at most ${DRIVE_ZIP.maxFiles} files`);
  if (tree.files.reduce((n, f) => n + f.bytes, 0) > DRIVE_ZIP.maxBytes) throw new DriveError("too_large", "A download holds at most 2 GB");
  const dirs = new Map<string, string>([[folder.id, ""]]);
  // The note is named first, so a file of the same name at the top is the one renamed.
  const taken = new Set<string>([ZIP_NOTE.toLowerCase()]);
  for (const { row } of tree.folders.slice(1)) dirs.set(row.id, `${uniquePath(taken, dirs.get(row.parent_id!)!, row.name)}/`);
  const items: { file: string; version: string; path: string; epoch?: string }[] = [];
  const left: string[] = [];
  for (const f of tree.files) {
    const path = uniquePath(taken, dirs.get(f.folder_id!)!, f.name);
    try {
      servable(p, f);
      if (f.scan !== "clean") throw new DriveError("blocked", "pending");
      items.push({ file: f.id, version: f.version_id, path, ...(f.delivery_epoch ? { epoch: f.delivery_epoch } : {}) });
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
      left.push(path);
    }
  }
  const id = newId("zip");
  const exp = Math.floor(d.now() / 1000) + DRIVE_SIGNED_URL_SECONDS;
  await d.db
    .prepare(
      "INSERT INTO zip_ticket (id, org_id, folder_id, name, items, left_out, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, folder.org_id, folder.id, folder.name, JSON.stringify(items), JSON.stringify(left), d.now(), exp * 1000)
    .run();
  const sig = await hmacSha256Hex(d.urlSecret, `zip.${id}.${exp}`);
  return { url: `${d.publicUrl}/z/${id}?exp=${exp}&sig=${sig}`, expiresAt: iso(exp * 1000), files: items.length, left: left.length };
}

/**
 * The zip a `zipUrl` URL names, streamed. Each file is served as its listed version only while that version
 * is still the file's, live and clean, as a signed file URL is; anything else joins the note.
 */
export async function readZip(d: Drive, id: string, exp: number, sig: string): Promise<{ name: string; body: ReadableStream<Uint8Array> }> {
  const want = await hmacSha256Hex(d.urlSecret, `zip.${id}.${exp}`);
  if (!constantTimeEqual(want, sig) || exp * 1000 < d.now()) throw new DriveError("not_found", "This link has expired");
  const t = await d.db.prepare("SELECT * FROM zip_ticket WHERE id = ?").bind(id).first<{ name: string; items: string; left_out: string }>();
  if (!t) throw new DriveError("not_found", "This link has expired");
  const left = JSON.parse(t.left_out) as string[];
  const entries = (JSON.parse(t.items) as { file: string; version: string; path: string; epoch?: string }[]).map((it) => ({
    path: it.path,
    open: async () => {
      const f = await fileRow(d, it.file);
      if (!f || f.trashed_at !== null || f.scan !== "clean" || f.version_id !== it.version || (f.delivery_epoch ?? undefined) !== it.epoch)
        return null;
      if ((await restricted(d, forRecipient(null), f.org_id, [it.file], ["download", "external"])).size) return null;
      const v = await d.db
        .prepare("SELECT object_key, scan FROM file_version WHERE id = ? AND file_id = ?")
        .bind(it.version, it.file)
        .first<{ object_key: string; scan: string }>();
      if (!v || v.scan !== "clean") return null;
      return (await d.blobs.get(v.object_key))?.body ?? null;
    },
  }));
  const note = {
    path: ZIP_NOTE,
    open: async () => (left.length ? new Blob([ZIP_NOTE_TEXT + left.map((l) => `${l}\n`).join("")]).stream() : null),
  };
  return { name: t.name, body: zipStream([...entries, note], d.now(), (path) => path !== ZIP_NOTE && left.push(path)) };
}
