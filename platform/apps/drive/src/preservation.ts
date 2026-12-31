import { z } from "zod";
import type { FilesContext, HoldCommand, HoldReplies, HoldItem, HoldIndex, HoldCase } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { changed, day, denied, enabled, hour, iso, lookup, missing, views, type Hold } from "./preservation-access.js";
import { caseHistory, findVersions, prepareEvidence } from "./preservation-export.js";
import { constantTimeEqual, hmacSha256Hex, newId } from "./util.js";

type Input<Op> = Extract<HoldCommand, { op: Op }>;
type Item = {
  id: string;
  name: string;
  space_kind: HoldItem["space"];
  trashed_at: number | null;
  version_id: string;
  revision: number;
  bytes: number;
  versions: number;
  total: number;
};
const info = (i: Item): HoldItem => ({
  id: i.id,
  name: i.name,
  space: i.space_kind,
  trashed: i.trashed_at !== null,
  bytes: i.bytes,
  versions: i.versions,
});
const owner = (p: Person) => {
  if (p.role !== "owner") throw denied();
};
const oneChange = { when: "changes()=1", args: [] };
const guard = (d: Drive) => d.db.prepare("INSERT INTO files_product_guard(valid) SELECT changes()=1");
const event = (d: Drive, p: Person, id: string, action: string, detail: Record<string, string | number | null> = {}) =>
  auditStmt(d, p.orgId, actorOf(p), "preservation." + action, id, detail);
async function commit(d: Drive, statements: D1PreparedStatement[]) {
  try {
    await d.db.batch(statements);
  } catch (e) {
    if (/files_hold_changed|files_product_changed|UNIQUE constraint failed: files_hold/.test(String(e))) throw changed();
    throw e;
  }
}
async function details(d: Drive, p: Person, id: string): Promise<HoldCase> {
  const row = await d.db.prepare("SELECT * FROM files_hold WHERE org_id=? AND id=?").bind(p.orgId, id).first<Hold>();
  if (!row) throw missing();
  return (await views(d, p, [row]))[0]!;
}
async function list(d: Drive, p: Person, skip = 0): Promise<HoldIndex> {
  const who = p.role === "owner";
  const rows = await d.db
    .prepare(
      `SELECT h.* FROM files_hold h WHERE h.org_id=?1 AND
 (?2 OR ((h.requested_at>?3 AND h.closed_at IS NULL AND h.until_ts>?4)
 OR EXISTS(SELECT 1 FROM files_hold_grant g WHERE g.hold_id=h.id AND g.user_id=?5 AND g.until_ts>?4)))
 ORDER BY h.closed_at IS NOT NULL, h.created DESC,h.id LIMIT 26 OFFSET ?6`,
    )
    .bind(p.orgId, +who, d.now() - day, d.now(), p.userId, skip)
    .all<Hold>();
  return { enabled: true, owner: who, cases: await views(d, p, rows.results.slice(0, 25)), more: rows.results.length > 25 };
}
// Only shared workspace and team libraries qualify. Private locations,
// restricted subtrees, app objects and uninspected files are excluded.
const candidates = `SELECT f.id,f.name,f.space_kind,f.trashed_at,f.version_id,f.revision,f.bytes,
 (SELECT count(*) FROM file_version v WHERE v.file_id=f.id) versions,
 (SELECT sum(bytes) FROM file_version v WHERE v.file_id=f.id) total
 FROM file f WHERE f.org_id=?1 AND f.space_kind IN ('workspace','team') AND f.scan='clean'
 AND NOT EXISTS(SELECT 1 FROM files_limited WHERE id=f.id)
 AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)`;
