import * as z from "zod";
import { AgentId, Slug } from "./ids.js";
import type { Scope } from "./scopes.js";

/**
 * One wallet per workspace (ADR 0017, specs/billing.md).
 *
 * Every product bills one org wallet through the platform's billing service
 * instead of carrying its own balance. Money is integer micro-dollars (one
 * millionth of a US dollar) everywhere it is stored: USDC has six decimals, so
 * one atomic USDC unit is exactly one micro-dollar; a card's cent is exactly
 * 10,000; every legacy product balance (Operate credits, Scalar credits,
 * Swarms cents, Marketer's four-decimal dollars) converts without rounding.
 * Credits are the unit products meter in and people read: one credit is a
 * tenth of a cent, the finest price any product charges today. No float ever
 * touches an amount.
 */

/** The billing service's access-token audience (RFC 8707 resource). Four segments, so no app audience can equal it. */
export const BILLING_AUDIENCE = "urn:admetos:billing";

/** The one currency of a wallet. Stablecoin top-ups are accepted only for assets pegged to it. */
export const BILLING_CURRENCY = "USD";
export const MICROS_PER_USD = 1_000_000;
/** Micro-dollars in one credit: $0.001. */
export const CREDIT_MICROS = 1_000;
export const MICROS_PER_CENT = 10_000;

/** The billing service's manifest id: its event namespace (`com.admetos.billing.*`) and its first-party client at Accounts. */
export const BILLING_APP = "billing";

/**
 * The scopes a billing token may carry: the routes that need them and nothing
 * else. `wallet:govern` sets budgets (Govern's backend); `org:admin` lets an
 * owner or admin set budgets and buy credits by card.
 */
export const BILLING_SCOPES = ["wallet:read", "wallet:charge", "wallet:govern", "org:admin"] as const satisfies readonly Scope[];

/** Whether scopes an app requests need the billing service: any wallet scope (not `org:admin` alone). */
export function needsBillingAudience(scopes: readonly string[]): boolean {
  return scopes.some((s) => s === "wallet:read" || s === "wallet:charge" || s === "wallet:govern");
}

/** The only app whose machine token may set budgets: Govern owns agent policy (ADR 0003, 0016). */
export const BUDGET_AUTHORITY_APP = "govern";

// ---- amounts ---------------------------------------------------------------

const MAX_MICROS = 1_000_000_000_000_000; // $1bn: far below 2^53, so sums stay exact
export const Micros = z.number().int().nonnegative().max(MAX_MICROS);
export const PositiveMicros = z.number().int().positive().max(MAX_MICROS);
export const PositiveCredits = z.number().int().positive().max(MAX_MICROS / CREDIT_MICROS);

export function creditsToMicros(credits: number): number {
  if (!Number.isSafeInteger(credits) || credits < 0) throw new Error("credits must be a non-negative integer");
  return credits * CREDIT_MICROS;
}

/** Whole credits in an amount (floor). A sub-credit remainder stays in the ledger as money, never dropped. */
export function microsToCredits(micros: number): number {
  return Math.floor(micros / CREDIT_MICROS);
}

export function centsToMicros(cents: number): number {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("cents must be a non-negative integer");
  return cents * MICROS_PER_CENT;
}

/** An exact decimal dollar string ("12.3456") to micro-dollars. More than six decimals is refused, never rounded. */
export function usdDecimalToMicros(value: string): number {
  const m = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,6}))?$/.exec(value.trim());
  if (!m) throw new Error(`not an exact dollar amount with at most six decimals: ${value}`);
  return Number(m[1]) * MICROS_PER_USD + Number((m[2] ?? "").padEnd(6, "0"));
}

