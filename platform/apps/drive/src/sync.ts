import type { FolderSyncCommand, FolderSyncReplies, FolderPair, FolderIncident, SyncFile } from "@admetos/contracts";
import { enforce, restricted } from "./access/authority.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { spaceKey } from "./core/rows.js";
import { newId, sha256Hex } from "./util.js";
import { reviewMove, reviewedWhen } from "./move-review.js";
import { deviceAccess } from "./devices.js";
import { DRIVE_WRITE_SCOPE, SyncUpload } from "@admetos/contracts";

type Pair = {
  id: string;
  state: FolderPair["state"];
  reason: FolderIncident | null;
  label: string;
  revision: number;
  updated: number;
  last_run: number | null;
};
const iso = (n: number) => new Date(n).toISOString();
const pair = (v: Pair): FolderPair => ({
  id: v.id,
  label: v.label,
  state: v.state,
  revision: v.revision,
  updated: iso(v.updated),
  ...(v.last_run !== null ? { lastRun: iso(v.last_run) } : {}),
  ...(v.reason ? { reason: v.reason } : {}),
});
const changed = () => new DriveError("conflict", "Refresh folder sync and compare files again");
const unavailable = () => new DriveError("not_found", "Folder sync unavailable");
const allowed = "org_id=?1 AND user_id=?2 AND root_id=?3 AND id=?4 AND revision=?5";
const pathSql = `WITH RECURSIVE wanted(id,version,path_key) AS (
 SELECT json_extract(value,'$.id'),json_extract(value,'$.version'),json_extract(value,'$.path') FROM json_each(?1)
), paths(id,parent,path_key,name,depth) AS (
 SELECT f.id,f.folder_id,w.path_key,f.name,1 FROM wanted w CROSS JOIN file f
 WHERE f.id=w.id AND f.version_id=w.version AND f.org_id=?2 AND f.trashed_at IS NULL AND f.scan='clean'
 UNION ALL SELECT p.id,h.parent_id,p.path_key,h.name||'/'||p.name,p.depth+1 FROM paths p
 JOIN folder h ON h.id=p.parent WHERE p.parent<>?3 AND h.org_id=?2 AND h.trashed_at IS NULL AND h.limited_id IS NULL AND p.depth<24
)
SELECT p.id,p.name,p.path_key,b.version,b.digest,EXISTS(SELECT 1 FROM files_content_lock WHERE file_id=p.id AND (expires_at IS NULL OR expires_at>?5)) locked
FROM paths p LEFT JOIN files_sync_point b ON b.pair=?4 AND b.path_key=p.path_key AND b.file_id=p.id
WHERE p.parent=?3`;