async function pick(d: Drive, p: Person, a: Input<"casePick">) {
  owner(p);
  const rows = await d.db
    .prepare(
      candidates +
        ` AND (?2='' OR instr(lower(f.name),lower(?2)) OR f.id=?2)
 ORDER BY f.updated_at DESC,f.id LIMIT 31 OFFSET ?3`,
    )
    .bind(p.orgId, a.query, a.skip)
    .all<Item>();
  return { items: rows.results.slice(0, 30).map(info), more: rows.results.length > 30 };
}
async function proposal(d: Drive, p: Person, a: Input<"casePreview" | "caseCreate">) {
  owner(p);
  const now = d.now(),
    ttl = 10 * 60000,
    expires = a.op === "casePreview" ? now + ttl : a.expires;
  if (expires <= now || expires > now + ttl || new Set(a.files).size !== a.files.length) throw changed();
  let end = expires - ttl + day * a.days;
  const id = a.add?.hold ?? newId("mat");
  if (a.add) {
    const h = await lookup(d, p, id);
    if (
      h.revision !== a.add.revision ||
      a.reference !== h.reference ||
      h.files + a.files.length > 1000 ||
      (h.requested_at && h.requested_at + day > now)
    )
      throw changed();
    end = h.until_ts;
  }
  const { results } = await d.db
    .prepare(
      candidates +
        ` AND f.id IN(SELECT value FROM json_each(?2))
 AND NOT EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=f.id AND hold_id=?3) ORDER BY f.id`,
    )
    .bind(p.orgId, JSON.stringify(a.files), id)
    .all<Item>();
  if (results.length !== a.files.length) throw changed();
  const review = await hmacSha256Hex(
    d.urlSecret,
    JSON.stringify([
      "files.preservation.v1",
      p.orgId,
      p.userId,
      p.filesSession,
      a.reference,
      a.add?.hold ?? null,
      a.add?.revision ?? null,
      end,
      expires,
      results.map((r) => [r.id, r.revision, r.name, r.version_id, r.trashed_at, r.versions, r.total]),
    ]),
  );
  const total = results.reduce((s, r) => s + r.total, 0),
    versions = results.reduce((s, r) => s + r.versions, 0);
  if (a.op === "casePreview") return { items: results.map(info), until: iso(end), versions, bytes: total, expires, review };
  if (!constantTimeEqual(review, a.review)) throw changed();
  const select = results.map((r) => ({ id: r.id, name: r.name, version: r.version_id, revision: r.revision, n: r.versions }));
  const write = a.add
    ? d.db
        .prepare(
          `UPDATE files_hold SET files=files+?1,revision=revision+1 WHERE org_id=?2 AND id=?3 AND revision=?4
    AND closed_at IS NULL AND until_ts>?5`,
        )
        .bind(results.length, p.orgId, id, a.add.revision, now)
    : d.db
        .prepare(
          `INSERT INTO files_hold(id,org_id,reference,owner,created,until_ts,files)
   SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?2 AND user_id=?4)
   AND (SELECT count(*) FROM files_hold WHERE org_id=?2 AND closed_at IS NULL)<100`,
        )
        .bind(id, p.orgId, a.reference, p.userId, now, end, results.length);
  await commit(d, [
    write,
    guard(d),
    d.db
      .prepare(
        `INSERT INTO files_hold_item(hold_id,org_id,file_id,name,initial_version,added)
   SELECT ?1,?2,f.id,f.name,f.version_id,?3 FROM json_each(?4) j CROSS JOIN file f
   WHERE f.id=json_extract(j.value,'$.id') AND f.revision=json_extract(j.value,'$.revision')
   AND f.name=json_extract(j.value,'$.name') AND f.version_id=json_extract(j.value,'$.version')
   AND (SELECT count(*) FROM file_version WHERE file_id=f.id)=json_extract(j.value,'$.n')
   AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?2 AND user_id=?5)`,
      )
      .bind(id, p.orgId, now, JSON.stringify(select), p.userId),
    d.db.prepare("INSERT INTO files_product_guard(valid) SELECT changes()=?").bind(results.length),
    event(d, p, id, a.add ? "added" : "opened", { files: results.length, versions, bytes: total, until: end }),
  ]);
  return details(d, p, id);
}

const active = `org_id=?1 AND id=?2 AND revision=?3 AND closed_at IS NULL AND until_ts>?4
 AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?5)
 AND EXISTS(SELECT 1 FROM org_usage WHERE org_id=?1 AND deleting=0)`;
async function grant(d: Drive, p: Person, a: Input<"caseGrant">, ctx: FilesContext) {
  owner(p);
  if (a.user === p.userId) throw denied();
  const h = await lookup(d, p, a.hold),
    g = a.permissions;
  const now = d.now(),
    end = Math.min(h.until_ts, now + a.hours * hour);
  if (g && ((ctx.memberRole !== "owner" && ctx.memberRole !== "admin") || (!g.review && !g.audit) || (g.download && !g.review))) throw denied();
  const writes = [
    d.db.prepare("UPDATE files_hold SET revision=revision+1 WHERE " + active).bind(p.orgId, a.hold, a.revision, now, p.userId),
    guard(d),
    d.db.prepare("DELETE FROM files_hold_grant WHERE hold_id=? AND user_id=?").bind(a.hold, a.user),
  ];
  if (g)
    writes.push(
      d.db
        .prepare(
          `INSERT INTO files_hold_grant(hold_id,user_id,org_id,by_id,can_review,can_export,can_audit,until_ts)
   SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?3 AND user_id=?2)
   AND (SELECT count(*) FROM files_hold_grant WHERE hold_id=?1)<50`,
        )
        .bind(a.hold, a.user, p.orgId, p.userId, +g.review, +g.download, +g.audit, end),
    );
  writes.push(
    guard(d),
    event(d, p, a.hold, g ? "granted" : "revoked", {
      user: a.user,
      ...(g ? { review: +g.review, download: +g.download, audit: +g.audit, until: end } : {}),
    }),
  );
  await commit(d, writes);
  return details(d, p, a.hold);
}
async function decide(d: Drive, p: Person, a: Input<"caseDecision">) {
  if (a.action !== "release") owner(p);
  const now = d.now(),
    args = [p.orgId, a.hold, a.revision, now, p.userId] as const;
  let change: D1PreparedStatement;
  const facts: Record<string, number> = {};
  if (a.action === "release") {
    change = d.db
      .prepare(
        `UPDATE files_hold SET closed_at=?4,closed_by=?5,revision=revision+1 WHERE ${active}
    AND requested_by IS NOT NULL AND requested_by<>?5 AND requested_at>?6
    AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=requested_by)`,
      )
      .bind(...args, now - day);
  } else if (a.action === "extend") {
    if (!a.days) throw changed();
    const until = now + a.days * day;
    facts.until = until;
    change = d.db
      .prepare(
        `UPDATE files_hold SET until_ts=?6,revision=revision+1,requested_by=NULL,requested_at=NULL WHERE ${active}
   AND until_ts<?6`,
      )
      .bind(...args, until);
  } else if (a.action === "request") {
    change = d.db
      .prepare(
        `UPDATE files_hold SET requested_by=?5,requested_at=?4,revision=revision+1 WHERE ${active}
   AND (requested_at IS NULL OR requested_at<=?6)`,
      )
      .bind(...args, now - day);
  } else {
    change = d.db
      .prepare(
        `UPDATE files_hold SET requested_by=NULL,requested_at=NULL,revision=revision+1 WHERE ${active}
    AND requested_by IS NOT NULL`,
      )
      .bind(...args);
  }
  await commit(d, [change, guard(d), event(d, p, a.hold, a.action, facts)]);
  return details(d, p, a.hold);
}

