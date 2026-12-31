import { DRIVE_FREE_BYTES, type FilesDraft, type FilesCommand, type DraftSummary, type UnavailableDraft } from "@admetos/contracts";
import { enforce } from "./access/authority.js";
import { placeFor } from "./access/destinations.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { canWrite, type Principal } from "./core/identity.js";
import { throttle } from "./core/throttle.js";
import { ensureOrg } from "./storage/capacity.js";
import { currentActor } from "./current.js";

type Person = Extract<Principal, { kind: "person" }>;
type Action = Extract<FilesCommand, { op: "drafts" | "draftStorage" | "saveDraft" | "discardDraft" | "readDraft" }>;
type Row = { id: string; metadata: string; bytes: number; updated_at: number; expires_at: number; object_key: string; revision: number };
const missing = () => new DriveError("not_found", "No such draft");
const conflict = () => new DriveError("conflict", "The draft changed in another window");
const quota = () => new DriveError("quota_exceeded", "Discard another draft or free storage");
const ttl = 7 * 86400000;
const limit = 9 * 1024 * 1024;
const maxItems = 12,
  maxBytes = 40 * 1024 * 1024;
const draft = (r: Row) => JSON.parse(r.metadata) as FilesDraft;
function summary(row: Row, changed: boolean): DraftSummary {
  return {
    ...draft(row),
    revision: row.revision,
    bytes: row.bytes,
    updated: new Date(row.updated_at).toISOString(),
    expires: new Date(row.expires_at).toISOString(),
    changed,
  };
}

/** A role change takes effect even when the draft was made on another
 * device. Never reveal stale titles before checking access to the source. */
async function authorize(d: Drive, p: Person, meta: FilesDraft) {
  if (meta.source) {
    const live = await visibleItem(d, p, meta.source.file);
    if (!live?.file || !live.writable || live.file.space.kind === "app") throw missing();
    await enforce(d, p, p.orgId, meta.source.file, meta.imported ? ["copy", "download"] : ["download"]);
    return live.file.versionId !== meta.source.version;
  }
  if (p.personal && meta.space !== "workspace") throw missing();
  const target =
    meta.space === "workspace"
      ? { kind: "workspace" as const }
      : meta.space === "private"
        ? { kind: "private" as const, userId: p.userId }
        : { kind: "team" as const, teamId: meta.space.slice(5) };
  await placeFor(d, p, target, meta.folder);
  return false;
}