/** "$12.3456" for display. */
export function formatUsd(micros: number): string {
  const sign = micros < 0 ? "-" : "";
  const abs = Math.abs(micros);
  const whole = Math.floor(abs / MICROS_PER_USD);
  const frac = String(abs % MICROS_PER_USD).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${sign}$${whole}.${frac}`;
}

/** An amount a product sends: whole credits, or micro-dollars for a product that prices finer. Exactly one. */
export const Amount = z
  .object({ credits: PositiveCredits.optional(), micros: PositiveMicros.optional() })
  .refine((a) => (a.credits === undefined) !== (a.micros === undefined), "give exactly one of credits or micros");
export type Amount = z.infer<typeof Amount>;

export function amountMicros(a: Amount): number {
  return a.credits !== undefined ? creditsToMicros(a.credits) : a.micros!;
}

// ---- requests --------------------------------------------------------------

/** Every write carries one. Scoped to (org, app): two products never collide. */
export const IdempotencyKey = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

/** What was metered, in the product's own words: `web_search`, `video.render`. */
export const MeterKey = z.string().min(1).max(64).regex(/^[a-z][a-z0-9_.-]*$/);

/** The product's quantity of the meter, as an exact decimal string ("3", "12.5"). Recorded, never priced by the wallet. */
export const MeterQuantity = z.string().max(40).regex(/^(0|[1-9][0-9]{0,19})(\.[0-9]{1,6})?$/);

const Description = z.string().max(200);

/** `POST /v1/usage`: charge the wallet now, for something that already happened or is about to. */
export const UsageRequest = z
  .object({
    idempotencyKey: IdempotencyKey,
    /** The agent that spent, by its Govern id. The product attests it from the agent token it verified. */
    agentId: AgentId.optional(),
    meter: MeterKey,
    quantity: MeterQuantity.optional(),
    description: Description.optional(),
  })
  .and(Amount);
export type UsageRequest = z.infer<typeof UsageRequest>;

export const HOLD_MIN_TTL_SECONDS = 30;
export const HOLD_MAX_TTL_SECONDS = 7 * 24 * 3600;
export const HOLD_DEFAULT_TTL_SECONDS = 15 * 60;

/** `POST /v1/holds`: reserve the most a job may cost, before it starts. */
export const HoldRequest = z
  .object({
    idempotencyKey: IdempotencyKey,
    agentId: AgentId.optional(),
    meter: MeterKey.optional(),
    description: Description.optional(),
    ttlSeconds: z.number().int().min(HOLD_MIN_TTL_SECONDS).max(HOLD_MAX_TTL_SECONDS).default(HOLD_DEFAULT_TTL_SECONDS),
  })
  .and(Amount);
export type HoldRequest = z.infer<typeof HoldRequest>;

/**
 * `POST /v1/holds/:id/capture`: charge part or all of a hold. A job charges
 * each step against its hold and can never charge more than it reserved.
 * `final` releases what is left; a capture that uses the last of the hold is
 * final anyway.
 */
export const CaptureRequest = z
  .object({
    idempotencyKey: IdempotencyKey,
    meter: MeterKey.optional(),
    quantity: MeterQuantity.optional(),
    description: Description.optional(),
    final: z.boolean().default(false),
  })
  .and(Amount);
export type CaptureRequest = z.infer<typeof CaptureRequest>;

export const BudgetWindow = z.enum(["day", "month", "total"]);
export type BudgetWindow = z.infer<typeof BudgetWindow>;

/** Whose spending a budget limits: the whole workspace, one product (by app id), or one agent (by Govern id). */
export const BudgetSubject = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("org") }),
  z.object({ kind: z.literal("app"), app: Slug }),
  z.object({ kind: z.literal("agent"), agentId: AgentId }),
]);
export type BudgetSubject = z.infer<typeof BudgetSubject>;

/**
 * `PUT /v1/budgets`: Govern's policy (or an owner/admin) sets a cap. One
 * budget per (subject, window); putting it again replaces the limit. Windows
 * are UTC calendar days and months; `total` never resets. `perActionCredits`
 * caps any single charge or hold.
 */
export const BudgetRequest = z
  .object({
    subject: BudgetSubject,
    window: BudgetWindow,
    limitCredits: PositiveCredits.nullable(),
    perActionCredits: PositiveCredits.nullable().default(null),
  })
  .refine((b) => b.limitCredits !== null || b.perActionCredits !== null, "a budget needs a limit or a per-action cap");
export type BudgetRequest = z.infer<typeof BudgetRequest>;

/** `POST /v1/challenges`: payment instructions for topping up the caller's workspace wallet. */
export const ChallengeRequest = z.object({ credits: PositiveCredits });

/** `POST /v1/topups/card`: an owner or admin buys credits by card. */
export const CardTopupRequest = z.object({
  credits: PositiveCredits.refine((c) => c % 10 === 0, "card top-ups are whole cents: a multiple of 10 credits"),
  successUrl: z.string().url().max(2048).startsWith("https://"),
  cancelUrl: z.string().url().max(2048).startsWith("https://"),
});

/**
 * `POST /v1/imports`: a product moves its legacy wallet into the platform
 * ledger, once per legacy wallet. Open only to apps the operator lists for
 * the migration window (ADR 0017).
 */
export const ImportRequest = z.object({
  idempotencyKey: IdempotencyKey,
  /** The product's own id for the wallet it is retiring. A legacy wallet imports at most once. */
  legacyWalletId: z.string().min(1).max(200),
  /** The balance moved, converted exactly (`usdDecimalToMicros`, `centsToMicros`, `creditsToMicros`). A zero balance needs no import. */
  micros: PositiveMicros,
  description: Description.optional(),
});
export type ImportRequest = z.infer<typeof ImportRequest>;

/**
 * `POST /v1/operator/entries/:entryId/reversals`: an operator gives back all or
 * part of one ledger line, as a new line. A charge (`usage`, `capture`) is
 * returned to the wallet; a credit (`topup`, `import`) is taken back, after the
 * money went back to the payer outside billing. Never more than the line moved,
 * less what earlier reversals of it gave back. Idempotent on the key, in the
 * line's workspace.
 */
export const ReversalRequest = z
  .object({
    idempotencyKey: IdempotencyKey,
    /** Why, in the operator's words. Shown on the ledger line to the workspace. */
    reason: z.string().min(1).max(200),
  })
  .and(Amount);
export type ReversalRequest = z.infer<typeof ReversalRequest>;

/** An on-chain transaction reference as a facilitator or an explorer gives it: a hash, or a prefixed id. */
export const TxReference = z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9:._-]*$/);

/**
 * `POST /v1/operator/settlements/:nonce/resolution`: an operator decides an
 * x402 settlement in `needs_operator`. `settled` credits the intent once,
 * naming the on-chain transaction the operator verified; `failed` closes the
 * payment and voids its intent, so neither can settle again. Idempotent on the
 * key, in the settlement's workspace.
 */
export const SettlementResolution = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("settled"),
    idempotencyKey: IdempotencyKey,
    txReference: TxReference,
    /** Why, in the operator's words: what was checked. Recorded in the audit log. */
    reason: z.string().min(1).max(200),
  }),
  z.object({
    outcome: z.literal("failed"),
    idempotencyKey: IdempotencyKey,
    reason: z.string().min(1).max(200),
  }),
]);
export type SettlementResolution = z.infer<typeof SettlementResolution>;

// ---- responses -------------------------------------------------------------

/** `reversal` gives back all or part of one earlier line (a charge returned to the wallet, or a credit taken back); its `ref` names that line. */
export const LEDGER_KINDS = ["topup", "import", "usage", "hold", "capture", "release", "reversal"] as const;
export const LedgerKind = z.enum(LEDGER_KINDS);
export type LedgerKind = z.infer<typeof LedgerKind>;

/** One line of the append-only ledger. `amountMicros` is the signed change to the balance, `heldMicros` to what is held. */
export const LedgerEntry = z.object({
  id: z.string(),
  kind: LedgerKind,
  amountMicros: z.number().int(),
  heldMicros: z.number().int(),
  balanceAfterMicros: z.number().int(),
  heldAfterMicros: z.number().int(),
  app: z.string().nullable(),
  agentId: z.string().nullable(),
  holdId: z.string().nullable(),
  meter: z.string().nullable(),
  quantity: z.string().nullable(),
  description: z.string().nullable(),
  ref: z.string().nullable(),
  at: z.string().datetime({ offset: true }),
});
export type LedgerEntry = z.infer<typeof LedgerEntry>;

export const Wallet = z.object({
  orgId: z.string(),
  currency: z.literal(BILLING_CURRENCY),
  balanceMicros: z.number().int(),
  heldMicros: z.number().int(),
  availableMicros: z.number().int(),
  /** Whole credits that can be spent or held now. */
  availableCredits: z.number().int(),
});
export type Wallet = z.infer<typeof Wallet>;

export const HOLD_STATES = ["open", "captured", "released", "expired"] as const;
export const Hold = z.object({
  id: z.string(),
  state: z.enum(HOLD_STATES),
  amountMicros: z.number().int(),
  capturedMicros: z.number().int(),
  remainingMicros: z.number().int(),
  agentId: z.string().nullable(),
  meter: z.string().nullable(),
  expiresAt: z.string().datetime({ offset: true }),
});
export type Hold = z.infer<typeof Hold>;

export const Budget = z.object({
  id: z.string(),
  subject: BudgetSubject,
  window: BudgetWindow,
  limitCredits: z.number().int().nullable(),
  perActionCredits: z.number().int().nullable(),
  /** Spent and held in the current window. */
  usedMicros: z.number().int(),
  heldMicros: z.number().int(),
});
export type Budget = z.infer<typeof Budget>;

/**
 * Machine-readable refusals. `insufficient_funds` answers HTTP 402 with a
 * payment challenge (topping up fixes it); `budget_exceeded` and
 * `over_per_action_cap` answer 403 (paying does not fix them; a budget
 * owner must). `rate_limited` answers 429 with `Retry-After` (ADR 0023).
 * `not_needs_operator`, `intent_mismatch` and `tx_mismatch` refuse an
 * operator's settlement resolution (ADR 0022).
 */
export const BILLING_ERRORS = [
  "insufficient_funds",
  "budget_exceeded",
  "over_per_action_cap",
  "idempotency_conflict",
  "hold_not_open",
  "hold_expired",
  "over_hold",
  "payment_invalid",
  "payment_replayed",
  "payment_in_progress",
  "billing_unavailable",
  "not_reversible",
  "over_reversal",
  "not_needs_operator",
  "intent_mismatch",
  "tx_mismatch",
  "rate_limited",
] as const;
export type BillingError = (typeof BILLING_ERRORS)[number];

/** Where one x402 settlement stands. `needs_operator`: money may have moved and nothing could tell billing whether; a person decides. */
export const SETTLEMENT_STATES = ["pending", "settled", "failed", "needs_operator"] as const;
export const SettlementState = z.enum(SETTLEMENT_STATES);
export type SettlementState = z.infer<typeof SettlementState>;

/** An x402 settlement as an operator sees it (`GET /v1/operator/settlements`). */
export const OperatorSettlement = z.object({
  nonce: z.string(),
  intentId: z.string(),
  orgId: z.string(),
  state: SettlementState,
  micros: z.number().int(),
  facilitator: z.string(),
  /** The transaction the facilitator reported, when it reported one. */
  facilitatorTx: z.string().nullable(),
  payer: z.string().nullable(),
  reason: z.string().nullable(),
  reconcileAttempts: z.number().int(),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
export type OperatorSettlement = z.infer<typeof OperatorSettlement>;

// ---- x402 ------------------------------------------------------------------

export const X402_VERSION = 1;
export const X_PAYMENT_HEADER = "x-payment";
export const X_PAYMENT_RESPONSE_HEADER = "x-payment-response";

/** One accepted way to pay, per the x402 `exact` scheme. */
export const PaymentRequirements = z.object({
  scheme: z.literal("exact"),
  network: z.string(),
  /** Atomic units of `asset`, as a decimal string. */
  maxAmountRequired: z.string().regex(/^[1-9][0-9]*$/),
  /** Where to send the signed `X-PAYMENT`: a top-up intent of exactly one workspace's wallet. */
  resource: z.string().url(),
  description: z.string(),
  mimeType: z.literal("application/json"),
  payTo: z.string(),
  maxTimeoutSeconds: z.number().int().positive(),
  asset: z.string(),
  extra: z.object({
    name: z.string(),
    version: z.string(),
    decimals: z.number().int(),
    credits: z.number().int(),
    orgId: z.string(),
    intentId: z.string(),
    displayAmount: z.string(),
  }),
});
export type PaymentRequirements = z.infer<typeof PaymentRequirements>;

/**
 * The HTTP 402 body. Any product answers an agent with this shape when the
 * wallet is short, so an agent paying for Operate, Scalar or Marketer meets
 * one wallet's payment instructions everywhere.
 */
export const PaymentRequired = z.object({
  x402Version: z.literal(X402_VERSION),
  accepts: z.array(PaymentRequirements).min(1),
  error: z.string().optional(),
});
export type PaymentRequired = z.infer<typeof PaymentRequired>;

/** The decoded `X-PAYMENT` header (`exact` scheme, EIP-3009 authorization). */
export const PaymentPayload = z.object({
  x402Version: z.number().int(),
  scheme: z.string(),
  network: z.string(),
  payload: z
    .object({
      signature: z.string().max(1024).optional(),
      authorization: z
        .object({
          from: z.string().max(128).optional(),
          to: z.string().max(128).optional(),
          value: z.string().max(80).optional(),
          validAfter: z.string().max(40).optional(),
          validBefore: z.string().max(40).optional(),
          nonce: z.string().max(200).optional(),
        })
        .optional(),
    })
    .passthrough(),
});
export type PaymentPayload = z.infer<typeof PaymentPayload>;

// ---- events ----------------------------------------------------------------

/** What billing publishes on the bus: one event per ledger line, ids and amounts only. */
export const BILLING_EVENT_TYPES = {
  topup: "com.admetos.billing.wallet.topped_up",
  import: "com.admetos.billing.wallet.imported",
  usage: "com.admetos.billing.usage.recorded",
  hold: "com.admetos.billing.hold.placed",
  capture: "com.admetos.billing.hold.captured",
  release: "com.admetos.billing.hold.released",
  reversal: "com.admetos.billing.entry.reversed",
} as const satisfies Record<LedgerKind, string>;

export const BillingEventData = z.object({
  kind: LedgerKind,
  app: z.string().nullable(),
  agentId: z.string().nullable(),
  holdId: z.string().nullable(),
  meter: z.string().nullable(),
  amountMicros: z.number().int(),
  heldMicros: z.number().int(),
  balanceAfterMicros: z.number().int(),
  heldAfterMicros: z.number().int(),
});
export type BillingEventData = z.infer<typeof BillingEventData>;
