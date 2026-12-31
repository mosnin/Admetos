import type { FilesCommand, CaptionTrack, ReaderPosition } from "@admetos/contracts";
import { enforce } from "./access/authority.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Principal } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { throttle } from "./core/throttle.js";
type Action = Extract<FilesCommand, { op: "captions" | "position" | "updateTrack" | "exportPreview" }>;
const missing = () => new DriveError("not_found", "Version unavailable");

export async function handleReader(d: Drive, p: Extract<Principal, { kind: "person" }>, a: Action) {
  if (p.guest) throw missing();
  const item = await visibleItem(d, p, a.id);
  if (!item?.file) throw missing();
  const v = await d.db
    .prepare("SELECT media_type FROM file_version WHERE id=? AND file_id=? AND org_id=? AND scan='clean'")
    .bind(a.version, a.id, p.orgId)
    .first<{ media_type: string }>();
  if (!v) throw missing();
  const media = /^(audio|video)\//.test(v.media_type);
  if (a.op === "position") {
    const bind = [p.orgId, p.userId, a.id, a.version];
    if (a.position === undefined)
      return d.db
        .prepare("SELECT kind,value FROM files_position WHERE org_id=? AND user_id=? AND file_id=? AND version_id=? AND updated_at>?")
        .bind(...bind, d.now() - 90 * 86400000)
        .first<ReaderPosition>();
    if (a.position === null) {
      await d.db
        .prepare("DELETE FROM files_position WHERE org_id=? AND user_id=? AND file_id=? AND version_id=?")
        .bind(...bind)
        .run();
      return null;
    }
    if ((a.position.kind === "time") !== media) throw new DriveError("invalid", "Invalid reading position");
    await d.db
      .prepare(
        `INSERT INTO files_position(org_id,user_id,file_id,version_id,kind,value,updated_at)
    SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE EXISTS(SELECT 1 FROM file_version WHERE id=?4 AND file_id=?3)
    ON CONFLICT(org_id,user_id,file_id,version_id) DO UPDATE SET kind=excluded.kind,value=excluded.value,updated_at=excluded.updated_at`,
      )
      .bind(...bind, a.position.kind, a.position.value, d.now())
      .run();
    return a.position;
  }
  // An open tab may hold a rendered PDF or WebVTT from before a change
  // to the grant, delivery policy, session or saved captions.
  if (a.op === "exportPreview") {
    await enforce(d, p, p.orgId, a.id, ["download", "copy"]);
    const target = a.target;
    if (target.kind === "layout") {
      if (
        !d.renderer ||
        !(await d.db
          .prepare("SELECT 1 FROM files_rendition WHERE org_id=? AND version_id=? AND format='paper' AND expires_at>? AND bytes>0")
          .bind(p.orgId, a.version, d.now())
          .first())
      )
        throw missing();
    } else if (
      !media ||
      !(await d.db
        .prepare("SELECT 1 FROM files_track WHERE org_id=? AND file_id=? AND version_id=? AND language=? AND revision=? AND stamp=?")
        .bind(p.orgId, a.id, a.version, target.language, target.revision, target.stamp)
        .first())
    )
      throw new DriveError("conflict", "Reopen the latest captions to export them");
    return { ok: true as const };
  }
  if (!media) throw new DriveError("invalid", "Choose a video or audio file");
  await enforce(d, p, p.orgId, a.id, ["download"]);
  if (a.op === "captions") {
    const rows = await d.db
      .prepare("SELECT language,label,revision,cues,stamp FROM files_track WHERE org_id=? AND file_id=? AND version_id=? ORDER BY language")
      .bind(p.orgId, a.id, a.version)
      .all<Omit<CaptionTrack, "cues"> & { cues: string }>();
    return rows.results.map((r) => ({ ...r, cues: JSON.parse(r.cues) as CaptionTrack["cues"] }));
  }
  if (!item.writable || item.file.versionId !== a.version || item.file.space.kind === "app")
    throw new DriveError("forbidden", "Only editors can caption the current version");
  await throttle(d, p, "captions", 90);
  const cues = JSON.stringify(a.track?.cues ?? null);
  if (new TextEncoder().encode(cues).byteLength > 256 * 1024) throw new DriveError("too_large", "Track too large");
  if (a.track?.cues.some((c, i, all) => c.start >= c.end || c.start < (all[i - 1]?.start ?? 0) || c.text.includes("-->")))
    throw new DriveError("invalid", "Check caption timings");
  const guard = `EXISTS(SELECT 1 FROM file WHERE id=?2 AND version_id=?3 AND org_id=?1 AND scan='clean' AND trashed_at IS NULL)`;
  const params = [p.orgId, a.id, a.version, a.language, a.revision];
  // A deleted language may be recreated as revision one. Never allow a
  // stale editor or an unrefreshed tab to overwrite the replacement.
  if (a.revision ? !a.stamp : a.stamp) throw new DriveError("conflict", "Reopen the current captions to edit them");
  const stamp = crypto.randomUUID().replaceAll("-", "");
  const statement = a.track
    ? d.db
        .prepare(
          `INSERT INTO files_track(org_id,file_id,version_id,language,revision,label,cues,updated_at,updated_by,stamp)
 SELECT ?1,?2,?3,?4,?5+1,?6,?7,?8,?9,?10 WHERE ${guard}
 AND (?5=0 OR EXISTS(SELECT 1 FROM files_track WHERE version_id=?3 AND language=?4 AND revision=?5 AND stamp=?11))
 AND (SELECT COUNT(*) FROM files_track WHERE version_id=?3 AND language<>?4)<6
 ON CONFLICT(version_id,language) DO UPDATE SET revision=excluded.revision,label=excluded.label,cues=excluded.cues,updated_at=excluded.updated_at,updated_by=excluded.updated_by,stamp=excluded.stamp
 WHERE files_track.revision=?5 AND files_track.stamp=?11`,
        )
        .bind(...params, a.track.label, cues, d.now(), p.userId, stamp, a.stamp ?? "")
    : d.db
        .prepare(
          `DELETE FROM files_track WHERE org_id=?1 AND file_id=?2 AND version_id=?3 AND language=?4 AND revision=?5 AND stamp=?6 AND ${guard}`,
        )
        .bind(...params, a.stamp ?? "");
  const [done] = await d.db.batch([
    statement,
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      a.track ? "file.captioned" : "file.captions_removed",
      a.id,
      { version: a.version, language: a.language },
      { when: "changes()>0", args: [] },
    ),
  ]);
  if (!done?.meta.changes) throw new DriveError("conflict", "The revision changed or all track slots are in use");
  return a.track ? { ...a.track, revision: a.revision + 1, language: a.language, stamp } : null;
}
