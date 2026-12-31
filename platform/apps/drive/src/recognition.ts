import { fileFor } from "./access/authority.js";
import { enforce } from "./access/delivery.js";
import { CONTRIBUTE, VIEWER } from "./access/roles.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { throttle } from "./core/throttle.js";
import { currentActor } from "./current.js";
import { PREVIEW_TEXT_CHARS, supportedScan } from "./preview.js";
import { previewKey } from "./storage/keys.js";
import { indexStatus, makePreviews } from "./storage/previews.js";

export { supportedScan } from "./preview.js";

export async function recognitionSettings(d: Drive, p: Person, set?: { automatic: boolean; revision: number }) {
  const active = await currentActor(d, p);
  if (
    !active ||
    active.kind !== "person" ||
    active.guest ||
    active.consent ||
    active.role === "member" ||
    !canRead(active) ||
    (set && !canWrite(active))
  )
    throw new DriveError("forbidden", "Only a workspace manager may configure recognition");
  if (set) {
    if (set.automatic && !d.ocr) throw new DriveError("unavailable", "Text recognition is not configured");
    const [write] = await d.db.batch([
      d.db
        .prepare(
          `INSERT INTO files_recognition(org_id,automatic,revision,changed_at,changed_by)
       SELECT ?1,?2,1,?3,?4 WHERE ?5=0 OR EXISTS (SELECT 1 FROM files_recognition WHERE org_id=?1 AND revision=?5)
       ON CONFLICT(org_id) DO UPDATE SET automatic=excluded.automatic,revision=revision+1,
       changed_at=excluded.changed_at,changed_by=excluded.changed_by WHERE revision=?5`,
        )
        .bind(active.orgId, +set.automatic, d.now(), active.userId, set.revision),
      auditStmt(
        d,
        active.orgId,
        actorOf(active),
        "recognition.changed",
        active.orgId,
        { automatic: +set.automatic },
        { when: "changes()=1", args: [] },
      ),
    ]);
    if (!write?.meta.changes) throw new DriveError("conflict", "Recognition settings changed. Check the current choice.");
  }
  const row = await d.db
    .prepare("SELECT automatic,revision FROM files_recognition WHERE org_id=?")
    .bind(active.orgId)
    .first<{ automatic: number; revision: number }>();
  return { available: !!d.ocr, automatic: !!row?.automatic, revision: row?.revision ?? 0 };
}

export async function requestRecognition(d: Drive, p: Person, id: string, version: string) {
  const active = await currentActor(d, p);
  if (!active || active.kind !== "person" || active.guest || active.consent)
    throw new DriveError("forbidden", "A workspace session is required");
  const { file } = await fileFor(d, active, id, CONTRIBUTE);
  if (file.org_id !== active.orgId || file.trashed_at !== null || file.scan !== "clean")
    throw new DriveError("not_found", "File unavailable");
  if (file.version_id !== version) throw new DriveError("conflict", "The file has changed. Review the new version.");
  if (!d.ocr || !supportedScan(file.media_type, file.bytes))
    throw new DriveError("unavailable", "Recognition is unavailable for this file");
  await throttle(d, active, "recognition.file", 30);
  const [request] = await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO preview(object_key,org_id,media_type,bytes,state,created_at,recognition)
     SELECT v.object_key,v.org_id,v.media_type,v.bytes,'pending',?4,'manual'
     FROM file f JOIN file_version v ON v.id=f.version_id AND v.file_id=f.id
     WHERE f.org_id=?1 AND f.id=?2 AND f.version_id=?3 AND v.scan='clean' AND f.scan='clean' AND f.trashed_at IS NULL
     ON CONFLICT(object_key) DO UPDATE SET state='pending',recognition='manual',attempts=0,
       claimed_at=NULL,created_at=excluded.created_at
      WHERE preview.org_id=?1 AND state<>'pending' AND coalesce(needs_recognition,1)=1
        AND recognized_pages=0 RETURNING object_key`,
      )
      .bind(active.orgId, file.id, version, d.now()),
    auditStmt(d, active.orgId, actorOf(active), "recognition.requested", file.id, { version }, { when: "changes()=1", args: [] }),
  ]);
  const key = (request?.results[0] as { object_key?: unknown } | undefined)?.object_key;
  if (typeof key !== "string") throw new DriveError("conflict", "Check the current file and indexing status.");
  if (d.defer) d.defer(makePreviews(d, key));
  else await makePreviews(d, key);
  return indexStatus(d, active, id);
}

/** Existing derived text for the current version only. An ordinary
 * preview must never cause an OCR request or expose the text of a
 * different page, version, or workspace. */
export async function recognizedText(d: Drive, p: Person, id: string, version: string) {
  const active = await currentActor(d, p);
  if (!active || active.kind !== "person" || active.guest || active.consent)
    throw new DriveError("forbidden", "A workspace session is required");
  const { file } = await fileFor(d, active, id, VIEWER);
  if (file.org_id !== active.orgId || file.trashed_at !== null || file.scan !== "clean" || file.version_id !== version)
    throw new DriveError("not_found", "Version unavailable");
  await enforce(d, active, file.org_id, id, ["download", "copy"]);
  if (!supportedScan(file.media_type, file.bytes)) return [];
  const row = await d.db
    .prepare(
      `SELECT v.object_key,m.sections,p.text_bytes FROM file_version v
    JOIN preview p ON p.object_key=v.object_key AND p.org_id=v.org_id
    JOIN file f ON f.id=v.file_id AND f.version_id=v.id AND f.scan='clean' AND f.trashed_at IS NULL
    LEFT JOIN files_text_map m ON m.object_key=v.object_key
    WHERE v.id=? AND v.file_id=? AND v.org_id=? AND v.scan='clean' AND p.state='done'
      AND p.recognition='done' AND p.recognized_pages>0`,
    )
    .bind(version, id, active.orgId)
    .first<{ object_key: string; sections: string | null; text_bytes: number }>();
  if (!row?.text_bytes || row.text_bytes > 4 * PREVIEW_TEXT_CHARS) return [];
  const saved = await d.blobs.get(previewKey(row.object_key, "text"));
  if (!saved || saved.size !== row.text_bytes) return [];
  const body = await new Response(saved.body).text();
  if (file.media_type !== "application/pdf") return [{ number: 1, text: body }];
  if (!row.sections) return [];
  // Lookup positions use Unicode code points, the same unit as SQLite.
  const contents = Array.from(body);
  const sections = JSON.parse(row.sections) as [number, number, string, number, string?][];
  return sections.flatMap(([a, b, kind, number, origin]) =>
    kind === "page" && origin === "recognized" && number >= 1 && number <= 8 && a >= 1 && b >= a && b <= contents.length
      ? [{ number, text: contents.slice(a - 1, b).join("") }]
      : [],
  );
}
