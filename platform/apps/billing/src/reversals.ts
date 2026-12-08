import type { LedgerEntry } from "@admetos/contracts";
import { auditStatement } from "./audit.js";
import { appendLine, constraintOf, counterRestore, fingerprint, moveWallet, newId, readEntry, toEntry, windowOpen, type Outcome } from "./wallet.js";

/**
 * Reversals (ADR 0022): giving back all or part of one ledger line as a new
 * line of kind `reversal`, never by touching the line itself. A charge
 * (`usage`, `capture`) is returned to the wallet; a credit (`topup`,
 * `import`) is taken back, once the money has gone back to the payer outside
 * billing (a card refund, a chargeback, an import made in error). Holds and
 * releases move no money, and a reversal is not itself reversed: a mistaken
 * reversal is corrected by a charge or a top-up like any other.
 *
 * Exactly once per (workspace, idempotency key); never more in total than
 * the line moved, which the `reversal_limit` CHECK guards against racing
 * requests; never an overdraft, which `wallet_funds` guards.
 *
 * Budgets (ADR 0022, update): a reversal of a charge gives the amount back to
 * the budgets the charge counted against, in the windows it counted in, while
 * those windows are still open (today, this month, or `total`). A closed
 * window is history Govern already acted on and is left as it was. A charge's
 * budgets are the ones it recorded (`charge_counters` for usage, the hold's
 * `counters` for a capture); a charge that recorded none restores nothing. A
 * reversal of a credit changes no budget: budgets cap spending, not funding.
 */

/** The sign a reversal of each kind carries: a charge comes back (+), a credit goes out (-). */
const REVERSIBLE: Partial<Record<LedgerEntry["kind"], 1 | -1>> = { usage: 1, capture: 1, topup: -1, import: -1 };

export interface ReversalInput {
  idempotencyKey: string;
  micros: number;
  reason: string;
  /** The parsed body, fingerprinted for the idempotency check. */
  body: unknown;
}

export interface ReversalResult {
  entry: LedgerEntry;
  /** What has been given back of the original line, this reversal included, and what is left. */
  reversedMicros: number;
  remainingMicros: number;
}

interface OriginalRow {
  id: string;
  org_id: string;
  kind: LedgerEntry["kind"];
  amount_micros: number;
  app: string | null;
  agent_id: string | null;
  hold_id: string | null;
  meter: string | null;
}

