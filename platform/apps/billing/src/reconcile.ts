import type { OperatorSettlement, SettlementState } from "@admetos/contracts";
import { createLogger, errorFields, inTrace, outboundTraceparent } from "@admetos/sdk/trace";
import { auditStatement, RECONCILER_ACTOR } from "./audit.js";
import { STALE_PENDING_MS, x402CreditStatements, type ClaimedSettlement } from "./topups.js";
import { constraintOf, newId, type Guard } from "./wallet.js";
import type { Facilitator, SettlementStatus } from "./x402.js";

const log = createLogger("billing");

/**
 * Reconciliation of x402 settlements left `pending` (ADR 0022).
 *
 * A payment is `pending` from the moment its nonce is claimed until it is
 * credited or refused. One still pending after `STALE_PENDING_MS` was
 * interrupted: the facilitator may or may not have moved the money. The cron
 * decides each one from evidence, never by retrying the settlement:
 *
 * - The facilitator reported a settlement (`facilitator_tx`, written before
 *   the credit) or, asked now, says it settled: credit it, exactly once,
 *   through the same guarded statements a payer's request uses.
 * - Asked now, it says the settlement failed or it has no record of it: the
 *   payment is `failed` and its intent `void`, so neither the nonce nor the
 *   intent can settle again. Nothing is freed.
 * - It cannot be asked (the x402 facilitator protocol has no status call), it
 *   is not the facilitator that took the payment, the intent no longer
 *   matches, or it stays unreachable: `needs_operator`, listed at
 *   `GET /v1/operator/settlements`. The nonce stays taken.
 *
 * Every decision is one guarded batch with its audit row and one log line.
 */

/** Settlements looked at per run: bounded, so a run stays short whatever is stuck. */
export const RECONCILE_BATCH = 20;
/** How long one status lookup may take. */
export const LOOKUP_TIMEOUT_MS = 5_000;
/** Runs a settlement may wait for an unreachable facilitator before a person is asked. One run per `STALE_PENDING_MS`. */
export const MAX_RECONCILE_ATTEMPTS = 6;

export type Decision = "credited" | "failed" | "needs_operator" | "deferred" | "skipped";

interface StaleRow {
  nonce: string;
  intent_id: string;
  org_id: string;
  claim: string;
  payer: string | null;
  facilitator: string;
  facilitator_tx: string | null;
  reconcile_attempts: number;
  intent_state: string | null;
  intent_claim: string | null;
  micros: number | null;
  network: string | null;
}

export interface ReconcileOptions {
  limit?: number;
  lookupTimeoutMs?: number;
}

/** Decide every stale pending settlement in one bounded batch, oldest first. Returns how many of each decision. */
export async function reconcileStale(db: D1Database, facilitator: Facilitator | null, now: number, opts: ReconcileOptions = {}): Promise<Record<Decision, number>> {
  const { results } = await db
    .prepare(
      `SELECT p.nonce, p.intent_id, p.org_id, p.claim, p.payer, p.facilitator, p.facilitator_tx, p.reconcile_attempts,
              i.state AS intent_state, i.claim AS intent_claim, i.micros, i.network
         FROM x402_payments p LEFT JOIN topup_intents i ON i.id = p.intent_id
        WHERE p.state = 'pending' AND p.updated_at <= ?
        ORDER BY p.updated_at LIMIT ?`,
    )
    .bind(now - STALE_PENDING_MS, opts.limit ?? RECONCILE_BATCH)
    .all<StaleRow>();
  const counts: Record<Decision, number> = { credited: 0, failed: 0, needs_operator: 0, deferred: 0, skipped: 0 };
  for (const row of results) {
    // A span per settlement, so its lookup and its decision share one trace.
    const decision = await inTrace(
      "billing",
      async () => {
        try {
          return await reconcileOne(db, facilitator, row, now, opts.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS);
        } catch (err) {
          log.error("x402 reconciliation failed; will retry", { nonce: row.nonce, intentId: row.intent_id, orgId: row.org_id, ...errorFields(err) });
          return "deferred" as const;
        }
      },
      outboundTraceparent(),
      { name: "billing.reconcile", attributes: { "admetos.org": row.org_id } },
    );
    counts[decision]++;
  }
  return counts;
}