async function existing(d: Drive, p: Person, id: string) {
  return d.db
    .prepare("SELECT * FROM files_draft WHERE org_id=? AND user_id=? AND id=? AND expires_at>?")
    .bind(p.orgId, p.userId, id, d.now())
    .first<Row>();
}
async function cleanup(d: Drive, key: string) {
  // Every key is single-use. Failed deletion stays on the cron cleanup list.
  try {
    await d.blobs.delete([key]);
    await d.db.prepare("DELETE FROM file_cleanup WHERE kind='object' AND ref=?").bind(key).run();
  } catch {
    /* sweep will retry */
  }
}
async function save(d: Drive, p: Person, { actor, draft: meta, text }: Extract<Action, { op: "saveDraft" }>) {
  if (actor.workspace !== p.orgId || actor.person !== p.userId) throw missing();
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > limit) throw new DriveError("too_large", "Draft exceeded the limit");
  await throttle(d, p, "draft", 1200);
  // Free the reservation even if the next scheduled sweep hasn't yet
  // collected these expired objects. The delete trigger queues R2 cleanup.
  if (!meta.revision)
    await d.db.prepare("DELETE FROM files_draft WHERE org_id=? AND user_id=? AND expires_at<=?").bind(p.orgId, p.userId, d.now()).run();
  const prior = await existing(d, p, meta.id);
  if ((prior?.revision ?? 0) !== meta.revision) throw conflict();
  if (prior) {
    const prev = draft(prior);
    if (
      prev.source?.file !== meta.source?.file ||
      prev.source?.version !== meta.source?.version ||
      prev.mode !== meta.mode ||
      prev.imported !== meta.imported ||
      prev.editor !== meta.editor ||
      prev.space !== meta.space ||
      prev.folder !== meta.folder
    )
      throw conflict();
  }
  await authorize(d, p, meta);
  await ensureOrg(d, p.orgId, p.personal);
  const now = d.now(),
    bytesDue = bytes.byteLength - (prior?.bytes ?? 0);
  const row: Row = {
    id: meta.id,
    metadata: JSON.stringify(meta),
    revision: meta.revision + 1,
    bytes: bytes.byteLength,
    object_key: "drafts/" + p.orgId + "/" + crypto.randomUUID(),
    updated_at: now,
    expires_at: now + ttl,
  };
  const room = `EXISTS(SELECT 1 FROM org_usage WHERE org_id=?1 AND deleting=0
   AND used_bytes+reserved_bytes+?3<=quota_bytes AND (writes_held=0 OR used_bytes+reserved_bytes+?3<=?4))
   AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)
   AND (SELECT COUNT(*) FROM files_draft WHERE org_id=?1 AND user_id=?2 AND id<>?5)<${maxItems}
   AND (SELECT COALESCE(SUM(bytes),0) FROM files_draft WHERE org_id=?1 AND user_id=?2)+?3<=${maxBytes}`;
  const bind = [p.orgId, p.userId, bytesDue, DRIVE_FREE_BYTES, meta.id];
  const stage = await d.db
    .prepare(
      `INSERT INTO files_draft_stage(object_key,org_id,user_id,expires_at)
   SELECT ?6,?1,?2,?7 WHERE ${room} AND (SELECT COUNT(*) FROM files_draft_stage WHERE user_id=?2)<4`,
    )
    .bind(...bind, row.object_key, now + 3600000)
    .run();
  if (!stage.meta.changes) throw quota();
  const unstage = d.db.prepare("DELETE FROM files_draft_stage WHERE object_key=?").bind(row.object_key);
  try {
    await d.blobs.put(row.object_key, bytes, "application/octet-stream");
    const changed = await authorize(d, p, meta);
    const [result] = await d.db.batch([
      d.db
        .prepare(
          `INSERT INTO files_draft(org_id,user_id,id,source_id,metadata,revision,bytes,object_key,updated_at,expires_at)
       SELECT ?1,?2,?5,?6,?7,?8,?9,?10,?11,?12 WHERE ${room}
       AND EXISTS(SELECT 1 FROM files_draft_stage WHERE object_key=?10)
       AND (?8=1 OR EXISTS(SELECT 1 FROM files_draft WHERE id=?5 AND user_id=?2 AND org_id=?1 AND revision=?8-1))
       ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata,revision=excluded.revision,bytes=excluded.bytes,
        object_key=excluded.object_key,updated_at=excluded.updated_at,expires_at=excluded.expires_at
       WHERE files_draft.org_id=?1 AND files_draft.user_id=?2 AND files_draft.revision=?8-1`,
        )
        .bind(...bind, meta.source?.file ?? null, row.metadata, row.revision, row.bytes, row.object_key, now, row.expires_at),
      unstage,
    ]);
    if (!result?.meta.changes) throw conflict();
    if (prior) await cleanup(d, prior.object_key);
    return summary(row, changed);
  } catch (e) {
    // A failed RPC need not mean the transaction failed. Never remove a
    // published object on an ambiguous response.
    await unstage.run();
    const confirmed = await existing(d, p, row.id);
    if (confirmed?.object_key === row.object_key) return summary(row, await authorize(d, p, meta));
    await cleanup(d, row.object_key);
    throw e;
  }
}

export async function handleDrafts(d: Drive, p: Person, a: Action) {
  if (p.guest || p.consent || !canWrite(p)) throw missing();
  const current = await currentActor(d, p);
  if (current?.kind !== "person") throw missing();
  p = current;
  if (a.op === "saveDraft") return save(d, p, a);
  if (a.op === "drafts" || a.op === "draftStorage") {
    const rows = await d.db
      .prepare("SELECT * FROM files_draft WHERE org_id=? AND user_id=? AND expires_at>? ORDER BY updated_at DESC LIMIT ?")
      .bind(p.orgId, p.userId, d.now(), maxItems)
      .all<Row>();
    const list: DraftSummary[] = [];
    const unavailable: UnavailableDraft[] = [];
    for (const row of rows.results) {
      try {
        list.push(summary(row, await authorize(d, p, draft(row))));
      } catch (error) {
        if (!(error instanceof DriveError && ["not_found", "forbidden", "conflict"].includes(error.code))) throw error;
        // The owner's storage receipt is enough to identify and discard
        // this revision. Never include the source, name, mode or preview.
        unavailable.push({
          id: row.id,
          revision: row.revision,
          bytes: row.bytes,
          updated: new Date(row.updated_at).toISOString(),
          expires: new Date(row.expires_at).toISOString(),
        });
      }
    }
    return a.op === "drafts" ? list : { available: list, unavailable, maxItems, maxBytes, limit };
  }
  const row = await existing(d, p, a.id);
  if (!row) throw missing();
  if (row.revision !== a.revision) throw conflict();
  if (a.op === "discardDraft") {
    const r = await d.db
      .prepare("DELETE FROM files_draft WHERE org_id=? AND user_id=? AND id=? AND revision=?")
      .bind(p.orgId, p.userId, row.id, row.revision)
      .run();
    if (!r.meta.changes) throw conflict();
    await cleanup(d, row.object_key);
    return null;
  }
  const changed = await authorize(d, p, draft(row));
  const data = await d.blobs.get(row.object_key);
  if (!data || data.size !== row.bytes) throw missing();
  const bytes = await new Response(data.body).arrayBuffer();
  return { ...summary(row, changed), text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
}
