import { CREDIT_MICROS, MICROS_PER_CENT, type PaymentRequirements, type LedgerEntry } from "@admetos/contracts";
import type { CardProvider, CardPayment } from "./card.js";
import { checkShape, decodePayment, microsToAtomic, paymentRequired, requirementsFor, PAYMENT_TIMEOUT_SECONDS, type Facilitator, type IntentForChallenge, type X402Config } from "./x402.js";
import { constraintOf, creditStatements, newId, readEntry, toEntry, type Guard, type Outcome, type Principal } from "./wallet.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("billing");

/** An x402 intent stays payable a little longer than the payer has to sign. */
const X402_INTENT_TTL_MS = (PAYMENT_TIMEOUT_SECONDS + 600) * 1000;
/** A card checkout stays open a day. */
const CARD_INTENT_TTL_MS = 24 * 3600 * 1000;
/** A settlement still `pending` after this long is reconciled by the cron (reconcile.ts), never retried blindly. */
export const STALE_PENDING_MS = 10 * 60 * 1000;

interface IntentRow {
  id: string;
  org_id: string;
  method: "x402" | "card";
  credits: number;
  micros: number;
  amount_atomic: string | null;
  network: string | null;
  asset: string | null;
  pay_to: string | null;
  state: "open" | "settling" | "settled" | "void";
  claim: string | null;
  expires_at: number;
}

function forChallenge(r: IntentRow): IntentForChallenge {
  return { id: r.id, orgId: r.org_id, credits: r.credits, micros: r.micros, amountAtomic: r.amount_atomic!, expiresAt: r.expires_at };
}

