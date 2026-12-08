import { newId, type Guard } from "./wallet.js";

/**
 * What an operator or the reconciler decided about money (ADR 0022), in an
 * append-only table: who, what, which workspace, which record, and ids and
 * amounts as detail. Written in the same batch as the decision, under the same
 * guard, so a decision that did not happen leaves no audit row and one that did
 * always does.
 */

/** The actor the reconciler's decisions are recorded under. */
export const RECONCILER_ACTOR = "system:reconciler";

export type AuditAction = "ledger.reversed" | "x402.reconciled" | "x402.reconcile_failed" | "x402.needs_operator" | "x402.resolved_settled" | "x402.resolved_failed";

export interface AuditRecord {
  actor: string;
  action: AuditAction;
  orgId: string | null;
  target: string;
  detail: Record<string, string | number | null>;
}

export function auditStatement(db: D1Database, rec: AuditRecord, now: number, guard?: Guard): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO audit_log (id, at, actor, action, org_id, target, detail) SELECT ?, ?, ?, ?, ?, ?, ? WHERE 1 = 1${guard ? ` AND ${guard.sql}` : ""}`)
    .bind(newId("aud"), now, rec.actor, rec.action, rec.orgId, rec.target, JSON.stringify(rec.detail), ...(guard?.binds ?? []));
}
