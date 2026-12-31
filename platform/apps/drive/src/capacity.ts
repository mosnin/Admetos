import { DRIVE_DEFAULT_QUOTA, type CapacityCommand, type CapacityReplies, type StorageRequest, type StorageNeed } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { throttle } from "./core/throttle.js";
import { ensureOrg } from "./storage/capacity.js";
import { newId } from "./util.js";

const changed = () => new DriveError("conflict", "The request or storage limit changed. Review the current amount.");
const denied = () => new DriveError("forbidden", "Check your membership and role in the workspace.");
const iso = (at: number) => new Date(at).toISOString();
const week = 7 * 86400_000;
const pageSize = 30;
const ceiling = DRIVE_DEFAULT_QUOTA.team;
const written = { when: "changes()=1", args: [] };
type Row = {
  id: string;
  user_id: string;
  wanted: number;
  prior: number;
  reason: StorageNeed;
  state: StorageRequest["state"];
  created: number;
  expires: number;
  seen: number;
  decided: number | null;
};
const present = (r: Row, now: number): StorageRequest => ({
  id: r.id,
  by: r.user_id,
  wanted: r.wanted,
  prior: r.prior,
  reason: r.reason,
  state: r.state === "pending" && r.expires <= now ? "expired" : r.state,
  created: iso(r.created),
  expires: iso(r.expires),
  seen: !!r.seen,
  ...(r.decided ? { decided: iso(r.decided) } : {}),
});

async function list(d: Drive, p: Person): Promise<CapacityReplies["capacityRequests"]> {
  const manager = p.role !== "member",
    now = d.now();
  // No paths, contact data, payment details or individual usage are involved.
  const [usage, own, pending] = await d.db.batch([
    d.db
      .prepare(
        `SELECT quota_bytes AS current,used_bytes+reserved_bytes AS occupied FROM org_usage WHERE org_id=?1 AND personal=0 AND deleting=0
      AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)`,
      )
      .bind(p.orgId, p.userId),
    d.db
      .prepare("SELECT * FROM files_capacity_request WHERE org_id=?1 AND user_id=?2 AND expires>?3")
      .bind(p.orgId, p.userId, now - 30 * 86400_000),
    d.db
      .prepare(
        `SELECT * FROM files_capacity_request WHERE org_id=?1 AND state='pending' AND expires>?2
      AND user_id<>?3 ORDER BY expires,id LIMIT ?4`,
      )
      .bind(p.orgId, now, p.userId, manager ? pageSize + 1 : 0),
  ]);
  const u = usage?.results[0] as { current: number; occupied: number } | undefined;
  if (!u) throw denied();
  const mine = own?.results[0] as Row | undefined;
  const rows = (pending?.results ?? []) as Row[];
  return {
    manager,
    ceiling,
    ...u,
    requests: rows.slice(0, pageSize).map((r) => present(r, now)),
    more: rows.length > pageSize,
    ...(mine ? { own: present(mine, now) } : {}),
  };
}

async function ask(d: Drive, p: Person, a: Extract<CapacityCommand, { op: "askCapacity" }>) {
  if (p.role !== "member") throw denied();
  if (a.wanted > ceiling || a.wanted <= a.prior) throw new DriveError("invalid", "Choose a higher amount within the workspace ceiling.");
  await throttle(d, p, "files.capacity", 6);
  const now = d.now(),
    id = newId("cpr");
  const [saved] = await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO files_capacity_request(org_id,user_id,id,wanted,prior,reason,created,expires)
      SELECT ?1,?2,?3,?4,?5,?6,?7,?8 FROM org_usage
       WHERE org_id=?1 AND quota_bytes=?5 AND deleting=0 AND personal=0 AND used_bytes+reserved_bytes<=?4
       AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)
      ON CONFLICT(org_id,user_id) DO UPDATE SET id=excluded.id,wanted=excluded.wanted,prior=excluded.prior,reason=excluded.reason,
       state='pending',created=excluded.created,expires=excluded.expires,decided=NULL,seen=0
       WHERE files_capacity_request.state<>'pending' OR files_capacity_request.expires<=?7`,
      )
      .bind(p.orgId, p.userId, id, a.wanted, a.prior, a.reason, now, now + week),
    auditStmt(d, p.orgId, actorOf(p), "capacity.requested", p.orgId, { request: id, prior: a.prior, wanted: a.wanted }, written),
  ]);
  if (!saved?.meta.changes) throw changed();
  return { id };
}

async function decide(d: Drive, p: Person, a: Extract<CapacityCommand, { op: "decideCapacity" }>) {
  if (p.role === "member") throw denied();
  const now = d.now();
  // Match the reviewed price input and actor again inside the transaction.
  // The approval trigger can only raise the stored cap, never the plan
  // ceiling, app budgets, wallet limit or billing hold.
  const state = a.accept ? "approved" : "declined";
  try {
    const [saved] = await d.db.batch([
      d.db
        .prepare(
          `UPDATE files_capacity_request SET state=?1,decided=?2
       WHERE org_id=?3 AND id=?4 AND user_id<>?5 AND state='pending' AND expires>?2 AND wanted=?6 AND prior=?7 AND wanted<=?8
       AND EXISTS(SELECT 1 FROM org_usage WHERE org_id=?3 AND quota_bytes=?7 AND deleting=0 AND personal=0)
       AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?3 AND user_id IN (?5,files_capacity_request.user_id))`,
        )
        .bind(state, now, p.orgId, a.id, p.userId, a.wanted, a.prior, ceiling),
      auditStmt(
        d,
        p.orgId,
        actorOf(p),
        a.accept ? "quota.set" : "capacity.declined",
        p.orgId,
        { request: a.id, prior: a.prior, bytes: a.wanted },
        written,
      ),
    ]);
    if (!saved?.meta.changes) throw changed();
  } catch (e) {
    if (String(e).includes("capacity_changed")) throw changed();
    throw e;
  }
  return { id: a.id };
}

export async function handleCapacity(d: Drive, p: Person, a: CapacityCommand): Promise<CapacityReplies[CapacityCommand["op"]]> {
  if (p.guest || p.personal || !canRead(p) || (a.op !== "capacityRequests" && !canWrite(p))) throw denied();
  await ensureOrg(d, p.orgId, false);
  switch (a.op) {
    case "capacityRequests":
      return list(d, p);
    case "askCapacity":
      return ask(d, p, a);
    case "decideCapacity":
      return decide(d, p, a);
    case "withdrawCapacity": {
      const [saved] = await d.db.batch([
        d.db
          .prepare(
            `UPDATE files_capacity_request SET state='withdrawn',seen=1,decided=?1
          WHERE org_id=?2 AND user_id=?3 AND id=?4 AND state='pending' AND expires>?1`,
          )
          .bind(d.now(), p.orgId, p.userId, a.id),
        auditStmt(d, p.orgId, actorOf(p), "capacity.withdrawn", p.orgId, { request: a.id }, written),
      ]);
      if (!saved?.meta.changes) throw changed();
      return { id: a.id };
    }
    case "readCapacity": {
      const saved = await d.db
        .prepare(
          `UPDATE files_capacity_request SET seen=1
        WHERE org_id=?1 AND user_id=?2 AND id=?3 AND state<>'pending'`,
        )
        .bind(p.orgId, p.userId, a.id)
        .run();
      if (!saved.meta.changes) throw changed();
      return { id: a.id };
    }
  }
}