async function compare(d: Drive, p: Person, a: Extract<FolderSyncCommand, { op: "syncFiles" }>): Promise<Record<string, SyncFile>> {
  const ids = a.files.map((f) => f.id);
  if (new Set(ids).size !== ids.length || new Set(a.files.map((v) => v.path)).size !== ids.length) throw changed();
  const visible = await visiblePage(d, p, ids);
  const denied = await restricted(d, p, p.orgId, [...visible.keys()], ["offline", "download", "copy"]);
  const { results } = await d.db
    .prepare(pathSql)
    .bind(JSON.stringify(a.files), p.orgId, a.root, a.pair, d.now())
    .all<{ id: string; name: string; path_key: string; version: string | null; digest: string | null; locked: number }>();
  const out: Record<string, SyncFile> = {};
  const updates: { id: string; path: string; version: string; digest: string }[] = [];
  for (const r of results) {
    const file = visible.get(r.id)?.file;
    if (!file || denied.has(r.id) || a.files.find((i) => i.id === r.id)?.version !== file.versionId) continue;
    const key = await sha256Hex(r.name.normalize("NFC").toLowerCase());
    if (key !== r.path_key) continue;
    out[r.id] = { hash: file.sha256, locked: !!r.locked, ...(r.version && r.digest ? { base: { version: r.version, hash: r.digest } } : {}) };
    if (a.record) updates.push({ id: r.id, path: key, version: file.versionId, digest: file.sha256 });
  }
  if (a.record) {
    if (updates.length !== ids.length) throw changed();
    // The client supplies no checksum, filename or relative path to store.
    // Re-read the current version and pair generation at the write boundary.
    const q = await d.db
      .prepare(
        `INSERT INTO files_sync_point(pair,path_key,file_id,version,digest,updated)
     SELECT ?4,json_extract(j.value,'$.path'),f.id,f.version_id,f.sha256,?7 FROM json_each(?6) j CROSS JOIN file f
     WHERE f.id=json_extract(j.value,'$.id') AND f.org_id=?1 AND f.trashed_at IS NULL AND f.scan='clean'
     AND f.version_id=json_extract(j.value,'$.version') AND f.sha256=json_extract(j.value,'$.digest')
     AND EXISTS(SELECT 1 FROM files_sync_pair WHERE ${allowed} AND state='active')
     AND ((SELECT count(*) FROM files_sync_point WHERE pair=?4)+
        (SELECT count(*) FROM json_each(?6) WHERE json_extract(value,'$.path') NOT IN (SELECT path_key FROM files_sync_point WHERE pair=?4)))<=4000
     ON CONFLICT(pair,path_key) DO UPDATE SET file_id=excluded.file_id,version=excluded.version,digest=excluded.digest,updated=excluded.updated`,
      )
      .bind(p.orgId, p.userId, a.root, a.pair, a.revision, JSON.stringify(updates), d.now())
      .run();
    if (q.meta.changes !== updates.length) throw changed();
  }
  return out;
}

export async function handleSync(d: Drive, p: Person, a: FolderSyncCommand): Promise<FolderSyncReplies[keyof FolderSyncReplies]> {
  if (p.guest || !p.filesSession || !canRead(p) || !canWrite(p) || p.userId !== a.actor.person || p.orgId !== a.actor.workspace)
    throw unavailable();
  const base = [p.orgId, p.userId, a.root] as const;
  const now = d.now(),
    guard = "pair" in a ? [...base, a.pair, a.revision] : [];
  const audit = (action: string, detail: Record<string, string | number> = {}) =>
    auditStmt(d, p.orgId, actorOf(p), "sync." + action, a.root, detail, { when: "changes()=1", args: [] });
  async function write(statement: D1PreparedStatement, event: D1PreparedStatement) {
    const [r] = await d.db.batch([statement, event]);
    if (!r?.meta.changes) throw changed();
  }
  if (a.op === "syncState" && a.change === "forget") {
    await write(d.db.prepare("DELETE FROM files_sync_pair WHERE " + allowed).bind(...guard), audit("forget"));
    return {};
  }
  const me = await visibleItem(d, p, a.root),
    root = me?.folder;
  if (!root || root.limited || root.space.kind === "app" || (root.space.kind === "private" && root.space.userId !== p.userId))
    throw unavailable();
  await enforce(d, p, p.orgId, a.root, ["offline", "download", "copy"]);
  const fetchPair = async (id: string) => {
    const item = await d.db
      .prepare("SELECT * FROM files_sync_pair WHERE org_id=? AND user_id=? AND root_id=? AND id=?")
      .bind(...base, id)
      .first<Pair>();
    if (!item) throw unavailable();
    return pair(item);
  };
  if (a.op === "syncPairs") {
    const rows = await d.db
      .prepare("SELECT * FROM files_sync_pair WHERE org_id=? AND user_id=? AND root_id=? ORDER BY updated DESC,id")
      .bind(...base)
      .all<Pair>();
    return { name: root.name, writable: me.writable, pairs: rows.results.map(pair) };
  }
  if (a.op === "pairFolder") {
    const id = newId("syn");
    await write(
      d.db
        .prepare(
          `INSERT OR IGNORE INTO files_sync_pair(org_id,user_id,root_id,id,label,created,updated)
    SELECT ?1,?2,?3,?4,?5,?6,?6 WHERE (SELECT count(*) FROM files_sync_pair WHERE org_id=?1 AND user_id=?2 AND root_id=?3)<10
    AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)
    AND (SELECT count(*) FROM files_sync_pair WHERE org_id=?1 AND user_id=?2)<50
    AND EXISTS(SELECT 1 FROM folder WHERE org_id=?1 AND id=?3 AND space_kind=?7 AND space_ref=?8 AND trashed_at IS NULL AND limited_id IS NULL)`,
        )
        .bind(...base, id, a.label, now, root.space.kind, spaceKey(root.space).ref),
      audit("pair"),
    );
    return fetchPair(id);
  }
  const current = await fetchPair(a.pair);
  if (current.revision !== a.revision) throw changed();
  if (a.op === "syncState") {
    const state = a.change === "alert" ? "alert" : a.change === "resume" ? "active" : "paused";
    if ((state === "alert" && !a.reason) || (current.state === "alert" && state === "paused")) throw changed();
    await write(
      d.db
        .prepare("UPDATE files_sync_pair SET state=?6,reason=?7,revision=revision+1,updated=?8 WHERE " + allowed)
        .bind(...guard, state, state === "alert" ? a.reason! : null, now),
      audit(a.change, state === "alert" ? { reason: a.reason! } : {}),
    );
    return { current: await fetchPair(a.pair) };
  }
  if (current.state !== "active") throw changed();
  if (a.op === "syncFiles") return compare(d, p, a);
  if (a.op === "syncCheck") {
    const rows = a.brief
      ? []
      : (await d.db.prepare("SELECT path_key FROM files_sync_point WHERE pair=?").bind(a.pair).all<{ path_key: string }>()).results;
    return { name: root.name, writable: me.writable, scope: await scopeTag(d, a.root), paths: rows.map((r) => r.path_key) };
  }
  await write(
    d.db
      .prepare("UPDATE files_sync_pair SET updated=?6,last_run=?6,revision=revision+1 WHERE " + allowed + " AND state='active'")
      .bind(...guard, now),
    audit("complete", { uploads: a.up, downloads: a.down }),
  );
  return fetchPair(a.pair);
}

