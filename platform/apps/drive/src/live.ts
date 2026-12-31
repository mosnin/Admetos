import type { LiveCommand, LiveReplies } from "@admetos/contracts";
import { enforce, permissions } from "./access/authority.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import type { LiveRequest } from "./core/session-ports.js";
import { readContent } from "./items/content.js";
import { LIVE_LIMIT } from "./live-session.js";
import { startUpload } from "./uploads/begin.js";
import { completeUpload } from "./uploads/complete.js";
import { abortUpload, putPart } from "./uploads/parts.js";
import { currentActor } from "./current.js";

const denied = () => new DriveError("forbidden", "Only current editors can enter this session");
const changed = () => new DriveError("conflict", "The revision or session changed. Review it before publishing.");
const invalid = () => new DriveError("invalid", "Choose a UTF-8 text or Markdown file with consistent line endings");

export async function handleLive(d: Drive, p: Person, a: LiveCommand): Promise<LiveReplies[keyof LiveReplies]> {
  if (!d.live) throw new DriveError("unavailable", "Live editing is unavailable");
  if (p.guest || p.consent) throw denied();
  const room = d.live(JSON.stringify([p.orgId, a.id, a.version]));
  const run = async (req: LiveRequest) => {
    const result = await room.run(req);
    if ("error" in result) throw new DriveError(result.error, "Session unavailable. Check your access and the current revision.");
    return result.value;
  };
  const user = p.userId;
  if (a.op === "liveLeave") {
    await run({ op: "leave", user, ticket: a.ticket });
    return { ok: true };
  }
  const current = await currentActor(d, p);
  if (current?.kind !== "person") throw denied();
  p = current;
  const found = await visibleItem(d, p, a.id),
    file = found?.file;
  if (!file || !found.writable || file.space.kind === "app") throw denied();
  if (file.versionId !== a.version) {
    if (a.op === "liveSync") return { state: "changed" };
    throw changed();
  }
  if (
    !/\.(md|markdown|mdown|txt)$/i.test(file.name) ||
    file.bytes > LIVE_LIMIT ||
    !/^text\/(markdown|plain|x-markdown)\b/.test(file.mediaType)
  )
    throw invalid();
  const lock = await d.db
    .prepare("SELECT 1 FROM files_content_lock WHERE file_id=? AND (expires_at IS NULL OR expires_at>?)")
    .bind(a.id, d.now())
    .first();
  if (lock) throw changed();
  // A heartbeat must recheck the policy without recording a download
  // every second. Joining and publishing still record policy attempts.
  if (a.op === "liveSync") {
    if ((await permissions(d, p, a.id)).denied.some((k) => k === "copy" || k === "download")) throw denied();
  } else await enforce(d, p, p.orgId, a.id, ["download", "copy"]);
  switch (a.op) {
    case "liveJoin": {
      const src = await readContent(d, p, a.id, { versionId: a.version });
      let source: string;
      try {
        source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await new Response(src.object.body).arrayBuffer());
      } catch {
        throw invalid();
      }
      const data = await run({ op: "join", user, source });
      if (!("ticket" in data)) throw changed();
      await auditStmt(d, p.orgId, actorOf(p), "live.joined", a.id, { version: a.version }).run();
      return data;
    }
    case "liveSync": {
      const data = await run({ op: "sync", user, input: a });
      if (!("state" in data)) throw changed();
      return data;
    }
    case "livePublish": {
      const session = await run({ op: "freeze", user, ticket: a.ticket, at: a.at });
      if (!("lease" in session)) throw changed();
      const bytes = new TextEncoder().encode(session.text);
      let published = false;
      try {
        if (bytes.length > LIVE_LIMIT) throw new DriveError("too_large", "Keep a live document below 128 KiB");
        const upload = await startUpload(d, p, {
          name: file.name,
          replaceFileId: a.id,
          baseVersionId: a.version,
          bytes: bytes.length,
          mediaType: file.mediaType,
        });
        try {
          for (let n = 1; n <= upload.parts; n++)
            await putPart(d, upload.uploadId, upload.token, n, bytes.subarray((n - 1) * upload.partBytes, n * upload.partBytes));
          const saved = await completeUpload(d, upload.uploadId, upload.token);
          published = true;
          const record = session.contributors.map((id) =>
            auditStmt(d, p.orgId, { type: "user", id }, "live.contributed", a.id, { version: saved.versionId }),
          );
          record.push(auditStmt(d, p.orgId, actorOf(p), "live.published", a.id, { version: saved.versionId, base: a.version }));
          await d.db.batch(record);
          return { version: saved.versionId };
        } catch (e) {
          if (!published) await abortUpload(d, upload.uploadId, upload.token).catch(() => {});
          throw e;
        }
      } finally {
        await run({ op: "finish", lease: session.lease, published }).catch(() => {});
      }
    }
  }
}
