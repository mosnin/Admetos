import {
  DRIVE_PART_BYTES,
  HeldArchive,
  type HeldVersion,
  type HoldCommand,
  type HoldEvents,
  type HoldExport,
  type HoldResults,
} from "@admetos/contracts";
import { enforceTree, restricted } from "./access/authority.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { SEARCH_TEXT_BYTES, textOf } from "./storage/text.js";
import { day, denied, enabled, iso, lookup, missing } from "./preservation-access.js";
import { newId } from "./util.js";
import { zipStream, type ZipEntry } from "./zip.js";
type Input<T> = Extract<HoldCommand, { op: T }>;
const zipLimit = 2 * 1024 ** 3;
type Row = {
  id: string;
  file_id: string;
  version: number;
  object_key: string;
  media_type: string;
  created_by: string;
  created_by_type: string;
  created_at: number;
  name: string;
  initial_name: string;
  version_id: string;
  bytes: number;
  sha256: string;
  trashed_at: number | null;
};
type Ticket = {
  id: string;
  org_id: string;
  user_id: string;
  hold_id: string;
  session_key: string;
  versions: string;
  created: number;
  expires: number;
};
const base = `SELECT v.id,v.file_id,v.version,v.object_key,v.media_type,v.created_by,v.created_by_type,v.created_at,
 f.name,i.name initial_name,f.version_id,v.bytes,v.sha256,f.trashed_at
 FROM files_hold_item i JOIN file f ON i.file_id=f.id AND f.org_id=i.org_id
 JOIN file_version v ON f.id=v.file_id AND f.org_id=v.org_id
 WHERE i.hold_id=?1 AND i.org_id=?2 AND v.scan='clean' AND f.scan='clean' AND f.space_kind IN ('workspace','team')
 AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)
 AND NOT EXISTS(SELECT 1 FROM files_limited WHERE id=f.id)`;
function version(r: Row): HeldVersion {
  return {
    id: r.id,
    file: r.file_id,
    name: r.name,
    initialName: r.initial_name,
    version: r.version,
    bytes: r.bytes,
    mediaType: r.media_type,
    sha256: r.sha256,
    created: iso(r.created_at),
    source: r.created_by_type,
    author: r.created_by,
    trashed: r.trashed_at !== null,
    current: r.id === r.version_id,
  };
}
const event = (d: Drive, p: Person, id: string, action: string, detail: Record<string, string | number>) =>
  auditStmt(d, p.orgId, actorOf(p), "preservation." + action, id, detail);

