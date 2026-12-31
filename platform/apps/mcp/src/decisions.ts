import type { ApprovalObligation, PolicyAction, PolicyDecision } from "@admetos/contracts";
import type { HeldCall, HeldStatus, Waitpoints } from "./waitpoint.js";

/**
 * The gateway's decision log (specs/console.md, "Approvals" and "Decision
 * detail"): one row per call the decision point did not simply allow, so the
 * console can show a workspace's owners and admins what is waiting on a
 * person and why one call was held or refused. Like the meters it only
 * observes: nothing is read on the path of a call, and a write that fails is
 * logged and dropped, never retried into the call.
 *
 * What a row keeps is what Govern and Operate already see (ADR 0026): the
 * caller, the app and tool, what the tool declares, the reasons and
 * obligations, the arguments' hash and the receipt. Never the arguments.
 * Rows are written in one batch after the response, and kept
 * `DECISION_RETENTION_DAYS`.
 */

export const DECISION_RETENTION_DAYS = 90;
/** Rows waiting in memory before new ones are dropped (and said). Non-allow decisions are rare. */
export const DECISION_MAX_PENDING = 1_000;
/** Rows one read returns at most. */
export const DECISION_PAGE_MAX = 200;

export type DecisionKind = "deny" | "require_approval" | "unavailable";

/** One row, as the console reads it. */
export interface DecisionRecord {
  /** The receipt id at the decision point, or `unv_<trace>` when no decision could be had. */
  id: string;
  orgId: string;
  at: string;
  principal: { kind: "person" | "agent"; id: string };
  app: string;
  tool: string;
  action: Pick<PolicyAction, "effect" | "irreversible" | "areas" | "declared"> & { target?: string; environment?: string };
  decision: DecisionKind;
  reasons: { code: string; policy?: string; message?: string }[];
  obligations: { count: number; role?: "admin"; team?: string; approvers: string[] }[];
  argumentsHash: string;
  traceId: string;
  /** The held call's handle, when it was held. */
  handle?: string;
  expiresAt?: string;
  /** Where a held call stands as the gateway last saw it: held, running, ran, failed, ended. */
  status?: HeldStatus;
  /** Why it ended without running: denied, expired, refused, unavailable. */
  endReason?: string;
  endedAt?: string;
}

/** Where rows live. The Worker's is D1 (`d1DecisionStore`). */
export interface DecisionStore {
  insert(rows: DecisionRecord[]): Promise<void>;
  update(rows: { handle: string; status: HeldStatus; endReason?: string; at: string }[]): Promise<void>;
  prune(before: string, limit: number): Promise<void>;
  /** One org's rows, newest first, before `before` (an ISO time), at most `limit`. `waiting`: held calls not yet ended. */
  list(orgId: string, opts: { before?: string; limit: number; waiting?: boolean }): Promise<DecisionRecord[]>;
  /** One row, by receipt id or handle, in this org only. */
  get(orgId: string, id: string): Promise<DecisionRecord | undefined>;
}

type Row = Record<string, unknown>;

