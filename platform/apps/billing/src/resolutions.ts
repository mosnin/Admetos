import type { LedgerEntry, OperatorSettlement } from "@admetos/contracts";
import { createLogger } from "@admetos/sdk/trace";
import { auditStatement } from "./audit.js";
import { readSettlement } from "./reconcile.js";
import { x402CreditStatements } from "./topups.js";
import { constraintOf, fingerprint, newId, readEntry, toEntry, type Guard, type Outcome } from "./wallet.js";

const log = createLogger("billing");

/**
 * An operator's decision on an x402 settlement in `needs_operator` (ADR 0022,
 * update). The reconciler hands a settlement to a person when nothing a
 * machine can ask says what became of it; the person checks the chain and
 * says one of two things:
 *
 * - `settled`, naming the transaction they verified: the intent is credited
 *   exactly once, through the same guarded statements a payer's request and
 *   the reconciler use, and `tx_reference` stays unique, so a transaction
 *   already credited elsewhere is refused.
 * - `failed`: the payment is `failed` and its intent `void`, so neither the
 *   nonce nor the intent can settle again. The payer asks for a new challenge.
 *
 * Idempotent on the caller's key in the settlement's workspace; one decision
 * per settlement; refused for a settlement that is not `needs_operator`.
 * Every decision is one guarded batch with its audit row (operator id, reason).
 */

export type ResolutionInput =
  | { outcome: "settled"; idempotencyKey: string; txReference: string; reason: string; body: unknown }
  | { outcome: "failed"; idempotencyKey: string; reason: string; body: unknown };

export interface ResolutionResult {
  settlement: OperatorSettlement;
  /** The credit, for a settled resolution. */
  entry: LedgerEntry | null;
}

interface PaymentRow {
  nonce: string;
  intent_id: string;
  org_id: string;
  state: OperatorSettlement["state"];
  claim: string;
  payer: string | null;
  facilitator_tx: string | null;
  intent_state: string | null;
  intent_claim: string | null;
  micros: number | null;
  network: string | null;
}