async function reconcileOne(db: D1Database, facilitator: Facilitator | null, row: StaleRow, now: number, timeoutMs: number): Promise<Decision> {
  const pending: Guard = { sql: "EXISTS (SELECT 1 FROM x402_payments WHERE nonce = ? AND claim = ? AND state = 'pending')", binds: [row.nonce, row.claim] };
  const network = row.network ?? row.nonce.slice(0, row.nonce.indexOf(":"));

  // The intent must still be the one this payment claimed. Anything else is not for a machine to guess at.
  if (row.intent_state !== "settling" || row.intent_claim !== row.claim || row.micros === null) {
    return needsOperator(db, row, pending, "the top-up no longer matches this payment", now);
  }

  let status: SettlementStatus;
  if (row.facilitator_tx) {
    status = { state: "settled", txReference: row.facilitator_tx, payer: row.payer };
  } else if (!facilitator?.status) {
    return needsOperator(db, row, pending, "the facilitator cannot be asked what became of a settlement", now);
  } else if (facilitator.name !== row.facilitator) {
    return needsOperator(db, row, pending, "the payment was taken by another facilitator", now);
  } else {
    const ask = facilitator.status.bind(facilitator);
    try {
      status = await withDeadline((signal) => ask({ nonce: row.nonce, network, payer: row.payer, intentId: row.intent_id }, signal), timeoutMs);
    } catch (err) {
      return defer(db, row, pending, `the facilitator could not be reached: ${err instanceof Error ? err.message : "error"}`, now);
    }
  }

  if (status.state === "settled") {
    const s: ClaimedSettlement = { nonce: row.nonce, claim: row.claim, intentId: row.intent_id, orgId: row.org_id, micros: row.micros, network };
    const ledgerId = newId("led");
    let changed: number;
    try {
      const results = await db.batch([
        // First, so it reads the guard before the credit changes it.
        auditStatement(db, { actor: RECONCILER_ACTOR, action: "x402.reconciled", orgId: row.org_id, target: row.nonce, detail: { intentId: row.intent_id, entryId: ledgerId, micros: row.micros, txReference: status.txReference } }, now, {
          sql: `${pending.sql} AND EXISTS (SELECT 1 FROM topup_intents WHERE id = ? AND claim = ? AND state = 'settling')`,
          binds: [...pending.binds, row.intent_id, row.claim],
        }),
        ...x402CreditStatements(db, s, { txReference: status.txReference, payer: status.payer ?? row.payer }, ledgerId, now, { description: `x402 ${network} (reconciled)` }),
      ]);
      changed = results[0]?.meta.changes ?? 0;
    } catch (err) {
      if (constraintOf(err) === "unique") return needsOperator(db, row, pending, "the reported transaction was already credited for another payment", now);
      return defer(db, row, pending, `the credit did not commit: ${err instanceof Error ? err.message : "error"}`, now);
    }
    if (!changed) return skipped(row);
    log.info("x402 reconciliation", { decision: "credited", nonce: row.nonce, intentId: row.intent_id, orgId: row.org_id, entryId: ledgerId, micros: row.micros });
    return "credited";
  }

  const reason = status.state === "failed" ? `the facilitator reports the settlement failed: ${status.reason}` : "the facilitator has no record of the settlement";
  const results = await db.batch([
    auditStatement(db, { actor: RECONCILER_ACTOR, action: "x402.reconcile_failed", orgId: row.org_id, target: row.nonce, detail: { intentId: row.intent_id, answer: status.state } }, now, pending),
    db.prepare("UPDATE x402_payments SET state = 'failed', reason = ?, updated_at = ? WHERE nonce = ? AND claim = ? AND state = 'pending'").bind(reason.slice(0, 300), now, row.nonce, row.claim),
    // The intent is closed, not reopened: neither it nor the nonce can settle again.
    db.prepare("UPDATE topup_intents SET state = 'void' WHERE id = ? AND claim = ? AND state = 'settling'").bind(row.intent_id, row.claim),
  ]);
  if (!(results[0]?.meta.changes ?? 0)) return skipped(row);
  log.info("x402 reconciliation", { decision: "failed", nonce: row.nonce, intentId: row.intent_id, orgId: row.org_id, reason });
  return "failed";
}

async function needsOperator(db: D1Database, row: StaleRow, pending: Guard, reason: string, now: number): Promise<Decision> {
  const results = await db.batch([
    auditStatement(db, { actor: RECONCILER_ACTOR, action: "x402.needs_operator", orgId: row.org_id, target: row.nonce, detail: { intentId: row.intent_id, reason } }, now, pending),
    db.prepare("UPDATE x402_payments SET state = 'needs_operator', reason = ?, updated_at = ? WHERE nonce = ? AND claim = ? AND state = 'pending'").bind(reason.slice(0, 300), now, row.nonce, row.claim),
  ]);
  if (!(results[0]?.meta.changes ?? 0)) return skipped(row);
  log.warn("x402 reconciliation", { decision: "needs_operator", nonce: row.nonce, intentId: row.intent_id, orgId: row.org_id, reason });
  return "needs_operator";
}