/** Reverse part or all of ledger line `entryId`, as `actor` (an operator's user id). */
export async function reverseEntry(db: D1Database, actor: string, entryId: string, input: ReversalInput, now: number): Promise<Outcome<ReversalResult>> {
  const original = await db.prepare("SELECT id, org_id, kind, amount_micros, app, agent_id, hold_id, meter FROM ledger WHERE id = ?").bind(entryId).first<OriginalRow>();
  if (!original) return { ok: false, status: 404, error: "not_found", message: "no such ledger line" };
  const orgId = original.org_id;
  const fp = fingerprint(`reversal:${entryId}`, input.body);

  for (let attempt = 0; attempt < 2; attempt++) {
    const prior = await db.prepare("SELECT fingerprint, ledger_id FROM reversals WHERE org_id = ? AND idem_key = ?").bind(orgId, input.idempotencyKey).first<{ fingerprint: string; ledger_id: string }>();
    if (prior) {
      if (prior.fingerprint !== fp) return { ok: false, status: 409, error: "idempotency_conflict", message: "this idempotency key was used for a different request" };
      return result(db, orgId, entryId, prior.ledger_id, 200, true);
    }

    const sign = REVERSIBLE[original.kind];
    if (!sign || original.amount_micros === 0) return { ok: false, status: 409, error: "not_reversible", message: `a ${original.kind} line moves no money that can be given back` };
    const limit = Math.abs(original.amount_micros);
    const done = await reversedSoFar(db, entryId);
    if (done + input.micros > limit) {
      return { ok: false, status: 409, error: "over_reversal", message: "this would give back more than the line moved", detail: { remainingMicros: limit - done } };
    }

    const ledgerId = newId("led");
    const delta = sign * input.micros;
    const restore = sign === 1 ? (await chargedCounters(db, original)).filter(([, ws]) => windowOpen(ws, now)) : [];
    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO reversal_limits (entry_id, org_id, limit_micros, reversed_micros) VALUES (?, ?, ?, ?)
             ON CONFLICT (entry_id) DO UPDATE SET reversed_micros = reversed_micros + excluded.reversed_micros`,
          )
          .bind(entryId, orgId, limit, input.micros),
        db
          .prepare("INSERT INTO reversals (org_id, idem_key, fingerprint, entry_id, ledger_id, amount_micros, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(orgId, input.idempotencyKey, fp, entryId, ledgerId, input.micros, actor, now),
        moveWallet(db, orgId, delta, 0, now),
        ...restore.map(([budgetId, ws]) => counterRestore(db, budgetId, ws, input.micros)),
        ...appendLine(
          db,
          { id: ledgerId, orgId, kind: "reversal", amount: delta, held: 0, app: original.app, agentId: original.agent_id, holdId: original.hold_id, meter: original.meter, description: input.reason, ref: entryId },
          now,
        ),
        auditStatement(db, { actor, action: "ledger.reversed", orgId, target: entryId, detail: { entryId: ledgerId, kind: original.kind, micros: delta, idempotencyKey: input.idempotencyKey, budgetsRestored: restore.length } }, now),
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed: reversals\./.test(msg)) continue; // a concurrent twin won; answer its result
      if (msg.includes("reversal_limit")) {
        return { ok: false, status: 409, error: "over_reversal", message: "this would give back more than the line moved", detail: { remainingMicros: limit - (await reversedSoFar(db, entryId)) } };
      }
      if (constraintOf(err) === "funds") return { ok: false, status: 409, error: "insufficient_funds", message: "the wallet no longer has this much available to take back" };
      throw err;
    }
    return result(db, orgId, entryId, ledgerId, 201, false);
  }
  return { ok: false, status: 409, error: "idempotency_conflict", message: "this reversal kept racing another; retry" };
}

/** The [budget id, window] pairs a charge counted against, as it recorded them. Empty when it recorded none. */
async function chargedCounters(db: D1Database, original: OriginalRow): Promise<[string, string][]> {
  const row =
    original.kind === "capture" && original.hold_id
      ? await db.prepare("SELECT counters FROM holds WHERE id = ? AND org_id = ?").bind(original.hold_id, original.org_id).first<{ counters: string }>()
      : await db.prepare("SELECT counters FROM charge_counters WHERE ledger_id = ? AND org_id = ?").bind(original.id, original.org_id).first<{ counters: string }>();
  return row ? (JSON.parse(row.counters) as [string, string][]) : [];
}

async function reversedSoFar(db: D1Database, entryId: string): Promise<number> {
  const row = await db.prepare("SELECT limit_micros, reversed_micros FROM reversal_limits WHERE entry_id = ?").bind(entryId).first<{ reversed_micros: number }>();
  return row?.reversed_micros ?? 0;
}

async function result(db: D1Database, orgId: string, entryId: string, ledgerId: string, status: 200 | 201, replayed: boolean): Promise<Outcome<ReversalResult>> {
  const row = await readEntry(db, orgId, ledgerId);
  if (!row) throw new Error(`reversal points at a missing ledger line ${ledgerId}`);
  const lim = await db.prepare("SELECT limit_micros, reversed_micros FROM reversal_limits WHERE entry_id = ?").bind(entryId).first<{ limit_micros: number; reversed_micros: number }>();
  return { ok: true, status, replayed, value: { entry: toEntry(row), reversedMicros: lim!.reversed_micros, remainingMicros: lim!.limit_micros - lim!.reversed_micros } };
}
