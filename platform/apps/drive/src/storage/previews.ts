import type { DriveFile } from "@admetos/contracts";
import { fileFor, fileRow } from "../access/authority.js";
import { enforce } from "../access/delivery.js";
import { CONTRIBUTE, VIEWER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { canWrite, type Principal } from "../core/identity.js";
import type { BlobObject } from "../core/ports.js";
import { fileView, type FileRow } from "../core/rows.js";
import { fileDiagnostic, log } from "../diagnostics.js";
import { servable } from "../items/content.js";
import { rememberExtracted } from "../jobs/memory.js";
import { officeParts } from "../office-parts.js";
import { officePackage } from "../office-text.js";
import { pdfText } from "../pdftext.js";
import { posterExtension, PREVIEW_MAX_BYTES, PREVIEW_TEXT_CHARS, supportedScan, THUMBNAIL_MAX_BYTES, THUMBNAIL_TYPE } from "../preview.js";
import { PREVIEW_STAMP } from "../search.js";
import { emptyMap, pageMap, type MappedText } from "../search-locations.js";
import { isImage, isText } from "../sniff.js";
import { previewKey } from "./keys.js";
import { SEARCH_TEXT_BYTES, textOf } from "./text.js";
import { firstTextBytes, indexSections, searchableBytes } from "../text-sections.js";

/**
 * Bring what is derived from a file's current version up to date: its excerpt and thumbnail flag, and the
 * search indexes, which find what the file says now. Run after anything changes the current version, its
 * name, or the preview of its bytes.
 */
export async function indexFile(d: Drive, fileId: string, retry = false): Promise<void> {
  // A pass reads the file's version and name and the preview of its bytes, and every write is made only while
  // all of those are still what it read. Anything that changes while it runs (a newer version or name, or the
  // preview finishing) is detected before and after each write, and the pass is made again from the newest
  // state, so what the indexes hold always ends as the newest. Writing the same thing twice is harmless.
  for (let pass = 0; pass < 4; pass++) {
    const f = await fileRow(d, fileId);
    if (!f) return;
    const v = await d.db
      .prepare(
        `SELECT v.object_key, v.media_type, v.bytes, COALESCE(p.thumbnail, 0) AS thumbnail, ${PREVIEW_STAMP} AS stamp FROM file_version v LEFT JOIN preview p ON p.object_key = v.object_key WHERE v.id = ?`,
      )
      .bind(f.version_id)
      .first<{ object_key: string; media_type: string; bytes: number; thumbnail: number; stamp: string }>();
    const same = async () => {
      const now = await fileRow(d, fileId);
      if (now === null || now.version_id !== f.version_id || now.name !== f.name || now.scan !== f.scan) return false;
      return !v || (await previewStamp(d, v.object_key)) === v.stamp;
    };
    const body = v && f.scan === "clean" ? ((await textOf(d, v.object_key, v.media_type, v.bytes, SEARCH_TEXT_BYTES))?.text ?? null) : null;
    const r = await d.db
      .prepare(
        `UPDATE file SET excerpt = ?, thumbnail = ? WHERE id = ? AND version_id = ? AND name = ? AND COALESCE((SELECT ${PREVIEW_STAMP} FROM file_version v LEFT JOIN preview p ON p.object_key = v.object_key WHERE v.id = file.version_id), '') = ?`,
      )
      .bind(body === null ? null : body.slice(0, 500), v?.thumbnail ?? 0, f.id, f.version_id, f.name, v?.stamp ?? "")
      .run();
    if (!r.meta.changes) continue;
    if (f.scan === "clean") {
      if (!(await same())) continue;
      if (!v || (isText(f.media_type) && body === null)) throw new Error("File text not available");
      await d.text.put(f.org_id, f.id, f.name, body ?? "", { version: f.version_id, stamp: v.stamp });
      await d.db
        .prepare(
          `UPDATE file SET indexed_version=version_id,indexed_bytes=? WHERE id=? AND version_id=? AND name=? AND scan='clean'
        AND EXISTS(SELECT 1 FROM file_version v LEFT JOIN preview p ON p.object_key=v.object_key WHERE v.id=file.version_id AND ${PREVIEW_STAMP}=?)`,
        )
        .bind(
          isText(f.media_type) ? Math.min(v.bytes, firstTextBytes) : body ? new TextEncoder().encode(body).length : 0,
          f.id,
          f.version_id,
          f.name,
          v.stamp,
        )
        .run();
      if (d.semantic && body) {
        if (!(await same())) continue;
        await d.semantic.put(f.org_id, f.id, `${f.name}\n${body}`);
      }
    }
    if (await same()) {
      if (f.scan === "clean" && isText(f.media_type) && f.bytes > firstTextBytes && f.trashed_at === null) {
        const work = indexSections(d, f.id, f.version_id, 8, retry);
        if (d.defer) d.defer(work);
        else await work;
      }
      return;
    }
  }
}

// These calls follow a successful publication. A derived index is not
// part of that transaction. Report the saved file, keep its marker pending
// and let the scheduled sweep continue. Never log text or a storage key.
// Preview workers call indexFile directly to keep their own retry semantics.
export async function indexSaved(d: Drive, id: string, version?: string, attempt?: "scheduled" | "manual") {
  try {
    await indexFile(d, id, attempt === "manual");
    if (version) await queuePreview(d, version);
    if (attempt)
      await d.db
        .prepare(
          `UPDATE file SET index_failures=0,index_retry_at=0
      WHERE id=? AND version_id=? AND indexed_version=version_id AND index_failures>0`,
        )
        .bind(id, version ?? null)
        .run();
  } catch {
    log.warn("Files search update delayed");
    await d.db
      .prepare(
        `UPDATE file SET index_failures=min(3,index_failures+1),index_retry_at=?3,indexed_version=NULL
      WHERE id=?1 AND (?2 IS NULL OR version_id=?2) AND scan='clean'`,
      )
      .bind(id, version ?? null, d.now() + 300000)
      .run()
      .catch(() => undefined);
  }
}

/** Everything about a preview that changes what a file's index says: its state and what it made ("" when there is none). */
async function previewStamp(d: Drive, objectKey: string): Promise<string> {
  const r = await d.db
    .prepare(`SELECT ${PREVIEW_STAMP} AS stamp FROM preview p WHERE p.object_key = ?`)
    .bind(objectKey)
    .first<{ stamp: string }>();
  return r?.stamp ?? "";
}

const PREVIEW_ATTEMPTS = 3;

const PREVIEW_RETRY_MS = 10 * 60_000;

/**
 * Ask for a preview of a clean version's bytes: a thumbnail for an image (when a thumbnailer is bound), the
 * text of a PDF. Made after the answer is sent, never in the upload's way; anything too big has none.
 */
async function queuePreview(d: Drive, versionId: string, immediate = true): Promise<void> {
  const v = await d.db
    .prepare(
      "SELECT v.org_id,v.object_key,v.media_type,v.bytes,v.created_at,f.name,f.id FROM file_version v JOIN file f ON f.id=v.file_id WHERE v.id=? AND v.scan='clean' AND f.scan='clean'",
    )
    .bind(versionId)
    .first<{ org_id: string; object_key: string; media_type: string; bytes: number; created_at: number; name: string; id: string }>();
  if (!v || v.bytes === 0 || v.bytes > PREVIEW_MAX_BYTES) return;
  const cover = !!d.renderer?.poster && !!posterExtension(v.media_type, v.name);
  if (
    v.media_type !== "application/pdf" &&
    !(v.media_type === "application/zip" && officePackage(v.name)) &&
    !(isImage(v.media_type) && (d.thumbnailer || d.ocr)) &&
    !cover
  )
    return;
  const r = await d.db
    .prepare(
      `INSERT INTO preview (object_key, org_id, media_type, bytes, state, created_at, cover_checked,recognition)
              VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?6,
               CASE WHEN ?7 AND EXISTS(SELECT 1 FROM files_recognition WHERE org_id=?2 AND automatic=1 AND changed_at<=?8) THEN 'automatic' END)
              ON CONFLICT(object_key) DO UPDATE SET
              state='pending', attempts=0, claimed_at=NULL, created_at=?5, cover_checked=1
              WHERE ?6=1 AND preview.cover_checked=0 AND preview.thumbnail=0 AND preview.state<>'pending'`,
    )
    .bind(
      v.object_key,
      v.org_id,
      v.media_type,
      v.bytes,
      d.now(),
      cover ? 1 : 0,
      +(!!d.ocr && supportedScan(v.media_type, v.bytes)),
      v.created_at,
    )
    .run();
  if (cover)
    await d.db.prepare("UPDATE file SET cover_checked=1 WHERE version_id=? AND id=? AND cover_checked=0").bind(versionId, v.id).run();
  if (immediate && r.meta.changes) d.defer?.(makePreviews(d, v.object_key));
}

/** Visit a handful of clean current revisions on each sweep, even when there
 * was already a text-only preview or another reference to the same object. */
export async function queueEarlierCovers(d: Drive) {
  if (!d.renderer?.poster) return;
  const files = await d.db
    .prepare(
      `SELECT id,version_id,media_type,name FROM file
    WHERE cover_checked=0 AND thumbnail=0 AND trashed_at IS NULL AND scan='clean'
      AND bytes BETWEEN 1 AND 20971520
      AND (media_type IN ('application/pdf','application/zip') OR media_type GLOB 'image/*' OR media_type GLOB 'video/*')
    ORDER BY id LIMIT 4`,
    )
    .all<{ id: string; version_id: string; media_type: string; name: string }>();
  for (const row of files.results) {
    if (posterExtension(row.media_type, row.name)) await queuePreview(d, row.version_id, false);
    else await d.db.prepare("UPDATE file SET cover_checked=1 WHERE id=? AND version_id=?").bind(row.id, row.version_id).run();
  }
}

/**
 * Make the previews still waiting: one object's, or a bounded batch (the cron). Each is claimed first, and the
 * claim counts the attempt in its own write before any work starts, so two runs never make the same one, and a
 * run the Worker never finished (killed for time or memory, which no catch sees) still used up an attempt. A
 * failure is tried again later; after three attempts, however they ended, it has none. Never throws.
 */
export async function makePreviews(d: Drive, objectKey?: string): Promise<number> {
  let made = 0;
  try {
    const now = d.now();
    const stale = now - PREVIEW_RETRY_MS;
    // Spent: every attempt was claimed and none finished.
    await d.db
      .prepare("UPDATE preview SET state = 'none' WHERE state = 'pending' AND attempts >= ? AND (claimed_at IS NULL OR claimed_at <= ?)")
      .bind(PREVIEW_ATTEMPTS, stale)
      .run();
    const { results } = objectKey
      ? await d.db
          .prepare("SELECT * FROM preview WHERE object_key = ? AND state = 'pending' AND attempts < ?")
          .bind(objectKey, PREVIEW_ATTEMPTS)
          .all<PreviewRow>()
      : await d.db
          .prepare(
            "SELECT * FROM preview WHERE state = 'pending' AND attempts < ? AND (claimed_at IS NULL OR claimed_at <= ?) ORDER BY created_at LIMIT 20",
          )
          .bind(PREVIEW_ATTEMPTS, stale)
          .all<PreviewRow>();
    for (const p of results) {
      const won = await d.db
        .prepare(
          "UPDATE preview SET claimed_at = ?, attempts = attempts + 1 WHERE object_key = ? AND state = 'pending' AND attempts < ? AND (claimed_at IS NULL OR claimed_at <= ?)",
        )
        .bind(now, p.object_key, PREVIEW_ATTEMPTS, stale)
        .run();
      if (!won.meta.changes) continue;
      try {
        await makePreview(d, p);
        made++;
      } catch (err) {
        log.warn("could not make a preview", { mediaType: p.media_type, attempt: p.attempts + 1, ...fileDiagnostic(err) });
        if (p.attempts + 1 >= PREVIEW_ATTEMPTS)
          await d.db.prepare("UPDATE preview SET state = 'none' WHERE object_key = ? AND state = 'pending'").bind(p.object_key).run();
      }
    }
  } catch (err) {
    log.warn("previews failed", fileDiagnostic(err));
  }
  return made;
}

interface PreviewRow {
  created_at: number;
  recognition: "manual" | "automatic" | "done" | "empty" | null;
  recognized_pages: number;
  needs_recognition: number | null;
  places_ready: number;
  thumbnail: number;
  text_bytes: number | null;
  object_key: string;
  org_id: string;
  media_type: string;
  bytes: number;
  attempts: number;
}

async function makePreview(d: Drive, p: PreviewRow): Promise<void> {
  const o = await d.blobs.get(p.object_key);
  if (!o || o.size !== p.bytes) throw new Error("Original unavailable");
  const bytes = o.size <= PREVIEW_MAX_BYTES ? new Uint8Array(await new Response(o.body).arrayBuffer()) : null;
  let thumb: Uint8Array | null = null;
  let retryThumbnail = false;
  let text: Uint8Array | null = null;
  const mapped = p.media_type === "application/pdf" || p.media_type === "application/zip";
  let places: MappedText | undefined;
  const pages: string[] = [];
  let state = p.recognition,
    recognized = p.recognized_pages,
    needs = p.needs_recognition;
  const requested = state === "manual" || state === "automatic";
  if (p.text_bytes && (!mapped || p.places_ready) && !requested) {
    // Extraction finished earlier. Keep those bytes and retry indexing below.
  } else if (bytes && p.media_type === "application/pdf") {
    const t = await pdfText(bytes, PREVIEW_TEXT_CHARS, undefined, pages);
    needs = +(!t || pages.slice(0, 8).some((value) => !value.trim()));
    if (t) {
      places = pageMap(pages, PREVIEW_TEXT_CHARS);
      if (pages.length >= 500 || t.length >= PREVIEW_TEXT_CHARS) places.clipped = true;
      text = new TextEncoder().encode(places.text);
    }
  } else if (bytes && p.media_type === "application/zip") {
    places = (await officeParts(bytes, SEARCH_TEXT_BYTES)) ?? emptyMap();
    // A refreshed package may now contain no visible text. Replace stale
    // derived bytes as part of the same retryable indexing job.
    text = places.text || p.text_bytes ? new TextEncoder().encode(places.text) : null;
  } else if (bytes && isImage(p.media_type)) {
    needs = +supportedScan(p.media_type, bytes.length);
    if (d.thumbnailer && !p.thumbnail) {
      try {
        thumb = await d.thumbnailer.thumbnail(bytes);
      } catch (err) {
        // A codec unsupported by the Images binding may be readable by the
        // private renderer. Preserve the ordinary retry if both are unavailable.
        if (!requested) {
          if (!d.renderer?.poster || !posterExtension(p.media_type)) throw err;
          retryThumbnail = true;
        }
      }
    }
    if (thumb && (thumb.length === 0 || thumb.length > THUMBNAIL_MAX_BYTES)) thumb = null;
  }
  if (requested) {
    // A setting enabled during a cover backfill or after a previous opt-out
    // cannot authorize earlier uploads. Ignore abandoned/trashed revisions.
    const allowed = await d.db
      .prepare(
        `SELECT 1 FROM file_version v JOIN file f ON f.version_id=v.id
       WHERE v.object_key=?1 AND f.org_id=?2 AND f.trashed_at IS NULL AND v.scan='clean' AND f.scan='clean'
       AND (?3 OR EXISTS (SELECT 1 FROM files_recognition r WHERE r.org_id=f.org_id AND r.automatic=1
         AND r.changed_at<=v.created_at AND r.changed_at<=?4)) LIMIT 1`,
      )
      .bind(p.object_key, p.org_id, +(state === "manual"), p.created_at)
      .first();
    state = null;
    if (allowed && needs && bytes && d.ocr && supportedScan(p.media_type, p.bytes)) {
      let t: string | null = null;
      try {
        t = await d.ocr.extract(bytes, p.media_type);
      } catch {
        // After the bounded retries publish any native text and cover.
        // Editors can choose to retry the recognition independently.
        if (p.attempts + 1 < PREVIEW_ATTEMPTS) throw new Error("Text recognition unavailable");
      }
      if (t?.trim() && p.media_type === "application/pdf") {
        const scans = t.split("\f", 9);
        // Keep embedded text intact. A failed extraction without any
        // readable page cannot contribute speculative native content.
        const merged = text ? pages.slice() : [];
        const added = new Set<number>();
        for (const [i, scan] of scans.slice(0, 8).entries()) {
          if (merged[i]?.trim() || !scan.trim()) continue;
          while (merged.length <= i) merged.push("");
          merged[i] = scan;
          added.add(i + 1);
        }
        places = pageMap(merged, PREVIEW_TEXT_CHARS, added);
        recognized = places.sections.filter((part) => part[4] === "recognized").length;
        if (scans.length > 8 || pages.slice(8).some((value) => !value.trim()) || t.length >= PREVIEW_TEXT_CHARS || pages.length >= 500)
          places.clipped = true;
        text = places.text ? new TextEncoder().encode(places.text) : null;
      } else if (t?.trim()) {
        text = new TextEncoder().encode(t.slice(0, PREVIEW_TEXT_CHARS));
        recognized = 1;
      }
      state = recognized ? "done" : "empty";
      if (recognized) needs = 0;
    }
  }
  if (mapped && !p.places_ready && !places) places = emptyMap();
  if (!thumb && !p.thumbnail && bytes && d.renderer?.poster) {
    // Only the sniffed type or a supported Office extension crosses this
    // boundary. No name, object key, account or public location is supplied.
    const source =
      p.media_type === "application/zip"
        ? await d.db
            .prepare(
              "SELECT f.name FROM file f JOIN file_version v ON v.id=f.version_id WHERE v.object_key=?1 AND f.scan='clean' AND v.scan='clean' AND f.org_id=?2 AND f.trashed_at IS NULL LIMIT 1",
            )
            .bind(p.object_key, p.org_id)
            .first<{ name: string }>()
        : null;
    const ext = posterExtension(p.media_type, source?.name);
    if (ext) {
      try {
        const poster = await d.renderer.poster(new Blob([bytes]).stream(), bytes.length, ext);
        if (poster && poster.length <= THUMBNAIL_MAX_BYTES) thumb = poster;
      } catch {
        // A failed optional cover must not cost a successfully extracted index.
        if (!p.text_bytes && !text && p.attempts + 1 < PREVIEW_ATTEMPTS) throw new Error("Cover processing unavailable");
      }
    }
  }
  if (retryThumbnail && !thumb) throw new Error("Cover processing unavailable");
  if (thumb) await d.blobs.put(previewKey(p.object_key, "thumbnail"), thumb, THUMBNAIL_TYPE);
  if (text) await d.blobs.put(previewKey(p.object_key, "text"), text, "text/plain; charset=utf-8");
  // What was made is recorded while the row stays pending: indexing the files that read these bytes is part of
  // finishing, so a failure there leaves the preview to be tried again, and only success marks it done.
  const [made] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE preview SET thumbnail = MAX(thumbnail,?), text_bytes = COALESCE(?,text_bytes),
      places_ready=max(places_ready,?),recognition=?,recognized_pages=?,needs_recognition=? WHERE object_key = ? AND state = 'pending'`,
      )
      .bind(
        thumb ? 1 : 0,
        text ? text.length : null,
        places ? (p.media_type === "application/zip" ? 2 : 1) : 0,
        state,
        recognized,
        needs,
        p.object_key,
      ),
    ...(places
      ? [
          d.db
            .prepare(
              `INSERT OR REPLACE INTO files_text_map(object_key,sections,cells,clipped)
      SELECT ?,?,?,? WHERE changes()=1`,
            )
            .bind(p.object_key, JSON.stringify(places.sections), JSON.stringify(places.cells), Number(places.clipped)),
        ]
      : []),
  ]);
  if (!made?.meta.changes) {
    // The bytes were deleted while this ran: so is what was made from them.
    await d.blobs.delete([previewKey(p.object_key, "thumbnail"), previewKey(p.object_key, "text")]);
    return;
  }
  if (thumb || p.thumbnail || text || p.text_bytes) {
    // Every file whose current version reads these bytes now shows them. Indexing again is idempotent.
    const { results } = await d.db
      .prepare("SELECT f.id FROM file f JOIN file_version v ON v.id = f.version_id WHERE v.object_key = ?")
      .bind(p.object_key)
      .all<{ id: string }>();
    for (const f of results) await indexFile(d, f.id);
    // A PDF under a remembered folder joins Stored's memory now that its text exists.
    if (text || p.text_bytes) for (const f of results) await rememberExtracted(d, f.id, p.object_key);
  }
  await d.db
    .prepare("UPDATE preview SET state = ? WHERE object_key = ? AND state = 'pending'")
    .bind(thumb || p.thumbnail || text || p.text_bytes ? "done" : "none", p.object_key)
    .run();
}

export async function indexStatus(d: Drive, p: Principal, id: string, retry = false) {
  const { file, level } = await fileFor(d, p, id, retry ? CONTRIBUTE : VIEWER);
  if (file.scan !== "clean" || file.trashed_at !== null) throw new DriveError("not_found", "Unavailable");
  if (retry) {
    await d.db
      .prepare(
        `UPDATE preview SET state='pending',attempts=0,claimed_at=NULL,created_at=?
      WHERE object_key=(SELECT object_key FROM file_version WHERE id=?) AND state='none' AND created_at<?`,
      )
      .bind(d.now(), file.version_id, d.now() - 60000)
      .run();
    await indexSaved(d, file.id, file.version_id, "manual");
  }
  const row = await d.db
    .prepare(
      `SELECT v.inspection,f.indexed_bytes AS bytes, f.indexed_version=f.version_id AS fresh,p.state,p.text_bytes,
      f.index_failures,s.through,s.goal,s.attempts,s.next_at,m.clipped,p.needs_recognition,p.recognition,p.recognized_pages
    FROM file f JOIN file_version v ON v.id=f.version_id LEFT JOIN preview p ON p.object_key=v.object_key
    LEFT JOIN files_text_map m ON m.object_key=v.object_key
    LEFT JOIN files_search_tail s ON s.file_id=f.id AND s.version_id=f.version_id WHERE f.id=? AND f.version_id=?`,
    )
    .bind(id, file.version_id)
    .first<{
      inspection: string;
      bytes: number | null;
      fresh: number;
      state: string | null;
      text_bytes: number | null;
      needs_recognition: number | null;
      recognition: string | null;
      recognized_pages: number | null;
      clipped: number | null;
      index_failures: number;
      through: number | null;
      goal: number | null;
      attempts: number;
      next_at: number;
    }>();
  const plain = isText(file.media_type);
  const max = plain ? searchableBytes : SEARCH_TEXT_BYTES;
  const bytes = !row?.fresh ? 0 : (row.through ?? row.bytes ?? 0);
  const extending = !!row?.goal && bytes < row.goal;
  const stalled = !row?.fresh && (row?.index_failures ?? 0) >= 3;
  const interrupted = stalled || (extending && row.attempts >= 3 && row.next_at <= d.now());
  const truncated = (plain ? file.bytes : (row?.text_bytes ?? 0)) > max || (row?.clipped ?? (row?.text_bytes ?? 0) >= PREVIEW_TEXT_CHARS);
  const status = stalled
    ? "name"
    : !row?.fresh || row.state === "pending" || (extending && !interrupted)
      ? "pending"
      : !bytes
        ? "name"
        : truncated || interrupted
          ? "partial"
          : "text";
  const canRecognize = !!(
    d.ocr &&
    row &&
    status !== "pending" &&
    !row.recognized_pages &&
    row.needs_recognition !== 0 &&
    p.kind === "person" &&
    !p.guest &&
    !p.consent &&
    p.orgId === file.org_id &&
    canWrite(p) &&
    level >= CONTRIBUTE &&
    supportedScan(file.media_type, file.bytes)
  );
  return {
    inspection: row?.inspection ?? "basic",
    status,
    bytes,
    max,
    ocr: !!d.ocr,
    ...(row?.recognized_pages ? { recognizedPages: row.recognized_pages } : {}),
    ...(canRecognize ? { canRecognize: true } : {}),
    ...(row?.recognition === "empty" || (row?.state === "none" && row.recognition) ? { recognitionFailed: true } : {}),
    ...(row?.goal ? { goal: row.goal, interrupted } : stalled ? { interrupted } : {}),
  } as const;
}

/** A file's thumbnail, under exactly the check its bytes are under: someone who cannot read the file is told there is no such file. */
export async function readThumbnail(d: Drive, p: Principal, id: string, version?: string): Promise<{ file: FileRow; object: BlobObject }> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  if (version !== undefined && file.version_id !== version) throw new DriveError("not_found", "No current thumbnail");
  const v = await d.db
    .prepare("SELECT v.object_key FROM file_version v JOIN preview p ON p.object_key = v.object_key AND p.thumbnail = 1 WHERE v.id = ?")
    .bind(file.version_id)
    .first<{ object_key: string }>();
  const object = v ? await d.blobs.get(previewKey(v.object_key, "thumbnail")) : null;
  if (!object) throw new DriveError("not_found", "This file has no thumbnail");
  return { file, object };
}

/** A file's text for a reader (agents' `read_file`): a text file's bytes or a PDF's extracted text, under the check its bytes are under. */
export async function readFileText(
  d: Drive,
  p: Principal,
  id: string,
  max: number,
): Promise<{ file: DriveFile; text: string; truncated: boolean } | null> {
  const { file } = await fileFor(d, p, id, VIEWER);
  servable(p, file);
  await enforce(d, p, file.org_id, id, p.kind === "person" ? ["download"] : ["download", "apps"]);
  const v = await d.db
    .prepare("SELECT object_key, media_type, bytes FROM file_version WHERE id = ?")
    .bind(file.version_id)
    .first<{ object_key: string; media_type: string; bytes: number }>();
  const t = v ? await textOf(d, v.object_key, v.media_type, v.bytes, max) : null;
  return t ? { file: fileView(file), ...t } : null;
}
