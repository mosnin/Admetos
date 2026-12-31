import type { PlayCommand, PlaySettings } from "@admetos/contracts";
import { accessReport } from "./access/review.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { hmacSha256Hex } from "./util.js";

const DAY = 86400000;
type Rule = { days: PlaySettings["days"]; revision: number };
const changed = () => new DriveError("conflict", "Play settings changed. Reopen this video.");
const missing = () => new DriveError("not_found", "Video unavailable");
const active = `EXISTS(SELECT 1 FROM file f WHERE f.id=? AND f.org_id=? AND f.version_id=? AND f.trashed_at IS NULL
 AND f.scan='clean' AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id))`;

/** The viewer volunteers one play per UTC day. No passive playback signal,
 * watch progress, referrer, IP address or viewer identifier enters analytics.
 * HMAC scope changes daily and whenever the manager changes retention. */
export async function plays(d: Drive, p: Person, a: PlayCommand): Promise<PlaySettings | null> {
  if (p.guest || !canRead(p) || ("actor" in a && (a.actor.workspace !== p.orgId || a.actor.person !== p.userId || !canWrite(p))))
    throw missing();
  const item = await visibleItem(d, p, a.id);
  if (
    !item?.file ||
    item.file.orgId !== p.orgId ||
    item.file.space.kind === "app" ||
    !item.file.mediaType.startsWith("video/") ||
    item.file.versionId !== a.version
  )
    throw missing();
  const bind = [a.id, p.orgId, a.version];
  const manager = item.writable && (await accessReport(d, p, a.id)).manager;
  const day = Math.floor(d.now() / DAY);
  let rule = (await d.db
    .prepare("SELECT revision,days FROM files_play_setting WHERE file_id=? AND org_id=? AND version_id=?")
    .bind(...bind)
    .first<Rule>()) ?? { revision: 0, days: 0 };
  if (a.op !== "playInfo" && a.revision !== rule.revision) throw changed();
  if (a.op === "playSettings") {
    if (!manager) throw missing();
    if (rule.days !== a.days) {
      const [update] = await d.db.batch([
        d.db
          .prepare(
            `INSERT INTO files_play_setting(file_id,org_id,version_id,days,revision)
    SELECT ?,?,?,?,? WHERE ${active} AND (?=0 OR EXISTS(SELECT 1 FROM files_play_setting WHERE version_id=? AND revision=?))
    ON CONFLICT(version_id) DO UPDATE SET days=excluded.days,revision=excluded.revision
    WHERE files_play_setting.revision=?`,
          )
          .bind(...bind, a.days, rule.revision + 1, ...bind, rule.revision, a.version, rule.revision, rule.revision),
        auditStmt(d, p.orgId, actorOf(p), "video.play_settings", a.id, { version: a.version, days: a.days }, { when: "changes()=1", args: [] }),
      ]);
      if (!update?.meta.changes) throw changed();
      rule = { days: a.days, revision: a.revision + 1 };
    }
  }
  if (!rule.days) {
    if (a.op === "playConsent") throw changed();
    return manager ? { ...rule, day, included: false, manager } : null;
  }
  const digest = await hmacSha256Hex(d.urlSecret, JSON.stringify(["files.video.play.v1", p.orgId, a.version, rule.revision, day, p.userId]));
  if (a.op === "playConsent") {
    if (day !== a.day || Math.floor(d.now() / DAY) !== day) throw changed();
    try {
      await d.db.batch([
        d.db
          .prepare(
            `INSERT INTO files_product_guard(valid) SELECT ${active}
     AND EXISTS(SELECT 1 FROM files_play_setting WHERE version_id=? AND days=? AND revision=?)`,
          )
          .bind(...bind, a.version, rule.days, rule.revision),
        a.include
          ? d.db
              .prepare("INSERT OR IGNORE INTO files_play(version_id,day,receipt,expires) VALUES(?,?,?,?)")
              .bind(a.version, day, digest, (day + rule.days) * DAY)
          : d.db.prepare("DELETE FROM files_play WHERE version_id=? AND day=? AND receipt=?").bind(a.version, day, digest),
      ]);
    } catch (e) {
      if (String(e).includes("files_product_changed")) throw changed();
      throw e;
    }
  }
  const included = !!(await d.db
    .prepare("SELECT 1 FROM files_play WHERE version_id=? AND day=? AND receipt=?")
    .bind(a.version, day, digest)
    .first());
  const report = manager
    ? (
        await d.db
          .prepare(
            `SELECT day,COUNT(*) count FROM files_play
 WHERE version_id=? AND day>? AND day<=? AND expires>? GROUP BY day HAVING COUNT(*)>=3 ORDER BY day DESC LIMIT 30`,
          )
          .bind(a.version, day - rule.days, day, d.now())
          .all<{ day: number; count: number }>()
      ).results
    : undefined;
  return { ...rule, day, manager, included, ...(report ? { report } : {}) };
}
