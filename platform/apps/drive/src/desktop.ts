import type { DesktopRequest } from "@admetos/contracts";
import { privateDeviceName, portableDeviceName, launcherName } from "@admetos/sdk/files";
import { activeDesktop, checkRoot, missing, noteDesktop, type Mount } from "./desktop-store.js";
import { contentType, desktopProperties, desktopTag, modified, type DesktopEntry } from "./desktop-properties.js";
import { enforce, restricted } from "./access/authority.js";
import { DriveError, type Drive } from "./core/context.js";
import type { Person } from "./core/identity.js";
import { streamContent } from "./items/content.js";
import { parseRange } from "./content.js";

const actions = ["offline", "copy", "download", "external"] as const;
const canonical = (s: string) => s.normalize("NFC").toLowerCase();
const ignored = (s: string) => !portableDeviceName(s) || privateDeviceName(s) || launcherName(s);
const capacity = 1000;
const unavailable = () => new DriveError("too_large", "Choose a smaller subfolder.");

/** Preserve normal names. Give each ambiguous item a deterministic alias,
 * including collisions a case-insensitive client would otherwise hide. */
export function desktopNames(entries: DesktopEntry[]) {
  const counts = new Map<string, number>();
  for (const { name } of entries) counts.set(canonical(name), (counts.get(canonical(name)) ?? 0) + 1);
  return entries.map((entry) => {
    const name = entry.name.normalize("NFC");
    if (counts.get(canonical(name)) === 1) return { ...entry, name };
    const dot = entry.bytes !== null ? name.lastIndexOf(".") : -1;
    const ext = dot >= 0 && name.length - dot <= 15 ? name.slice(dot) : "";
    let stem = ext ? name.slice(0, dot) : name;
    let n = 0;
    for (;;) {
      const suffix = " (" + entry.id.slice(-8) + (n ? "-" + n : "") + ")" + ext;
      while (stem && new TextEncoder().encode(stem + suffix).length > 255) stem = [...stem].slice(0, -1).join("");
      const alias = stem + suffix;
      if (!counts.has(canonical(alias))) {
        counts.set(canonical(alias), 1);
        return { ...entry, name: alias };
      }
      n++;
    }
  });
}

async function children(d: Drive, m: Mount, parent: string) {
  const eligible = `org_id=?1 AND space_kind=?3 AND space_ref=?4 AND trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM file_deletion WHERE target_id=`;
  const { results } = await d.db
    .prepare(
      `SELECT id,name,NULL AS version,NULL AS bytes,NULL AS type,created_at AS created,coalesce(updated_at,created_at) AS modified
   FROM folder WHERE parent_id=?2 AND limited_id IS NULL AND ${eligible}folder.id)
   UNION ALL
   SELECT id,name,version_id,bytes,media_type,created_at,updated_at FROM file
   WHERE folder_id=?2 AND scan='clean' AND ${eligible}file.id)
   ORDER BY id LIMIT ?5`,
    )
    .bind(m.org_id, parent, m.space_kind, m.space_ref, capacity + 1)
    .all<DesktopEntry>();
  if (results.length > capacity) throw unavailable();
  return desktopNames(results.filter((row) => !ignored(row.name)));
}

async function permitted(d: Drive, p: Person, rows: DesktopEntry[]) {
  const visible: DesktopEntry[] = [];
  for (let start = 0; start < rows.length; start += 100) {
    const page = rows.slice(start, start + 100);
    const denied = await restricted(
      d,
      p,
      p.orgId,
      page.map((r) => r.id),
      [...actions],
    );
    for (const child of page) if (!denied.has(child.id)) visible.push(child);
  }
  return visible;
}
async function locate(d: Drive, p: Person, m: Mount, input: DesktopRequest) {
  const root = await checkRoot(d, p, m.root);
  let current: DesktopEntry = {
    id: m.root,
    name: root.name,
    bytes: null,
    version: null,
    type: null,
    created: Date.parse(root.createdAt),
    modified: Date.parse(root.updatedAt ?? root.createdAt),
  };
  const folders = [m.root],
    path: string[] = [];
  if (input.segments.length > 24 || input.segments.join("/").length > 1500) throw unavailable();
  for (const part of input.segments) {
    if (current.bytes !== null || ignored(part)) throw missing();
    const name = canonical(part);
    const item = (await children(d, m, current.id)).find((entry) => canonical(entry.name) === name);
    if (!item) throw missing();
    await enforce(d, p, p.orgId, item.id, [...actions]);
    path.push(item.name);
    current = item;
    if (item.bytes === null) folders.push(item.id);
  }
  return { current, folders, path };
}