async function scopeTag(d: Drive, root: string) {
  const facts = await reviewMove(d, null, root, d.now());
  if (!facts) throw changed();
  return sha256Hex(facts.seal.value);
}
type Target = { folderId: string | null; name: string; replaceFileId?: string | undefined; baseVersionId?: string | undefined };
async function validateTransfer(d: Drive, p: Person, s: SyncUpload, t: Target) {
  if (
    !p.filesSession ||
    p.guest ||
    !t.folderId ||
    s.actor.person !== p.userId ||
    s.actor.workspace !== p.orgId ||
    !!t.replaceFileId !== !!t.baseVersionId
  )
    throw changed();
  const pair = await d.db
    .prepare("SELECT 1 FROM files_sync_pair WHERE " + allowed + " AND state='active'")
    .bind(p.orgId, p.userId, s.root, s.pair, s.revision)
    .first();
  if (!pair || (await scopeTag(d, s.root)) !== s.scope) throw changed();
  const access = await deviceAccess(d, p);
  if (!access.offline) throw changed();
  const parent = await visibleItem(d, p, t.folderId);
  const entry = parent?.folder;
  if (
    !entry ||
    !parent.writable ||
    entry.limited ||
    entry.space.kind === "app" ||
    (entry.space.kind === "private" && entry.space.userId !== p.userId)
  )
    throw changed();
  await enforce(d, p, p.orgId, t.folderId, ["offline", "download", "copy"]);
  const relative = await d.db
    .prepare(
      `WITH RECURSIVE path(id,part,depth) AS (
 SELECT ?1,?2,1 UNION ALL SELECT f.parent_id,f.name||'/'||path.part,path.depth+1 FROM path JOIN folder f
 ON f.id=path.id WHERE f.org_id=?3 AND f.trashed_at IS NULL AND f.limited_id IS NULL AND path.depth<24 AND path.id<>?4
 ) SELECT part FROM path WHERE id=?4`,
    )
    .bind(t.folderId, t.name, p.orgId, s.root)
    .first<{ part: string }>();
  if (!relative || (await sha256Hex(relative.part.normalize("NFC").toLowerCase())) !== s.path) throw changed();
  if (t.replaceFileId) {
    const prior = await visibleItem(d, p, t.replaceFileId);
    if (
      !prior?.writable ||
      !prior.file ||
      prior.file.folderId !== t.folderId ||
      prior.file.versionId !== t.baseVersionId ||
      prior.file.name !== t.name
    )
      throw changed();
    await enforce(d, p, p.orgId, t.replaceFileId, ["download", "copy", "offline"]);
  }
  const move = await reviewMove(d, null, t.folderId, d.now());
  if (!move) throw changed();
  return {
    move: move.seal,
    tag: await sha256Hex(move.seal.value),
    revision: access.policy.revision,
    session: access.policy.exports === "approved" || access.policy.offline === "approved",
  };
}
export async function beginSync(d: Drive, p: Person, request: SyncUpload, t: Target) {
  const s = SyncUpload.parse(request);
  const result = await validateTransfer(d, p, s, t);
  return JSON.stringify({ s, tag: result.tag, policy: result.revision, session: p.filesSession, personal: p.personal });
}
type Ticket = {
  sync_review: string | null;
  org_id: string;
  by_id: string;
  by_role: Person["role"] | null;
  name: string;
  folder_id: string | null;
  replace_file_id: string | null;
  base_version_id: string | null;
};
export async function publishSync(d: Drive, u: Ticket, digest: string) {
  const record = JSON.parse(u.sync_review!) as { s: SyncUpload; policy: number; tag: string; session: string; personal: boolean };
  const s = SyncUpload.parse(record.s);
  if (s.hash !== digest) throw changed();
  const p: Person = {
    kind: "person",
    orgId: u.org_id,
    userId: u.by_id,
    personal: record.personal,
    role: u.by_role ?? "member",
    scopes: [DRIVE_WRITE_SCOPE],
    filesSession: record.session,
  };
  const current = await validateTransfer(d, p, s, {
    folderId: u.folder_id,
    name: u.name,
    replaceFileId: u.replace_file_id ?? undefined,
    baseVersionId: u.base_version_id ?? undefined,
  });
  if (current.tag !== record.tag || current.revision !== record.policy) throw changed();
  const move = reviewedWhen(current.move, d.now());
  // Guard the final write alongside the byte meter, even if a different tab
  // paused the pair, replaced the item or changed the destination mid-upload.
  return [
    d.db.prepare(`INSERT INTO files_product_guard(valid) SELECT (${move.when})`).bind(...move.args),
    d.db
      .prepare(
        `INSERT INTO files_product_guard(valid) SELECT
    EXISTS(SELECT 1 FROM files_sync_pair WHERE ${allowed} AND state='active')
    AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)
    AND coalesce((SELECT revision FROM files_device_policy WHERE org_id=?1),0)=?6
    AND (?7=0 OR EXISTS(SELECT 1 FROM files_session_grant WHERE org_id=?1 AND user_id=?2 AND session_key=?8 AND granted=1 AND expires>?9))
    AND (
     (?10 IS NULL AND NOT EXISTS(SELECT 1 FROM file WHERE folder_id=?11 AND name=?12 COLLATE NOCASE AND trashed_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM folder WHERE parent_id=?11 AND name=?12 COLLATE NOCASE AND trashed_at IS NULL))
     OR (?10 IS NOT NULL AND EXISTS(SELECT 1 FROM file WHERE id=?10 AND folder_id=?11 AND name=?12 AND version_id=?13 AND trashed_at IS NULL)
       AND NOT EXISTS(SELECT 1 FROM files_content_lock WHERE file_id=?10 AND (expires_at IS NULL OR expires_at>?9)))
    )`,
      )
      .bind(
        p.orgId,
        p.userId,
        s.root,
        s.pair,
        s.revision,
        record.policy,
        +current.session,
        record.session,
        d.now(),
        u.replace_file_id,
        u.folder_id,
        u.name,
        u.base_version_id,
      ),
  ];
}