const json = <T>(v: unknown, fallback: T): T => {
  try {
    return typeof v === "string" ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};

function fromRow(r: Row): DecisionRecord {
  const s = (k: string) => (typeof r[k] === "string" && r[k] ? (r[k] as string) : undefined);
  return {
    id: String(r.id),
    orgId: String(r.org_id),
    at: String(r.at),
    principal: { kind: r.principal_kind === "person" ? "person" : "agent", id: String(r.principal_id) },
    app: String(r.app),
    tool: String(r.tool),
    action: json(r.action, { effect: "destructive", irreversible: true, areas: [], declared: false }),
    decision: (["deny", "require_approval", "unavailable"].includes(String(r.decision)) ? r.decision : "deny") as DecisionKind,
    reasons: json(r.reasons, []),
    obligations: json(r.obligations, []),
    argumentsHash: String(r.arguments_hash ?? ""),
    traceId: String(r.trace_id ?? ""),
    ...(s("handle") ? { handle: s("handle")! } : {}),
    ...(s("expires_at") ? { expiresAt: s("expires_at")! } : {}),
    ...(s("status") ? { status: s("status") as HeldStatus } : {}),
    ...(s("end_reason") ? { endReason: s("end_reason")! } : {}),
    ...(s("ended_at") ? { endedAt: s("ended_at")! } : {}),
  };
}

const COLUMNS = "id, org_id, at, principal_kind, principal_id, app, tool, action, decision, reasons, obligations, arguments_hash, trace_id, handle, expires_at, status, end_reason, ended_at";

/** The log in D1 (migrations/0002_decisions.sql). */
export function d1DecisionStore(db: D1Database): DecisionStore {
  return {
    async insert(rows) {
      if (!rows.length) return;
      await db.batch(
        rows.map((d) =>
          db
            .prepare(`INSERT OR IGNORE INTO gateway_decisions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(
              d.id,
              d.orgId,
              d.at,
              d.principal.kind,
              d.principal.id,
              d.app,
              d.tool,
              JSON.stringify(d.action),
              d.decision,
              JSON.stringify(d.reasons),
              JSON.stringify(d.obligations),
              d.argumentsHash,
              d.traceId,
              d.handle ?? null,
              d.expiresAt ?? null,
              d.status ?? null,
              d.endReason ?? null,
              d.endedAt ?? null,
            ),
        ),
      );
    },
    async update(rows) {
      if (!rows.length) return;
      await db.batch(
        rows.map((u) =>
          db
            .prepare(
              `UPDATE gateway_decisions SET status = ?, end_reason = COALESCE(?, end_reason), ended_at = CASE WHEN ? IN ('ran', 'failed', 'ended') THEN ? ELSE ended_at END WHERE handle = ?`,
            )
            .bind(u.status, u.endReason ?? null, u.status, u.at, u.handle),
        ),
      );
    },
    async prune(before, limit) {
      await db.prepare(`DELETE FROM gateway_decisions WHERE rowid IN (SELECT rowid FROM gateway_decisions WHERE at < ? LIMIT ?)`).bind(before, limit).run();
    },
    async list(orgId, opts) {
      const limit = Math.min(Math.max(1, Math.trunc(opts.limit) || 1), DECISION_PAGE_MAX);
      const where = ["org_id = ?"];
      const binds: unknown[] = [orgId];
      if (opts.before) {
        where.push("at < ?");
        binds.push(opts.before);
      }
      if (opts.waiting) where.push("handle IS NOT NULL AND status IN ('held', 'running')");
      const res = await db
        .prepare(`SELECT ${COLUMNS} FROM gateway_decisions WHERE ${where.join(" AND ")} ORDER BY at DESC LIMIT ?`)
        .bind(...binds, limit)
        .all<Row>();
      return (res.results ?? []).map(fromRow);
    },
    async get(orgId, id) {
      const r = await db.prepare(`SELECT ${COLUMNS} FROM gateway_decisions WHERE org_id = ? AND (id = ? OR handle = ?) LIMIT 1`).bind(orgId, id, id).first<Row>();
      return r ? fromRow(r) : undefined;
    },
  };
}

/** The same rules in memory, for tests and local runs. */
export function memoryDecisionStore(): DecisionStore & { rows: DecisionRecord[] } {
  const rows: DecisionRecord[] = [];
  return {
    rows,
    async insert(add) {
      for (const d of add) if (!rows.some((r) => r.id === d.id)) rows.push(structuredClone(d));
    },
    async update(ups) {
      for (const u of ups)
        for (const r of rows)
          if (r.handle === u.handle) {
            r.status = u.status;
            if (u.endReason) r.endReason = u.endReason;
            if (u.status === "ran" || u.status === "failed" || u.status === "ended") r.endedAt = u.at;
          }
    },
    async prune(before) {
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.at < before) rows.splice(i, 1);
    },
    async list(orgId, opts) {
      return rows
        .filter((r) => r.orgId === orgId && (!opts.before || r.at < opts.before) && (!opts.waiting || (r.handle && (r.status === "held" || r.status === "running"))))
        .sort((a, b) => (a.at < b.at ? 1 : -1))
        .slice(0, Math.min(opts.limit, DECISION_PAGE_MAX))
        .map((r) => structuredClone(r));
    },
    async get(orgId, id) {
      const r = rows.find((x) => x.orgId === orgId && (x.id === id || x.handle === id));
      return r ? structuredClone(r) : undefined;
    },
  };
}

/** What the gateway knows about a decision when it makes it. */
export interface DecidedCall {
  orgId: string;
  principal: { kind: "person" | "agent"; id: string };
  action: PolicyAction;
  decision: PolicyDecision | undefined;
  traceId: string;
  held?: { handle: string; expiresAt: string };
}

/** The obligations, without the hash they share with the row. */
function obligationsOf(d: PolicyDecision | undefined): DecisionRecord["obligations"] {
  return (d?.obligations ?? [])
    .filter((o): o is ApprovalObligation => o.type === "approval")
    .map((o) => {
      const team = (o as { team?: unknown }).team;
      return { count: o.count, approvers: [...o.approvers], ...(o.role ? { role: o.role } : {}), ...(typeof team === "string" ? { team } : {}) };
    });
}

export function decisionLog(opts: { store: DecisionStore; now?: () => number; log?: (entry: Record<string, unknown>) => void }) {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((entry) => console.log(JSON.stringify(entry)));
  let inserts: DecisionRecord[] = [];
  let updates: { handle: string; status: HeldStatus; endReason?: string; at: string }[] = [];
  let dropped = 0;
  let lastPrune = -Infinity;
  let flushing: Promise<void> | undefined;
  const room = () => inserts.length + updates.length < DECISION_MAX_PENDING || (dropped++, false);

  return {
    /** A call the decision point denied, held, or could not decide. Allowed calls are not logged. */
    decided(c: DecidedCall): void {
      const kind: DecisionKind = c.decision ? (c.decision.decision === "allow" ? "deny" : c.decision.decision) : "unavailable";
      if (c.decision?.decision === "allow" || !room()) return;
      const a = c.action;
      inserts.push({
        id: c.decision?.receipt.id ?? `unv_${c.traceId}_${now()}`,
        orgId: c.orgId,
        at: c.decision?.receipt.at ?? new Date(now()).toISOString(),
        principal: c.principal,
        app: a.app,
        tool: a.tool,
        action: { effect: a.effect, irreversible: a.irreversible, areas: [...a.areas], declared: a.declared, ...(a.target ? { target: a.target } : {}), ...(a.environment ? { environment: a.environment } : {}) },
        decision: kind,
        reasons: (c.decision?.reasons ?? [{ code: "policy.unavailable" }]).map((r) => ({ code: r.code, ...(r.policy ? { policy: r.policy } : {}), ...(r.message ? { message: r.message } : {}) })),
        obligations: obligationsOf(c.decision),
        argumentsHash: a.argumentsHash,
        traceId: c.traceId,
        ...(c.held ? { handle: c.held.handle, expiresAt: c.held.expiresAt, status: "held" as const } : {}),
      });
    },
    /** A held call moved: claimed to run, ran, failed, or ended without running. */
    moved(handle: string, status: HeldStatus, endReason?: string): void {
      if (!room()) return;
      updates.push({ handle, status, at: new Date(now()).toISOString(), ...(endReason ? { endReason } : {}) });
    },
    due(): boolean {
      return !flushing && (inserts.length > 0 || updates.length > 0);
    },
    /** Write what is waiting, inserts first so an update finds its row. Never throws. */
    flush(): Promise<void> {
      flushing ??= (async () => {
        const ins = inserts;
        const ups = updates;
        inserts = [];
        updates = [];
        try {
          await opts.store.insert(ins);
          await opts.store.update(ups);
        } catch (err) {
          log({ event: "mcp.decisions_unavailable", rows: ins.length + ups.length, reason: err instanceof Error ? err.message : String(err) });
        }
        if (dropped) {
          log({ event: "mcp.decisions_dropped", rows: dropped });
          dropped = 0;
        }
        if (now() - lastPrune >= 3_600_000) {
          lastPrune = now();
          await opts.store.prune(new Date(now() - DECISION_RETENTION_DAYS * 86_400_000).toISOString(), 200).catch(() => undefined);
        }
      })().finally(() => {
        flushing = undefined;
      });
      return flushing;
    },
  };
}

export type DecisionLog = ReturnType<typeof decisionLog>;

/**
 * Held calls' moves, told to the log: wraps the waitpoint port, so the
 * gateway's rules stay where they are and every claim and end is seen once,
 * by the caller whose move it was.
 */
export function loggedWaitpoints(inner: Waitpoints, decisions: DecisionLog): Waitpoints {
  return {
    put: (call: HeldCall) => inner.put(call),
    get: (handle) => inner.get(handle),
    claimReport: (handle, now) => inner.claimReport(handle, now),
    acknowledgeReport: (handle, attempt) => inner.acknowledgeReport(handle, attempt),
    async claim(handle, now) {
      const c = await inner.claim(handle, now);
      if (c) decisions.moved(handle, "running");
      return c;
    },
    async release(handle, since) {
      const released = await inner.release(handle, since);
      if (released) decisions.moved(handle, "held");
      return released;
    },
    async finish(handle, from, end) {
      const r = await inner.finish(handle, from, end);
      if (r.finished) decisions.moved(handle, end.status, end.reason);
      return r;
    },
  };
}