/** Resolve the settlement of payment nonce `nonce`, as `actor` (an operator's user id). */
export async function resolveSettlement(db: D1Database, actor: string, nonce: string, input: ResolutionInput, now: number): Promise<Outcome<ResolutionResult>> {
  const fp = fingerprint(`resolution:${nonce}`, input.body);
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = await db
      .prepare(
        `SELECT p.nonce, p.intent_id, p.org_id, p.state, p.claim, p.payer, p.facilitator_tx,
                i.state AS intent_state, i.claim AS intent_claim, i.micros, i.network
           FROM x402_payments p LEFT JOIN topup_intents i ON i.id = p.intent_id WHERE p.nonce = ?`,
      )
      .bind(nonce)
      .first<PaymentRow>();
    if (!p) return { ok: false, status: 404, error: "not_found", message: "no such settlement" };

    const prior = await db
      .prepare("SELECT fingerprint, nonce FROM settlement_resolutions WHERE org_id = ? AND idem_key = ?")
      .bind(p.org_id, input.idempotencyKey)
      .first<{ fingerprint: string; nonce: string }>();
    if (prior) {
      if (prior.fingerprint !== fp || prior.nonce !== nonce) return { ok: false, status: 409, error: "idempotency_conflict", message: "this idempotency key was used for a different request" };
      return result(db, nonce, 200, true);
    }
    if (p.state !== "needs_operator") {
      return { ok: false, status: 409, error: "not_needs_operator", message: `this settlement is ${p.state}; only one waiting for an operator can be resolved`, detail: { state: p.state } };
    }

    const waiting: Guard = { sql: "EXISTS (SELECT 1 FROM x402_payments WHERE nonce = ? AND claim = ? AND state = 'needs_operator')", binds: [nonce, p.claim] };
    const network = p.network ?? nonce.slice(0, nonce.indexOf(":"));
    let ledgerId: string | null = null;
    let stmts: D1PreparedStatement[];
    if (input.outcome === "settled") {
      // Crediting needs the intent this payment claimed: its amount, and the claim the credit is guarded by.
      if (p.intent_state !== "settling" || p.intent_claim !== p.claim || p.micros === null) {
        return { ok: false, status: 409, error: "intent_mismatch", message: "the top-up no longer matches this payment; refund the payer outside billing and resolve it as failed" };
      }
      if (p.facilitator_tx !== null && p.facilitator_tx !== input.txReference) {
        return { ok: false, status: 409, error: "tx_mismatch", message: "the facilitator reported a different transaction for this payment", detail: { facilitatorTx: p.facilitator_tx } };
      }
      ledgerId = newId("led");
      const guard: Guard = { sql: `${waiting.sql} AND EXISTS (SELECT 1 FROM topup_intents WHERE id = ? AND claim = ? AND state = 'settling')`, binds: [...waiting.binds, p.intent_id, p.claim] };
      stmts = [
        // First, so they read the guard before the credit changes it.
        auditStatement(db, { actor, action: "x402.resolved_settled", orgId: p.org_id, target: nonce, detail: { intentId: p.intent_id, entryId: ledgerId, micros: p.micros, txReference: input.txReference, reason: input.reason, idempotencyKey: input.idempotencyKey } }, now, guard),
        recordResolution(db, p.org_id, input, fp, nonce, input.txReference, ledgerId, actor, now, guard),
        ...x402CreditStatements(
          db,
          { nonce, claim: p.claim, intentId: p.intent_id, orgId: p.org_id, micros: p.micros, network },
          { txReference: input.txReference, payer: p.payer },
          ledgerId,
          now,
          { description: `x402 ${network} (resolved by an operator)`, from: "needs_operator" },
        ),
      ];
    } else {
      stmts = [
        auditStatement(db, { actor, action: "x402.resolved_failed", orgId: p.org_id, target: nonce, detail: { intentId: p.intent_id, reason: input.reason, idempotencyKey: input.idempotencyKey } }, now, waiting),
        recordResolution(db, p.org_id, input, fp, nonce, null, null, actor, now, waiting),
        db
          .prepare("UPDATE x402_payments SET state = 'failed', reason = ?, updated_at = ? WHERE nonce = ? AND claim = ? AND state = 'needs_operator'")
          .bind(`operator: ${input.reason}`.slice(0, 300), now, nonce, p.claim),
        // Closed, never reopened: an open intent, or one this payment still holds, takes no further payment.
        db.prepare("UPDATE topup_intents SET state = 'void' WHERE id = ? AND (state = 'open' OR (state = 'settling' AND claim = ?))").bind(p.intent_id, p.claim),
      ];
    }

    let changed: number;
    try {
      const results = await db.batch(stmts);
      changed = results[0]?.meta.changes ?? 0;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed: settlement_resolutions\./.test(msg)) continue; // a concurrent resolution won; answer what it decided
      if (constraintOf(err) === "unique") return { ok: false, status: 409, error: "payment_replayed", message: "this transaction was already credited for another payment" };
      throw err;
    }
    if (!changed) continue; // the settlement moved under us; read it again
    log.info("x402 settlement resolved", { decision: input.outcome, nonce, intentId: p.intent_id, orgId: p.org_id, ...(ledgerId ? { entryId: ledgerId, micros: p.micros } : {}) });
    return result(db, nonce, 201, false);
  }
  return { ok: false, status: 409, error: "not_needs_operator", message: "this settlement was resolved by another request" };
}

function recordResolution(
  db: D1Database,
  orgId: string,
  input: ResolutionInput,
  fp: string,
  nonce: string,
  txReference: string | null,
  ledgerId: string | null,
  actor: string,
  now: number,
  guard: Guard,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO settlement_resolutions (org_id, idem_key, fingerprint, nonce, outcome, tx_reference, ledger_id, actor, reason, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`,
    )
    .bind(orgId, input.idempotencyKey, fp, nonce, input.outcome, txReference, ledgerId, actor, input.reason, now, ...guard.binds);
}

async function result(db: D1Database, nonce: string, status: 200 | 201, replayed: boolean): Promise<Outcome<ResolutionResult>> {
  const settlement = await readSettlement(db, nonce);
  const res = await db.prepare("SELECT org_id, ledger_id FROM settlement_resolutions WHERE nonce = ?").bind(nonce).first<{ org_id: string; ledger_id: string | null }>();
  if (!settlement || !res) throw new Error(`resolution of ${nonce} points at a missing row`);
  const row = res.ledger_id ? await readEntry(db, res.org_id, res.ledger_id) : null;
  return { ok: true, status, replayed, value: { settlement, entry: row ? toEntry(row) : null } };
}
