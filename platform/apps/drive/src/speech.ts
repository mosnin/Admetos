import { SpeechCues, speechLanguages, type FilesCommand } from "@admetos/contracts";
import { actorOf, auditStmt, visibleItem, DriveError, type Drive } from "./drive.js";
import type { Person } from "./guest.js";
import { throttle } from "./inbox.js";
import { restricted } from "./delivery.js";

type Action = Extract<FilesCommand, { op: "speechInfo" | "transcribe" }>;
const missing = () => new DriveError("not_found", "This recording is unavailable");
const problem = () => new DriveError("unavailable", "Couldn’t generate captions for this recording");
const supported = /^(?:audio\/(?:wav|x-wav|mpeg|mp4|ogg|flac|aac)|video\/(?:mp4|webm|quicktime|ogg))$/;
const max = 128 * 1024 ** 2;

async function eligible(d: Drive, p: Person, a: Action) {
  if (p.guest || !d.speech) return;
  const item = await visibleItem(d, p, a.id);
  const f = item?.file;
  if (
    !item?.writable ||
    !f ||
    f.versionId !== a.version ||
    f.orgId !== p.orgId ||
    f.space.kind === "app" ||
    f.bytes < 1 ||
    f.bytes > max ||
    !supported.test(f.mediaType)
  )
    return;
  if ((await restricted(d, p, p.orgId, [a.id], ["copy", "download"])).size) return;
  return f;
}
/** No transcript cache, content logging, general provider credential or
 * automatic publication. Track creation is a separate, version-bound edit. */
export async function handleSpeech(d: Drive, p: Person, a: Action) {
  if (a.op === "transcribe" && (a.actor.workspace !== p.orgId || a.actor.person !== p.userId || !a.consent)) throw missing();
  const file = await eligible(d, p, a);
  if (a.op === "speechInfo") return { languages: file ? [...speechLanguages] : [] };
  if (!file || !d.speech) throw missing();
  await throttle(d, p, "speech", 6);
  const row = await d.db
    .prepare(
      `SELECT object_key FROM file_version v JOIN file f ON v.file_id=f.id AND v.id=f.version_id
 WHERE f.org_id=? AND f.id=? AND v.id=? AND f.trashed_at IS NULL AND v.scan='clean' AND f.scan='clean'
 AND v.bytes=? AND v.media_type=? AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)`,
    )
    .bind(p.orgId, a.id, a.version, file.bytes, file.mediaType)
    .first<{ object_key: string }>();
  if (!row) throw missing();
  await auditStmt(d, p.orgId, actorOf(p), "file.transcription_requested", a.id, { version: a.version, language: a.language }).run();
  const raw = await d.blobs.get(row.object_key);
  if (!raw || raw.size !== file.bytes) {
    await raw?.body.cancel();
    throw problem();
  }
  let value: unknown;
  try {
    const result = await d.speech.fetch("https://speech.internal/transcribe", {
      method: "POST",
      redirect: "manual",
      body: raw.body,
      signal: AbortSignal.timeout(105000),
      headers: { "content-type": file.mediaType, "x-files-language": a.language, "x-files-length": String(file.bytes) },
    });
    const length = Number(result.headers.get("x-files-length") ?? result.headers.get("content-length"));
    if (
      !result.ok ||
      !result.body ||
      !Number.isSafeInteger(length) ||
      length < 3 ||
      length > 256 * 1024 ||
      result.headers.get("content-type") !== "application/json"
    ) {
      await result.body?.cancel();
      throw problem();
    }
    const buffer = new Uint8Array(length),
      reader = result.body.getReader();
    let offset = 0;
    while (true) {
      const r = await reader.read();
      if (r.done) break;
      if (offset + r.value.byteLength > length) {
        await reader.cancel();
        throw problem();
      }
      buffer.set(r.value, offset);
      offset += r.value.byteLength;
    }
    if (offset !== length) throw problem();
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
  } catch {
    throw problem();
  }
  const cues = SpeechCues.safeParse(value);
  if (!cues.success) throw problem();
  if (!(await eligible(d, p, a))) throw missing();
  return cues.data;
}