/** A top-up intent for one workspace's wallet, paid by x402. Returns the 402 body any product can hand an agent. */
export async function createX402Intent(db: D1Database, cfg: X402Config, orgId: string, credits: number, createdBy: string, now: number) {
  const micros = credits * CREDIT_MICROS;
  const intent: IntentForChallenge = { id: newId("tpi"), orgId, credits, micros, amountAtomic: microsToAtomic(micros, cfg), expiresAt: now + X402_INTENT_TTL_MS };
  await db
    .prepare(
      `INSERT INTO topup_intents (id, org_id, method, credits, micros, amount_atomic, network, asset, pay_to, state, created_by, created_at, expires_at)
       VALUES (?, ?, 'x402', ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
    )
    .bind(intent.id, orgId, credits, micros, intent.amountAtomic, cfg.network, cfg.asset, cfg.payTo, createdBy, now, intent.expiresAt)
    .run();
  return paymentRequired(intent, cfg);
}

async function readIntent(db: D1Database, id: string): Promise<IntentRow | null> {
  return db.prepare("SELECT * FROM topup_intents WHERE id = ?").bind(id).first<IntentRow>();
}

/** The requirements an intent was issued under, rebuilt from what was stored (so a config change never alters a challenge already handed out). */
function storedRequirements(r: IntentRow, cfg: X402Config): PaymentRequirements {
  const req = requirementsFor(forChallenge(r), cfg);
  return { ...req, network: r.network!, asset: r.asset!, payTo: r.pay_to! };
}

export type X402Answer =
  | { status: 200; entry: LedgerEntry; paymentResponse: { success: true; transaction: string; network: string; payer: string | null } }
  | { status: 402; body: unknown }
  | { status: 404 | 409 | 503; body: { error: string; message: string } };

/** An intent whose settlement reconciliation closed as failed takes no further payment (ADR 0022). */
const VOID: X402Answer = { status: 409, body: { error: "payment_invalid", message: "this top-up was closed; ask for a new challenge" } };

/** What an unpaid request to an intent's resource answers: the challenge, while it can still be paid. */
export async function challengeFor(db: D1Database, cfg: X402Config, intentId: string, now: number): Promise<X402Answer> {
  const r = await readIntent(db, intentId);
  if (!r || r.method !== "x402") return { status: 404, body: { error: "not_found", message: "no such top-up" } };
  if (r.state === "settled") return { status: 409, body: { error: "payment_replayed", message: "this top-up is already paid" } };
  if (r.state === "void") return VOID;
  if (r.expires_at <= now) return { status: 409, body: { error: "payment_invalid", message: "this top-up expired; ask for a new challenge" } };
  return { status: 402, body: paymentRequired(forChallenge(r), cfg) };
}

/**
 * Settle an `X-PAYMENT` against an intent: check its shape, claim the intent
 * and the payment nonce, have the facilitator settle, then credit the wallet,
 * the payment and the intent in one batch guarded by both claims. A nonce
 * credits at most once, anywhere; a failed attempt frees it for a retry of
 * the same intent; a settled one answers its first result.
 */
export async function settleX402(db: D1Database, cfg: X402Config, facilitator: Facilitator, intentId: string, header: string, now: number): Promise<X402Answer> {
  const r = await readIntent(db, intentId);
  if (!r || r.method !== "x402") return { status: 404, body: { error: "not_found", message: "no such top-up" } };
  const req = storedRequirements(r, cfg);
  const payment = decodePayment(header);
  if (!payment) return { status: 402, body: { ...paymentRequired(forChallenge(r), cfg, "X-PAYMENT is not a valid payment payload"), reason: "payment_invalid" } };
  const shape = checkShape(payment, req, now);
  if (!shape.ok) return { status: 402, body: { ...paymentRequired(forChallenge(r), cfg, shape.reason), reason: "payment_invalid" } };

  // A nonce already used answers before any claim: its own intent replays, any other is refused.
  const seen = await db.prepare("SELECT * FROM x402_payments WHERE nonce = ?").bind(shape.nonce).first<PaymentRow>();
  if (seen && seen.state === "settled") return replayed(db, seen, intentId);
  if (seen && seen.intent_id !== intentId) return { status: 409, body: { error: "payment_replayed", message: "this payment authorization was already used" } };
  if (seen && seen.state === "pending") return { status: 409, body: { error: "payment_in_progress", message: "this payment is being settled" } };
  if (seen && seen.state === "needs_operator") return { status: 409, body: { error: "payment_in_progress", message: "this payment is waiting for an operator to reconcile it" } };

  if (r.state === "settled") return { status: 409, body: { error: "payment_replayed", message: "this top-up is already paid" } };
  if (r.state === "void") return VOID;
  if (r.expires_at <= now) return { status: 409, body: { error: "payment_invalid", message: "this top-up expired; ask for a new challenge" } };

  const claim = newId("clm");
  const intentClaimed = await db
    .prepare("UPDATE topup_intents SET state = 'settling', claim = ? WHERE id = ? AND state = 'open' AND expires_at > ?")
    .bind(claim, intentId, now)
    .run();
  if (!intentClaimed.meta.changes) return { status: 409, body: { error: "payment_in_progress", message: "this top-up is being settled" } };

  let nonceClaimed = false;
  try {
    const res = await db
      .prepare(
        `INSERT INTO x402_payments (nonce, intent_id, org_id, state, claim, facilitator, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)
         ON CONFLICT (nonce) DO UPDATE SET state = 'pending', claim = excluded.claim, reason = NULL, facilitator = excluded.facilitator, facilitator_tx = NULL, reconcile_attempts = 0, updated_at = excluded.updated_at
         WHERE x402_payments.state = 'failed' AND x402_payments.intent_id = excluded.intent_id`,
      )
      .bind(shape.nonce, intentId, r.org_id, claim, facilitator.name, now, now)
      .run();
    nonceClaimed = (res.meta.changes ?? 0) > 0;
  } finally {
    if (!nonceClaimed) await reopen(db, intentId, claim);
  }
  if (!nonceClaimed) return { status: 409, body: { error: "payment_replayed", message: "this payment authorization was already used" } };

  const result = await facilitator.settle(payment, req);
  if (!result.ok) {
    await db.batch([
      db.prepare("UPDATE x402_payments SET state = 'failed', reason = ?, updated_at = ? WHERE nonce = ? AND claim = ?").bind(result.reason.slice(0, 300), now, shape.nonce, claim),
      db.prepare("UPDATE topup_intents SET state = 'open', claim = NULL WHERE id = ? AND claim = ?").bind(intentId, claim),
    ]);
    return { status: 402, body: { ...paymentRequired(forChallenge(r), cfg, `payment failed: ${result.reason}`), reason: "payment_invalid" } };
  }

  // Record what the facilitator answered before crediting, so a credit that fails now can be completed from evidence later (reconcile.ts).
  try {
    await db
      .prepare("UPDATE x402_payments SET facilitator_tx = ?, payer = ?, updated_at = ? WHERE nonce = ? AND claim = ? AND state = 'pending'")
      .bind(result.txReference, result.payer ?? shape.payer, now, shape.nonce, claim)
      .run();
  } catch (err) {
    log.error("could not record the facilitator's settlement before crediting", errorFields(err));
  }

  const ledgerId = newId("led");
  try {
    await db.batch(
      x402CreditStatements(db, { nonce: shape.nonce, claim, intentId, orgId: r.org_id, micros: r.micros, network: req.network }, { txReference: result.txReference, payer: result.payer ?? shape.payer }, ledgerId, now),
    );
  } catch (err) {
    // The money moved but the credit did not commit (a reused transaction reference, or the database refused):
    // leave the payment pending for reconciliation rather than free the nonce for a second settlement.
    log.error("x402 settled but credit failed; left pending for reconciliation", errorFields(constraintOf(err) ?? err));
    return { status: 503, body: { error: "billing_unavailable", message: "the payment settled but could not be credited yet; it will be reconciled" } };
  }
  const row = await readEntry(db, r.org_id, ledgerId);
  if (!row) return { status: 503, body: { error: "billing_unavailable", message: "the payment settled but could not be credited yet; it will be reconciled" } };
  return { status: 200, entry: toEntry(row), paymentResponse: { success: true, transaction: result.txReference, network: req.network, payer: result.payer ?? shape.payer } };
}

/** The settlement a credit completes: one claimed payment nonce and its claimed intent. */
export interface ClaimedSettlement {
  nonce: string;
  claim: string;
  intentId: string;
  orgId: string;
  micros: number;
  network: string;
}

/**
 * The one way an x402 payment credits a wallet, for a payer's request,
 * reconciliation and an operator's resolution alike: the ledger line, the
 * payment marked settled and the intent marked settled, every statement
 * guarded by both claims and the payment's state (`pending`, or
 * `needs_operator` when an operator resolves it). Once either claim is gone
 * the whole batch changes nothing, and `tx_reference` is unique, so a nonce or
 * a transaction credits at most once.
 */
export function x402CreditStatements(
  db: D1Database,
  s: ClaimedSettlement,
  settled: { txReference: string; payer: string | null },
  ledgerId: string,
  now: number,
  opts: { description?: string; from?: "pending" | "needs_operator" } = {},
): D1PreparedStatement[] {
  const from = opts.from ?? "pending";
  const guard: Guard = {
    sql: "EXISTS (SELECT 1 FROM x402_payments WHERE nonce = ? AND claim = ? AND state = ?) AND EXISTS (SELECT 1 FROM topup_intents WHERE id = ? AND claim = ? AND state = 'settling')",
    binds: [s.nonce, s.claim, from, s.intentId, s.claim],
  };
  return [
    ...creditStatements(db, { id: ledgerId, orgId: s.orgId, kind: "topup", amount: s.micros, description: opts.description ?? `x402 ${s.network}`, ref: s.intentId }, now, guard),
    db
      .prepare("UPDATE x402_payments SET state = 'settled', payer = ?, tx_reference = ?, ledger_id = ?, updated_at = ? WHERE nonce = ? AND claim = ? AND state = ?")
      .bind(settled.payer, settled.txReference, ledgerId, now, s.nonce, s.claim, from),
    db.prepare("UPDATE topup_intents SET state = 'settled', settled_at = ? WHERE id = ? AND claim = ? AND state = 'settling'").bind(now, s.intentId, s.claim),
  ];
}

interface PaymentRow {
  nonce: string;
  intent_id: string;
  org_id: string;
  state: "pending" | "settled" | "failed" | "needs_operator";
  payer: string | null;
  tx_reference: string | null;
  ledger_id: string | null;
}

async function replayed(db: D1Database, p: PaymentRow, intentId: string): Promise<X402Answer> {
  if (p.intent_id !== intentId || !p.ledger_id) return { status: 409, body: { error: "payment_replayed", message: "this payment authorization was already used" } };
  const row = await readEntry(db, p.org_id, p.ledger_id);
  return { status: 200, entry: toEntry(row!), paymentResponse: { success: true, transaction: p.tx_reference!, network: p.nonce.split(":")[0]!, payer: p.payer } };
}

async function reopen(db: D1Database, intentId: string, claim: string) {
  await db.prepare("UPDATE topup_intents SET state = 'open', claim = NULL WHERE id = ? AND claim = ?").bind(intentId, claim).run();
}

// ---- card ------------------------------------------------------------------

export async function startCardTopup(
  db: D1Database,
  card: CardProvider,
  orgId: string,
  input: { credits: number; successUrl: string; cancelUrl: string },
  createdBy: string,
  now: number,
): Promise<{ intentId: string; checkoutUrl: string }> {
  const id = newId("tpi");
  const micros = input.credits * CREDIT_MICROS;
  await db
    .prepare(
      `INSERT INTO topup_intents (id, org_id, method, credits, micros, state, created_by, created_at, expires_at)
       VALUES (?, ?, 'card', ?, ?, 'open', ?, ?, ?)`,
    )
    .bind(id, orgId, input.credits, micros, createdBy, now, now + CARD_INTENT_TTL_MS)
    .run();
  const checkout = await card.createCheckout({ intentId: id, orgId, credits: input.credits, amountCents: micros / MICROS_PER_CENT, successUrl: input.successUrl, cancelUrl: input.cancelUrl });
  return { intentId: id, checkoutUrl: checkout.url };
}

export type CardAnswer = { credited: true; entry: LedgerEntry; replayed: boolean } | { credited: false; reason: string };

/**
 * Credit a paid checkout. The provider's payment reference is unique, so a
 * redelivered webhook is a no-op that answers the first credit. The amount
 * and currency must match the intent: the wallet credits what the intent
 * says, and only once the provider reports exactly that was paid. A checkout
 * paid after its intent's window still credits: the money moved.
 */
export async function creditCardPayment(db: D1Database, provider: string, payment: CardPayment, now: number): Promise<CardAnswer> {
  const prior = await db.prepare("SELECT org_id, ledger_id FROM card_payments WHERE provider_ref = ?").bind(payment.providerRef).first<{ org_id: string; ledger_id: string }>();
  if (prior) {
    const row = await readEntry(db, prior.org_id, prior.ledger_id);
    return { credited: true, entry: toEntry(row!), replayed: true };
  }
  const r = await readIntent(db, payment.intentId);
  if (!r || r.method !== "card") return { credited: false, reason: "unknown intent" };
  if (payment.currency !== "USD" || payment.amountCents * MICROS_PER_CENT !== r.micros) return { credited: false, reason: "amount does not match the intent" };
  if (r.state === "settled") return { credited: false, reason: "intent already settled by another payment" };

  const ledgerId = newId("led");
  const guard: Guard = { sql: "EXISTS (SELECT 1 FROM topup_intents WHERE id = ? AND state = 'open')", binds: [r.id] };
  try {
    const results = await db.batch([
      db
        .prepare("INSERT INTO card_payments (provider_ref, provider, intent_id, org_id, amount_cents, ledger_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE " + guard.sql)
        .bind(payment.providerRef, provider, r.id, r.org_id, payment.amountCents, ledgerId, now, ...guard.binds),
      ...creditStatements(db, { id: ledgerId, orgId: r.org_id, kind: "topup", amount: r.micros, description: `card ${provider}`, ref: r.id }, now, guard),
      db.prepare("UPDATE topup_intents SET state = 'settled', settled_at = ? WHERE id = ? AND state = 'open'").bind(now, r.id),
    ]);
    if (!(results[results.length - 1]?.meta.changes ?? 0)) return { credited: false, reason: "intent already settled" };
  } catch (err) {
    if (constraintOf(err) === "unique") return creditCardPayment(db, provider, payment, now); // a concurrent delivery won
    throw err;
  }
  const row = await readEntry(db, r.org_id, ledgerId);
  return { credited: true, entry: toEntry(row!), replayed: false };
}

// ---- imports ---------------------------------------------------------------

/**
 * Move a product's legacy wallet into the platform ledger, once (ADR 0017).
 * Unique on (app, legacy wallet id) across every workspace, so the same
 * legacy balance can never land twice, in this workspace or another.
 */
export async function importLegacy(
  db: D1Database,
  p: Principal,
  input: { idempotencyKey: string; legacyWalletId: string; micros: number; description?: string | undefined },
  now: number,
): Promise<Outcome<LedgerEntry>> {
  const existing = await db
    .prepare("SELECT org_id, ledger_id FROM imports WHERE app = ? AND legacy_wallet_id = ?")
    .bind(p.app, input.legacyWalletId)
    .first<{ org_id: string; ledger_id: string }>();
  if (existing) {
    if (existing.org_id !== p.orgId) return { ok: false, status: 409, error: "idempotency_conflict", message: "this legacy wallet was imported into another workspace" };
    const row = await readEntry(db, p.orgId, existing.ledger_id);
    if (row!.amount_micros !== input.micros) return { ok: false, status: 409, error: "idempotency_conflict", message: "this legacy wallet was imported with a different balance" };
    return { ok: true, status: 200, value: toEntry(row!), replayed: true };
  }
  const ledgerId = newId("led");
  try {
    await db.batch([
      db.prepare("INSERT INTO imports (org_id, app, legacy_wallet_id, ledger_id, created_at) VALUES (?, ?, ?, ?, ?)").bind(p.orgId, p.app, input.legacyWalletId, ledgerId, now),
      ...creditStatements(db, { id: ledgerId, orgId: p.orgId, kind: "import", amount: input.micros, app: p.app, description: input.description ?? `imported from ${p.app}`, ref: input.legacyWalletId }, now),
    ]);
  } catch (err) {
    if (constraintOf(err) === "unique") return importLegacy(db, p, input, now);
    throw err;
  }
  const row = await readEntry(db, p.orgId, ledgerId);
  return { ok: true, status: 201, value: toEntry(row!), replayed: false };
}

/** Unpaid intents a day past expiry are deleted: every 402 mints one, and an unpaid one records nothing about money. */
export async function pruneIntents(db: D1Database, now: number): Promise<number> {
  const r = await db.prepare("DELETE FROM topup_intents WHERE state = 'open' AND expires_at < ?").bind(now - 24 * 3600 * 1000).run();
  return r.meta.changes ?? 0;
}