/** Try again next run, after `STALE_PENDING_MS`; past `MAX_RECONCILE_ATTEMPTS` a person decides. */
async function defer(db: D1Database, row: StaleRow, pending: Guard, reason: string, now: number): Promise<Decision> {
  if (row.reconcile_attempts + 1 >= MAX_RECONCILE_ATTEMPTS) return needsOperator(db, row, pending, `${reason} (${MAX_RECONCILE_ATTEMPTS} attempts)`, now);
  const r = await db
    .prepare("UPDATE x402_payments SET reconcile_attempts = reconcile_attempts + 1, updated_at = ? WHERE nonce = ? AND claim = ? AND state = 'pending'")
    .bind(now, row.nonce, row.claim)
    .run();
  if (!(r.meta.changes ?? 0)) return skipped(row);
  log.warn("x402 reconciliation", { decision: "deferred", nonce: row.nonce, intentId: row.intent_id, orgId: row.org_id, attempt: row.reconcile_attempts + 1, reason });
  return "deferred";
}

/** Another run, or the payer's own request, decided it first. */
function skipped(row: StaleRow): Decision {
  log.info("x402 reconciliation", { decision: "skipped", nonce: row.nonce, intentId: row.intent_id, orgId: row.org_id });
  return "skipped";
}

/** `f` with an abort signal and a hard deadline: whatever `f` does with the signal, the answer is waited for at most `ms`. */
async function withDeadline<T>(f: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new Error(`no answer within ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([f(ctrl.signal), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// ---- operator view ---------------------------------------------------------

interface SettlementRow {
  nonce: string;
  intent_id: string;
  org_id: string;
  state: SettlementState;
  micros: number | null;
  facilitator: string;
  facilitator_tx: string | null;
  payer: string | null;
  reason: string | null;
  reconcile_attempts: number;
  created_at: number;
  updated_at: number;
}

/**
 * Settlements that need a person, across every workspace (operators only):
 * `needs_operator`, or with `state: "pending"` those still pending past the
 * stale threshold. Oldest first; `after` is the last nonce of the previous page.
 */
export async function listSettlements(
  db: D1Database,
  state: "needs_operator" | "pending",
  now: number,
  limit: number,
  after?: string,
): Promise<{ settlements: OperatorSettlement[]; next: string | null } | null> {
  let cursor: { created_at: number; nonce: string } | null = null;
  if (after) {
    cursor = await db.prepare("SELECT created_at, nonce FROM x402_payments WHERE nonce = ?").bind(after).first<{ created_at: number; nonce: string }>();
    if (!cursor) return null;
  }
  const staleBefore = state === "pending" ? now - STALE_PENDING_MS : Number.MAX_SAFE_INTEGER;
  const { results } = await db
    .prepare(
      `SELECT p.nonce, p.intent_id, p.org_id, p.state, i.micros, p.facilitator, p.facilitator_tx, p.payer, p.reason,
              p.reconcile_attempts, p.created_at, p.updated_at
         FROM x402_payments p LEFT JOIN topup_intents i ON i.id = p.intent_id
        WHERE p.state = ? AND p.updated_at <= ? AND (p.created_at > ? OR (p.created_at = ? AND p.nonce > ?))
        ORDER BY p.created_at, p.nonce LIMIT ?`,
    )
    .bind(state, staleBefore, cursor?.created_at ?? -1, cursor?.created_at ?? -1, cursor?.nonce ?? "", limit)
    .all<SettlementRow>();
  return { settlements: results.map(toSettlement), next: results.length === limit ? results[results.length - 1]!.nonce : null };
}

/** One settlement as an operator sees it, whatever its state. */
export async function readSettlement(db: D1Database, nonce: string): Promise<OperatorSettlement | null> {
  const r = await db
    .prepare(
      `SELECT p.nonce, p.intent_id, p.org_id, p.state, i.micros, p.facilitator, p.facilitator_tx, p.payer, p.reason,
              p.reconcile_attempts, p.created_at, p.updated_at
         FROM x402_payments p LEFT JOIN topup_intents i ON i.id = p.intent_id WHERE p.nonce = ?`,
    )
    .bind(nonce)
    .first<SettlementRow>();
  return r ? toSettlement(r) : null;
}

function toSettlement(r: SettlementRow): OperatorSettlement {
  return {
    nonce: r.nonce,
    intentId: r.intent_id,
    orgId: r.org_id,
    state: r.state,
    micros: r.micros ?? 0,
    facilitator: r.facilitator,
    facilitatorTx: r.facilitator_tx,
    payer: r.payer,
    reason: r.reason,
    reconcileAttempts: r.reconcile_attempts,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}
