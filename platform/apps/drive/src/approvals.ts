import type { ApprovalCommand, ApprovalReplies, FilesContext, FileApproval, FileLock } from "@admetos/contracts";
import { accessReport } from "./access/review.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";

type Row = {
  id: string;
  file_id: string;
  version_id: string;
  revision: number;
  requester: string;
  note: string;
  state: FileApproval["state"];
  created_at: number;
  due_at: number;
};
type Vote = { request_id: string; reviewer: string; decision: "approve" | "changes" | null; decided_at: number | null; comment: string | null };
type Lock = { token: string; mode: FileLock["mode"]; holder: string; reason: string; created_at: number; expires_at: number | null };
const iso = (n: number) => new Date(n).toISOString();
const key = (prefix: string) => prefix + "_" + crypto.randomUUID().replaceAll("-", "");
const unavailable = () => new DriveError("not_found", "File or approval unavailable");
const denied = () => new DriveError("forbidden", "You cannot perform that action on this file");
const stale = () => new DriveError("conflict", "This file or request changed. Refresh and try again.");
const changed = { when: "changes()=1", args: [] };
const page = 20;

async function decisions(d: Drive, rows: Row[]) {
  const byRequest = new Map<string, Vote[]>();
  if (rows.length) {
    const { results } = await d.db
      .prepare(`SELECT * FROM files_vote WHERE request_id IN (SELECT value FROM json_each(?)) ORDER BY reviewer`)
      .bind(JSON.stringify(rows.map((r) => r.id)))
      .all<Vote>();
    for (const vote of results) {
      const people = byRequest.get(vote.request_id) ?? [];
      people.push(vote);
      byRequest.set(vote.request_id, people);
    }
  }
  return byRequest;
}
function summary(row: Row, votes: Vote[], user: string, manager: boolean, now: number): FileApproval {
  const state = row.state === "pending" && row.due_at <= now ? "expired" : row.state;
  return {
    id: row.id,
    version: row.version_id,
    number: row.revision,
    requester: row.requester,
    note: row.note,
    state,
    created: iso(row.created_at),
    due: iso(row.due_at),
    reviewers: votes.map((v) => ({
      user: v.reviewer,
      ...(v.decision ? { decision: v.decision, at: iso(v.decided_at!), comment: v.comment ?? "" } : {}),
    })),
    mayVote: state === "pending" && votes.some((v) => v.reviewer === user && !v.decision),
    mayCancel: state === "pending" && (manager || row.requester === user),
    mayRetire: state === "approved" && manager,
  };
}

export async function queue(d: Drive, p: Person, a: Extract<ApprovalCommand, { op: "approvalQueue" }>): Promise<ApprovalReplies["approvalQueue"]> {
  const filter =
    a.view === "closed"
      ? "(a.requester=?2 OR v.reviewer IS NOT NULL) AND (a.state<>'pending' OR a.due_at<=?3 OR v.decision IS NOT NULL)"
      : (a.view === "sent" ? "a.requester=?2" : "v.reviewer IS NOT NULL AND v.decision IS NULL") + " AND a.state='pending' AND a.due_at>?3";
  const order = a.view === "closed" ? "a.updated_at DESC" : "a.due_at ASC";
  const offset = a.offset ?? 0;
  const rows = (
    await d.db
      .prepare(
        `SELECT a.* FROM files_approval a LEFT JOIN files_vote v ON a.id=v.request_id AND v.reviewer=?2
    WHERE a.org_id=?1 AND ${filter} ORDER BY ${order},a.id LIMIT ?4 OFFSET ?5`,
      )
      .bind(p.orgId, p.userId, d.now(), page + 1, offset)
      .all<Row>()
  ).results;
  const more = rows.length > page;
  if (more) rows.pop();
  const visible = await visiblePage(
    d,
    p,
    rows.map((r) => r.file_id),
  );
  const votes = await decisions(
    d,
    rows.filter((r) => visible.get(r.file_id)?.file),
  );
  return {
    items: rows.flatMap((r) => {
      const file = visible.get(r.file_id)?.file;
      return file ? [{ file: file.id, name: file.name, review: summary(r, votes.get(r.id) ?? [], p.userId, false, d.now()) }] : [];
    }),
    ...(more ? { next: offset + page } : {}),
  };
}