async function recheck(d: Drive, p: Person, input: DesktopRequest, chain: Awaited<ReturnType<typeof locate>>) {
  const m = await activeDesktop(d, p, input);
  const { current, folders } = chain;
  // The item or an ancestor may have moved while an R2 read was starting.
  // Bind each path step to its observed parent and the file to its revision.
  const ok = await d.db
    .prepare(
      `SELECT 1 WHERE ?1=json_extract(?2,'$[0]') AND
   (SELECT count(*) FROM json_each(?2) n CROSS JOIN folder f WHERE f.id=n.value
      AND (n.key=0 OR f.parent_id=json_extract(?2,'$['||(n.key-1)||']'))
      AND f.org_id=?3 AND f.space_kind=?4 AND f.space_ref=?5 AND f.trashed_at IS NULL AND f.limited_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id))=json_array_length(?2)
    AND (?6 IS NULL OR EXISTS(SELECT 1 FROM file f WHERE f.org_id=?3 AND f.id=?7 AND f.version_id=?6
      AND f.folder_id=?8 AND f.space_kind=?4 AND f.space_ref=?5 AND scan='clean' AND f.trashed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)))`,
    )
    .bind(m.root, JSON.stringify(folders), p.orgId, m.space_kind, m.space_ref, current.version, current.id, folders.at(-1))
    .first();
  if (!ok) throw missing();
  await checkRoot(d, p, m.root);
  await enforce(d, p, p.orgId, current.id, [...actions]);
}

async function read(d: Drive, p: Person, m: Mount, request: DesktopRequest) {
  const chain = await locate(d, p, m, request);
  const { current, path } = chain;
  if (request.method === "PROPFIND") {
    const rows = request.depth === 1 && current.bytes === null ? await permitted(d, p, await children(d, m, current.id)) : [];
    await recheck(d, p, request, chain);
    return desktopProperties(m.id, path, current, rows, request.body ?? "");
  }
  if (request.method !== "GET" && request.method !== "HEAD") throw missing();
  if (current.bytes === null) {
    if (request.method === "GET") return new Response(null, { status: 405 });
    await recheck(d, p, request, chain);
    return new Response(null, { headers: { "content-type": "httpd/unix-directory", "last-modified": modified(current) } });
  }
  const tag = desktopTag(current);
  const matches = (s: string, weak = false) =>
    s.trim() === "*" || s.split(",").some((value) => (weak ? value.trim().replace(/^W\//, "") : value.trim()) === tag);
  const recent = (s: string) => Date.parse(s) >= Date.parse(modified(current));
  const headers = new Headers({ etag: tag, "accept-ranges": "bytes", "last-modified": modified(current) });
  if (request.match && !matches(request.match)) {
    await recheck(d, p, request, chain);
    return new Response(null, { status: 412, headers });
  }
  if (request.noneMatch ? matches(request.noneMatch, true) : request.modifiedSince && recent(request.modifiedSince)) {
    await recheck(d, p, request, chain);
    return new Response(null, { status: 304, headers });
  }
  const range = request.ifRange && request.ifRange !== tag && !recent(request.ifRange) ? undefined : request.range;
  if (request.method === "HEAD") {
    await recheck(d, p, request, chain);
    const span = parseRange(range, current.bytes);
    if (range && !span) {
      headers.set("content-range", "bytes */" + current.bytes);
      return new Response(null, { status: 416, headers });
    }
    headers.set("content-type", contentType(current));
    headers.set("content-length", String(span?.length ?? current.bytes));
    if (span) headers.set("content-range", `bytes ${span.offset}-${span.offset + span.length - 1}/${current.bytes}`);
    return new Response(null, { status: span ? 206 : 200, headers });
  }
  const data = await streamContent(d, p, current.id, {
    versionId: current.version!,
    download: true,
    offline: true,
    ...(range ? { range } : {}),
  });
  try {
    await recheck(d, p, request, chain);
    headers.forEach((value, name) => data.headers.set(name, value));
    return data;
  } catch (error) {
    await data.body?.cancel().catch(() => undefined);
    throw error;
  }
}

export async function readDesktop(d: Drive, p: Person, request: DesktopRequest) {
  const m = await activeDesktop(d, p, request);
  try {
    const response = await read(d, p, m, request);
    await noteDesktop(d, m, "active").catch(() => undefined);
    return response;
  } catch (error) {
    const code = error instanceof DriveError ? error.code : "unavailable";
    // Native file browsers routinely probe for hidden system files. Ignore
    // those misses so they do not overwrite useful connection health.
    if (code !== "not_found" || request.segments.length === 0)
      await noteDesktop(
        d,
        m,
        code === "forbidden" ? "denied" : code === "too_large" ? "large" : code === "not_found" ? "missing" : "unavailable",
      ).catch(() => undefined);
    if (code === "forbidden" && request.segments.length) throw missing();
    throw error;
  }
}