// Return plain excerpts only after the per-case grant and delivery rules.
// The archive has no search surface. Searches never write terms to audit.
export async function findVersions(d: Drive, p: Person, a: Input<"caseFind">): Promise<HoldResults> {
  await lookup(d, p, a.hold, "review");
  const from = a.from ? Date.parse(a.from) : 0,
    until = a.through ? Date.parse(a.through) + day : 8640000000000000;
  if (from >= until) throw new DriveError("invalid", "Check the date range");
  const q = a.query.toLowerCase(),
    content = !!(a.body && q),
    limit = content ? 12 : 30;
  const data = await d.db
    .prepare(
      base +
        ` AND v.created_at>=?3 AND v.created_at<?4
 AND (?5 IS NULL OR v.created_by=?5) AND (?6 OR ?7='' OR instr(lower(f.name),?7) OR instr(lower(i.name),?7)
 OR instr(lower(v.media_type),?7) OR lower(v.id)=?7 OR lower(v.file_id)=?7 OR lower(v.sha256)=?7)
 ORDER BY v.created_at DESC,v.version DESC,v.id LIMIT ?8 OFFSET ?9`,
    )
    .bind(a.hold, p.orgId, from, until, a.by ?? null, +content, q, limit + 1, a.skip)
    .all<Row>();
  const batch = data.results.slice(0, limit);
  const locked = content ? await restricted(d, p, p.orgId, [...new Set(batch.map((r) => r.file_id))], ["download"]) : new Set<string>();
  const rows: HeldVersion[] = [];
  let unsearched = 0;
  for (const r of batch) {
    const row = version(r);
    if (content) {
      const result = locked.has(r.file_id) ? null : await textOf(d, r.object_key, r.media_type, r.bytes, SEARCH_TEXT_BYTES);
      if (!result || result.truncated) unsearched++;
      const i = result?.text.toLowerCase().indexOf(q) ?? -1;
      if (i >= 0 && result) row.snippet = result.text.slice(Math.max(0, i - 60), i + q.length + 80).replace(/\s+/g, " ");
      else if (![row.name, row.initialName, row.mediaType, row.id, row.file, row.sha256].some((v) => v.toLowerCase().includes(q))) continue;
    }
    rows.push(row);
  }
  await lookup(d, p, a.hold, "review");
  if (rows.some((r) => r.snippet))
    await enforceTree(d, p, p.orgId, [...new Set(rows.filter((r) => r.snippet).map((r) => r.file))], ["download"]);
  await event(d, p, a.hold, "searched", { returned: rows.length, scanned: batch.length, text: +content, unsearched }).run();
  return { rows, scanned: batch.length, unsearched, ...(data.results.length > limit ? { next: a.skip + limit } : {}) };
}
export async function caseHistory(d: Drive, p: Person, a: Input<"caseAudit">): Promise<HoldEvents> {
  await lookup(d, p, a.hold, "audit");
  const records = await d.db
    .prepare(
      `SELECT id,actor_id,action,at,detail FROM audit_log
  WHERE org_id=? AND target=? AND action LIKE 'preservation.%' ORDER BY at DESC,rowid DESC LIMIT 51 OFFSET ?`,
    )
    .bind(p.orgId, a.hold, a.skip ? a.skip + 1 : 0)
    .all<{ id: string; actor_id: string; action: string; at: number; detail: string }>();
  // A first-page audit visit adds a row after the current snapshot.
  if (a.skip === 0) {
    await event(d, p, a.hold, "audited", { rows: Math.min(50, records.results.length) }).run();
  }
  return {
    rows: records.results
      .slice(0, 50)
      .map((r) => ({
        id: r.id,
        at: iso(r.at),
        actor: r.actor_id,
        action: r.action.slice("preservation.".length),
        facts: JSON.parse(r.detail) as Record<string, string | number | null>,
      })),
    more: records.results.length > 50,
  };
}
async function selected(d: Drive, p: Person, hold: string, ids: string[]) {
  if (!ids.length || ids.length > 20 || new Set(ids).size !== ids.length) throw missing();
  const records = await d.db
    .prepare(base + ` AND v.id IN (SELECT value FROM json_each(?3)) ORDER BY v.id`)
    .bind(hold, p.orgId, JSON.stringify(ids))
    .all<Row>();
  if (records.results.length !== ids.length) throw missing();
  await enforceTree(d, p, p.orgId, [...new Set(records.results.map((v) => v.file_id))], ["download", "copy"]);
  return records.results;
}
export async function prepareEvidence(d: Drive, p: Person, a: Input<"caseExport">): Promise<HoldExport> {
  const h = await lookup(d, p, a.hold, "download");
  const rows = await selected(d, p, a.hold, a.versions);
  const bytes = rows.reduce((s, r) => s + r.bytes, 0),
    single = bytes > zipLimit;
  if (single && rows.length !== 1) throw new DriveError("too_large", "Use smaller groups or export one large original");
  const id = newId("xpt"),
    now = d.now(),
    expires = Math.min(now + 5 * 60000, h.until_ts);
  const [t] = await d.db.batch<{expires:number}>([
    d.db
      .prepare(
        `INSERT INTO files_hold_export(id,hold_id,org_id,user_id,session_key,versions,created,expires)
   SELECT ?1,?2,?3,?4,?5,?6,?7,min(?8,until_ts) FROM files_hold_grant g WHERE hold_id=?2 AND org_id=?3 AND user_id=?4
   AND can_export=1 AND until_ts>?7 AND (SELECT count(*) FROM files_hold_export WHERE hold_id=?2 AND user_id=?4 AND expires>?7)<25
   RETURNING expires`,
      )
      .bind(id, a.hold, p.orgId, p.userId, p.filesSession!, JSON.stringify(a.versions), now, expires),
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      "preservation.prepared",
      a.hold,
      { request: id, count: rows.length, bytes },
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (!t?.results[0]) throw denied();
  return { id, bytes, count: rows.length, single, expires: iso(Number(t.results[0].expires)) };
}
const headers = (filename: string, type: string) => ({
  "Content-Type": type,
  "Content-Disposition": 'attachment; filename="' + filename + '"',
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "sandbox; default-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
});
async function ticket(d: Drive, p: Person, id: string) {
  const t = await d.db
    .prepare(`SELECT * FROM files_hold_export WHERE id=? AND org_id=? AND user_id=? AND session_key=? AND expires>?`)
    .bind(id, p.orgId, p.userId, p.filesSession!, d.now())
    .first<Ticket>();
  if (!t) throw missing();
  const h = await lookup(d, p, t.hold_id, "download");
  return { t, h };
}
export async function readHeldArchive(d: Drive, p: Person, request: HeldArchive): Promise<Response> {
  if (!HeldArchive.safeParse(request).success || !(await enabled(d, p))) throw missing();
  const { t, h } = await ticket(d, p, request.ticket);
  const ids = JSON.parse(t.versions) as string[];
  const records = await selected(d, p, h.id, ids),
    bytes = records.reduce((s, v) => s + v.bytes, 0);
  if ((request.format === "item" && records.length !== 1) || (request.format === "zip" && bytes > zipLimit)) throw missing();
  const entries = records.map((r) => ({
    ...version(r),
    filename: r.id + ".bin",
    digest: r.bytes > DRIVE_PART_BYTES ? "SHA-256 of concatenated binary part digests" : "SHA-256",
  }));
  const manifest = JSON.stringify(
    {
      schema: "admetos.files.preservation.v1",
      hold: h.id,
      reference: h.reference,
      workspace: p.orgId,
      request: t.id,
      reviewer: p.userId,
      prepared: iso(t.created),
      partBytes: DRIVE_PART_BYTES,
      versions: entries,
    },
    null,
    2,
  );
  await event(d, p, h.id, "exported", {
    request: t.id,
    format: request.format,
    count: records.length,
    bytes: request.format === "manifest" ? 0 : bytes,
  }).run();
  if (request.format === "manifest") return new Response(manifest, { headers: headers(t.id + ".json", "application/json") });
  async function stream(r: Row) {
    await ticket(d, p, t.id);
    const [v] = await selected(d, p, h.id, [r.id]);
    if (!v || v.sha256 !== r.sha256 || v.bytes !== r.bytes) throw missing();
    const object = await d.blobs.get(v.object_key);
    if (!object || object.size !== r.bytes) throw missing();
    await event(d, p, h.id, "read", { request: t.id, file: v.file_id, version: v.id, bytes: v.bytes }).run();
    return object.body;
  }
  if (request.format === "item") {
    const r = records[0]!;
    return new Response(await stream(r), { headers: headers(r.id + ".bin", "application/octet-stream") });
  }
  const files: ZipEntry[] = [
    { path: "manifest.json", open: async () => new Response(manifest).body! },
    ...records.map((r) => ({ path: r.id + ".bin", open: () => stream(r) })),
  ];
  return new Response(zipStream(files, d.now()), { headers: headers(t.id + ".zip", "application/zip") });
}