export async function handleApprovals(
  d: Drive,
  p: Person,
  context: FilesContext,
  a: ApprovalCommand,
): Promise<ApprovalReplies[keyof ApprovalReplies]> {
  if (p.guest) throw denied();
  if (a.op === "approvalQueue") return queue(d, p, a);
  const item = await visibleItem(d, p, a.id);
  if (!item?.file) throw unavailable();
  const { file, writable } = item;
  const now = d.now();
  const manager = writable && (await accessReport(d, p, file.id)).manager;
  const audit = (name: string, version: string, extra: Record<string, string | number> = {}) =>
    auditStmt(d, p.orgId, actorOf(p), name, file.id, { version, ...extra }, changed);
  if (a.op === "approvals") {
    const lock = await d.db
      .prepare("SELECT * FROM files_content_lock WHERE file_id=? AND (expires_at IS NULL OR expires_at>?)")
      .bind(file.id, now)
      .first<Lock>();
    const rows = (
      await d.db
        .prepare(
          `SELECT * FROM files_approval WHERE org_id=?1 AND file_id=?2 AND
    (?3=1 OR requester=?4 OR id IN (SELECT request_id FROM files_vote WHERE reviewer=?4)) AND
    (?5 IS NULL OR (created_at,id)<(SELECT created_at,id FROM files_approval WHERE id=?5 AND file_id=?2))
    ORDER BY created_at DESC,id DESC LIMIT ?6`,
        )
        .bind(p.orgId, file.id, manager ? 1 : 0, p.userId, a.before ?? null, page + 1)
        .all<Row>()
    ).results;
    const more = rows.length > page;
    if (more) rows.pop();
    const votes = await decisions(d, rows);
    const mine = lock?.holder === p.userId;
    return {
      manager,
      writable,
      version: file.versionId,
      ...(lock
        ? {
            lock: {
              token: lock.token,
              mode: lock.mode,
              holder: lock.holder,
              reason: lock.reason,
              since: iso(lock.created_at),
              ...(lock.expires_at ? { expires: iso(lock.expires_at) } : {}),
              mine,
              canRelease: manager || (mine && lock.mode === "checkout"),
            },
          }
        : {}),
      requests: rows.map((r) => summary(r, votes.get(r.id) ?? [], p.userId, manager, now)),
      ...(more ? { next: rows.at(-1)!.id } : {}),
    };
  }
  if (a.op !== "cancelApproval" && file.versionId !== a.version) throw stale();
  switch (a.op) {
    case "requestApproval": {
      if (!writable) throw denied();
      if (new Set(a.reviewers).size !== a.reviewers.length || a.reviewers.includes(p.userId))
        throw new DriveError("invalid", "Choose distinct reviewers other than yourself");
      const due = Date.parse(a.due);
      if (!Number.isFinite(due) || due <= now || due > now + 90 * 86400000) throw new DriveError("invalid", "Choose a due date within 90 days");
      for (const id of a.reviewers) {
        const user = context.members?.find((m) => m.userId === id);
        if (!user || (await accessReport(d, p, file.id, user)).role === "none")
          throw new DriveError("forbidden", "Share this file with each reviewer first");
      }
      const id = key("apr");
      const [, inserted] = await d.db.batch([
        d.db
          .prepare("UPDATE files_approval SET state='expired',updated_at=due_at WHERE file_id=? AND state='pending' AND due_at<=?")
          .bind(file.id, now),
        d.db
          .prepare(
            `INSERT OR IGNORE INTO files_approval(id,org_id,file_id,version_id,revision,requester,note,state,created_at,updated_at,due_at)
      SELECT ?,org_id,id,version_id,version,?,?,'pending',?,?,? FROM file
      WHERE org_id=? AND id=? AND version_id=? AND scan='clean' AND trashed_at IS NULL`,
          )
          .bind(id, p.userId, a.note, now, now, due, p.orgId, file.id, a.version),
        audit("approval.requested", a.version, { request: id, count: a.reviewers.length, due }),
        d.db
          .prepare(
            `INSERT INTO files_vote(request_id,reviewer) SELECT ?,value FROM json_each(?) WHERE EXISTS (SELECT 1 FROM files_approval WHERE id=?)`,
          )
          .bind(id, JSON.stringify(a.reviewers), id),
        d.db
          .prepare(
            `UPDATE file_version SET retained_by=COALESCE(retained_by,?),retained_at=COALESCE(retained_at,?),retain_until=NULL
      WHERE id=? AND file_id=? AND EXISTS (SELECT 1 FROM files_approval WHERE id=?)`,
          )
          .bind(p.userId, now, a.version, file.id, id),
      ]);
      if (!inserted?.meta.changes) throw stale();
      return { id };
    }
    case "decideApproval": {
      if (a.decision === "changes" && !a.comment) throw new DriveError("invalid", "Describe the changes needed");
      const [result] = await d.db.batch([
        d.db
          .prepare(
            `UPDATE files_vote SET decision=?,comment=?,decided_at=? WHERE request_id=? AND reviewer=? AND decision IS NULL
    AND EXISTS (SELECT 1 FROM files_approval a JOIN file f ON f.id=a.file_id AND f.version_id=a.version_id
       WHERE a.id=files_vote.request_id AND f.id=? AND f.org_id=? AND f.version_id=? AND a.state='pending' AND a.due_at>?
       AND f.trashed_at IS NULL AND f.scan='clean')`,
          )
          .bind(a.decision, a.comment, now, a.request, p.userId, file.id, p.orgId, a.version, now),
        audit("approval." + a.decision, a.version, { request: a.request }),
      ]);
      if (!result?.meta.changes) throw stale();
      return null;
    }
    case "cancelApproval": {
      if (a.retire && !manager) throw denied();
      const [result] = await d.db.batch([
        d.db
          .prepare(
            `UPDATE files_approval SET state=?,updated_at=? WHERE id=? AND file_id=? AND version_id=? AND org_id=?
    AND (requester=? OR ?=1) AND ${a.retire ? "state='approved'" : "state='pending' AND due_at>?"}`,
          )
          .bind(
            a.retire ? "retired" : "canceled",
            now,
            a.request,
            file.id,
            a.version,
            p.orgId,
            p.userId,
            manager ? 1 : 0,
            ...(a.retire ? [] : [now]),
          ),
        audit(a.retire ? "approval.retired" : "approval.canceled", a.version, { request: a.request }),
      ]);
      if (!result?.meta.changes) throw stale();
      return null;
    }
    case "lockContent": {
      if (!writable || (a.mode === "freeze" && !manager)) throw denied();
      const expiry = a.mode === "checkout" ? now + (a.hours ?? 24) * 3600000 : null;
      const [, result] = await d.db.batch([
        d.db.prepare("DELETE FROM files_content_lock WHERE file_id=? AND expires_at<=?").bind(file.id, now),
        d.db
          .prepare(
            `INSERT OR IGNORE INTO files_content_lock(file_id,org_id,token,version_id,mode,holder,reason,created_at,expires_at)
      SELECT id,org_id,?,version_id,?,?,?,?,? FROM file WHERE id=? AND org_id=? AND version_id=? AND trashed_at IS NULL AND scan='clean'`,
          )
          .bind(key("lck"), a.mode, p.userId, a.reason, now, expiry, file.id, p.orgId, a.version),
        audit("file." + a.mode, a.version, { ...(expiry ? { expiry } : {}) }),
      ]);
      if (!result?.meta.changes) throw stale();
      return null;
    }
    case "unlockContent": {
      const [result] = await d.db.batch([
        d.db
          .prepare(
            `DELETE FROM files_content_lock WHERE file_id=? AND version_id=? AND org_id=? AND token=?
      AND (?=1 OR (mode='checkout' AND holder=?))`,
          )
          .bind(file.id, a.version, p.orgId, a.token, manager ? 1 : 0, p.userId),
        audit("file.unlocked", a.version),
      ]);
      if (!result?.meta.changes) throw stale();
      return null;
    }
  }
}