export async function handlePreservation(d: Drive, p: Person, a: HoldCommand, ctx: FilesContext): Promise<HoldReplies[keyof HoldReplies]> {
  if (p.orgId !== a.actor.workspace || p.userId !== a.actor.person || !z.email().max(254).safeParse(ctx.verifiedEmail).success) throw denied();
  if (!(await enabled(d, p))) {
    if (a.op === "caseList") return { enabled: false, owner: p.role === "owner", cases: [], more: false };
    throw denied();
  }
  switch (a.op) {
    case "caseList":
      return list(d, p, a.skip);
    case "casePick":
      return pick(d, p, a);
    case "casePreview":
    case "caseCreate":
      return proposal(d, p, a);
    case "caseGrant":
      return grant(d, p, a, ctx);
    case "caseDecision":
      return decide(d, p, a);
    case "caseFind":
      return findVersions(d, p, a);
    case "caseAudit":
      return caseHistory(d, p, a);
    case "caseExport":
      return prepareEvidence(d, p, a);
  }
}

/** The scheduler still honors existing holds after the operator disables
 * new cases. Release returns ordinary history and trash rules to service. */
export async function sweepHolds(d: Drive, prune: (d: Drive, fileId: string, link?: boolean, limit?: number) => Promise<void>) {
  const now = d.now();
  const expiring = await d.db
    .prepare("SELECT id,org_id FROM files_hold WHERE closed_at IS NULL AND until_ts<=? ORDER BY until_ts LIMIT 10")
    .bind(now)
    .all<{ id: string; org_id: string }>();
  if (expiring.results.length)
    await d.db.batch(
      expiring.results.flatMap((h) => [
        d.db
          .prepare("UPDATE files_hold SET closed_at=?1,revision=revision+1 WHERE id=?2 AND closed_at IS NULL AND until_ts<=?1")
          .bind(now, h.id),
        auditStmt(d, h.org_id, { type: "system", id: "drive" }, "preservation.expired", h.id, {}, oneChange),
      ]),
    );
  await d.db.batch([
    d.db.prepare("DELETE FROM files_hold_export WHERE id IN(SELECT id FROM files_hold_export WHERE expires<=? LIMIT 100)").bind(now),
    d.db.prepare("DELETE FROM files_hold_grant WHERE rowid IN(SELECT rowid FROM files_hold_grant WHERE until_ts<=? LIMIT 100)").bind(now),
    d.db.prepare(`DELETE FROM files_hold_archive WHERE rowid IN (
   SELECT s.rowid FROM files_hold_archive s JOIN files_hold h ON h.id=s.hold_id WHERE h.closed_at IS NOT NULL LIMIT 100)`),
  ]);
  const jobs = await d.db.prepare("SELECT file_id FROM files_hold_prune ORDER BY rowid LIMIT 4").all<{ file_id: string }>();
  for (const job of jobs.results) {
    const count = await d.db.prepare("SELECT count(*) n FROM file_version WHERE file_id=?").bind(job.file_id).first<{ n: number }>();
    await prune(d, job.file_id, false, 6);
    await prune(d, job.file_id, true, 6);
    await d.db
      .prepare(
        `DELETE FROM files_hold_prune WHERE file_id=?1 AND
   (?2-(SELECT count(*) FROM file_version WHERE file_id=?1))<6`,
      )
      .bind(job.file_id, count?.n ?? 0)
      .run();
  }
}
