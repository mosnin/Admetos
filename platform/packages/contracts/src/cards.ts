import { z } from "zod";
import { AgentId } from "./ids.js";
import type { ToolPolicyDeclaration } from "./policy.js";

/**
 * The card vault (ADR 0036, specs/cards.md).
 *
 * A person keeps their own payment cards at their Admetos account, and a
 * workspace keeps the cards it pays with. Admetos never holds a card number,
 * security code or full expiry: cards are added on the card provider's own
 * hosted page, and the vault keeps a reference (the provider's card id) with
 * what a person needs to recognise it (brand, last four digits, expiry month
 * and year when the provider shows them, a nickname). A grant lets one agent
 * pay with one card in one workspace, within limits a person set. Every agent
 * payment goes through the MCP gateway's policy check as a tool call.
 *
 * Money is an integer count of the currency's minor unit (cents for USD) with
 * an ISO 4217 code. No float touches an amount.
 */

/** The vault's manifest id: its event namespace, its first-party client and its tool prefix at the gateway. */
export const CARDS_APP = "cards";
/** The audience of a token for the vault's MCP endpoint, exchanged by the gateway. */
export const CARDS_AUDIENCE = `urn:admetos:app:${CARDS_APP}`;

// ---- ids -------------------------------------------------------------------

export const CardId = z.string().regex(/^crd_[A-Za-z0-9]{16,40}$/);
export const GrantId = z.string().regex(/^cgr_[A-Za-z0-9]{16,40}$/);
export const PaymentId = z.string().regex(/^cpy_[A-Za-z0-9]{16,40}$/);
/** A user or org id as Accounts issues it. */
const PrincipalId = z.string().min(1).max(200);

// ---- money -----------------------------------------------------------------

/** ISO 4217, upper case. */
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/, "an ISO 4217 code such as USD");
/** Most a single amount may be: ten billion minor units, far below 2^53 so sums stay exact. */
export const MAX_MINOR_UNITS = 10_000_000_000;
export const MinorUnits = z.number().int().positive().max(MAX_MINOR_UNITS);

/** Currencies whose minor unit is not a hundredth (ISO 4217 exponent). Everything else has two decimals. */
const EXPONENTS: Record<string, number> = { BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0, BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3 };

export function currencyExponent(currency: string): number {
  return EXPONENTS[currency] ?? 2;
}

/** An exact decimal amount ("23.06") to minor units of `currency`. More decimals than the currency has is refused, never rounded. */
export function toMinorUnits(value: string, currency: string): number {
  const exp = currencyExponent(currency);
  const m = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]+))?$/.exec(value.trim());
  if (!m || (m[2] ?? "").length > exp) throw new Error(`not an exact ${currency} amount with at most ${exp} decimals: ${value}`);
  const minor = Number(m[1]) * 10 ** exp + Number((m[2] ?? "").padEnd(exp, "0") || "0");
  if (!Number.isSafeInteger(minor) || minor > MAX_MINOR_UNITS) throw new Error("amount too large");
  return minor;
}

/** "23.06 USD" for display, from minor units. */
export function formatMinor(minor: number, currency: string): string {
  const exp = currencyExponent(currency);
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 10 ** exp).toLocaleString("en-US");
  const frac = exp ? `.${String(abs % 10 ** exp).padStart(exp, "0")}` : "";
  return `${sign}${whole}${frac} ${currency}`;
}

// ---- cards -----------------------------------------------------------------

/** Who holds a card: one person at their account, or one workspace. */
export const CardOwner = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person"), userId: PrincipalId }),
  z.object({ kind: z.literal("org"), orgId: PrincipalId }),
]);
export type CardOwner = z.infer<typeof CardOwner>;

/**
 * What the vault keeps about a card: display data only. There is no field
 * for a number or a security code, and the schema refuses unknown keys, so
 * nothing can carry one in by accident.
 */
export const CardRef = z
  .object({
    id: CardId,
    owner: CardOwner,
    brand: z.string().min(1).max(40),
    last4: z.string().regex(/^[0-9]{4}$/),
    expMonth: z.number().int().min(1).max(12).nullable(),
    expYear: z.number().int().min(2000).max(2200).nullable(),
    nickname: z.string().max(60).nullable(),
    status: z.enum(["active", "removed"]),
    addedAt: z.string().datetime(),
  })
  .strict();
export type CardRef = z.infer<typeof CardRef>;

// ---- grants ----------------------------------------------------------------

export const GRANT_PERIODS = ["day", "week", "month"] as const;
export const GrantPeriod = z.enum(GRANT_PERIODS);
export type GrantPeriod = z.infer<typeof GrantPeriod>;

/** Merchant categories a grant may lock to, where the provider judges them. */
export const MERCHANT_CATEGORIES = ["meals", "groceries", "travel", "software", "ai", "wellness", "retail"] as const;
export const MerchantCategory = z.enum(MERCHANT_CATEGORIES);

/** A merchant's host name, lower case, no scheme, port or path: `shop.example.com`. */
export const MerchantDomain = z
  .string()
  .max(253)
  .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "a host name such as shop.example.com");

/** Longest a grant may run before a person renews it. */
export const MAX_GRANT_DAYS = 365;

/** What a person sets when they let an agent pay with a card. */
export const GrantLimits = z
  .object({
    currency: CurrencyCode,
    /** Most one payment may be. */
    perPayment: MinorUnits,
    /** Most all payments together may be in one period: the last 24 hours, 7 days or 30 days, rolling. */
    periodLimit: MinorUnits,
    period: GrantPeriod,
    /** Only these merchants. Empty: any merchant. */
    merchants: z.array(MerchantDomain).max(20).default([]),
    /** Only merchants in these categories, judged by the provider. Empty: any category. */
    categories: z.array(MerchantCategory).max(MERCHANT_CATEGORIES.length).default([]),
    expiresAt: z.string().datetime(),
  })
  .refine((l) => l.perPayment <= l.periodLimit, "a payment cannot be more than the period allows");
export type GrantLimits = z.infer<typeof GrantLimits>;

export const GRANT_STATUSES = ["active", "revoked", "expired"] as const;
/** Why a grant stopped: a person, or one of Accounts' lifecycle events. */
export const GRANT_END_REASONS = ["revoked", "card_removed", "member_removed", "agent_revoked", "installation_removed", "organization_deleted", "person_erased", "expired"] as const;
export const GrantEndReason = z.enum(GRANT_END_REASONS);
export type GrantEndReason = z.infer<typeof GrantEndReason>;

export const CardGrant = z.object({
  id: GrantId,
  cardId: CardId,
  orgId: PrincipalId,
  agentId: AgentId,
  limits: GrantLimits,
  status: z.enum(GRANT_STATUSES),
  endedReason: GrantEndReason.nullable(),
  /** Spent against the current period so far, payments still in flight included. */
  periodUsed: z.number().int().nonnegative(),
  createdBy: PrincipalId,
  createdAt: z.string().datetime(),
});
export type CardGrant = z.infer<typeof CardGrant>;

// ---- payments --------------------------------------------------------------

/**
 * A payment's life. `authorized`: the vault checked the grant and reserved
 * the amount, waiting for the checkout. `awaiting_approval`: the provider is
 * asking the card holder. `approved`: the card holder (or their standing
 * permission) said yes and the processor answered. `settled`: the provider
 * read the charge back. The rest are ends where no money moved, except
 * `unconfirmed`, where nobody could say.
 */
export const PAYMENT_STATUSES = ["authorized", "awaiting_approval", "approved", "settled", "declined", "expired", "canceled", "unconfirmed"] as const;
export const PaymentStatus = z.enum(PAYMENT_STATUSES);
export type PaymentStatus = z.infer<typeof PaymentStatus>;
/** Statuses whose amount still counts against the grant. */
export const PAYMENT_COUNTED: readonly PaymentStatus[] = ["authorized", "awaiting_approval", "approved", "settled", "unconfirmed"];

/** Why a payment ended without money moving. Closed, so a caller can branch on it. */
export const DECLINE_REASONS = ["card_holder_declined", "provider_refused", "processor_declined", "amount_mismatch", "expired", "canceled", "grant_ended"] as const;
export const DeclineReason = z.enum(DECLINE_REASONS);
export type DeclineReason = z.infer<typeof DeclineReason>;

export const PaymentView = z.object({
  paymentId: PaymentId,
  grantId: GrantId,
  status: PaymentStatus,
  amount: MinorUnits,
  currency: CurrencyCode,
  merchant: MerchantDomain,
  declineReason: DeclineReason.nullable(),
  /** Where the card holder approves, while the provider waits for them. */
  approvalUrl: z.string().url().nullable(),
  /** Until when the checkout may be sent (`authorized` only). */
  checkoutBy: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type PaymentView = z.infer<typeof PaymentView>;

// ---- tools -----------------------------------------------------------------

/** The scope an agent's token needs for every vault tool. */
export const CARDS_PAY_SCOPE = "cards:pay";

/** `pay`: the one tool that moves money. Arguments are ids, a domain and an amount; never card data. */
export const PayArguments = z
  .object({
    grantId: GrantId,
    merchantDomain: MerchantDomain,
    amount: MinorUnits,
    currency: CurrencyCode,
    /** One line shown to the card holder on the approval page. */
    description: z.string().min(1).max(120),
    /** The caller's key for this payment: the same key and arguments answer the first result, never a second charge. */
    idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/),
  })
  .strict();
export type PayArguments = z.infer<typeof PayArguments>;

/**
 * The vault's tools as its manifest declares them (ADR 0025, 0032). `pay`
 * leaves the org and touches billing, so it is `external` in `billing` and
 * every agent's call is held for approval by the floor. It names no
 * environment: a card payment acts on no deployed runtime, and declaring
 * `production` would make the floor deny every agent payment outright. A
 * payment is taken back with `cancel_payment` before the card is used; after
 * that a refund is the merchant's and a dispute the card holder's bank's.
 */
export const CARD_TOOLS: readonly ToolPolicyDeclaration[] = [
  { name: "list_cards", access: { scopes: [CARDS_PAY_SCOPE], principals: ["agent", "person"] }, effect: "read" },
  { name: "get_payment", access: { scopes: [CARDS_PAY_SCOPE], principals: ["agent", "person"], personRoles: ["admin", "owner"] }, effect: "read" },
  {
    name: "pay",
    access: { scopes: [CARDS_PAY_SCOPE], principals: ["agent"] },
    effect: "external",
    areas: ["billing"],
    // Its answer carries the checkout token minted for the paying agent: passed on unscrubbed (ADR 0075).
    credential: true,
    cardinality: { records: 1, recipients: 1 },
    facts: [
      { name: "amount", argument: "amount", type: "amount" },
      { name: "currency", argument: "currency", type: "id" },
      { name: "merchant", argument: "merchantDomain", type: "domain" },
      { name: "grant", argument: "grantId", type: "id" },
    ],
    compensation: { tool: "cancel_payment", arguments: { paymentId: "/result/paymentId" } },
    // The payment as it was asked for: a cancel is checked against the merchant too, which get_payment names `merchant`.
    observe: {
      tool: "get_payment",
      arguments: { paymentId: "/result/paymentId" },
      fields: { "/result/grantId": "/arguments/grantId", "/result/merchant": "/arguments/merchantDomain", "/result/amount": "/arguments/amount", "/result/currency": "/arguments/currency" },
    },
  },
  // Stops a payment before the card is used. It can only keep money from moving, so it touches no sensitive area.
  { name: "cancel_payment", access: { scopes: [CARDS_PAY_SCOPE], principals: ["agent", "person"], personRoles: ["admin", "owner"] }, effect: "write", compensation: "none" },
];

// ---- events ----------------------------------------------------------------

/**
 * What the vault publishes. Payloads are ids and amounts only: never a card
 * number, a security code, an expiry, a brand, last four digits, a merchant
 * or a person's name.
 */
export const CARDS_EVENT_TYPES = {
  cardAdded: "com.admetos.cards.card.added",
  cardRemoved: "com.admetos.cards.card.removed",
  grantChanged: "com.admetos.cards.grant.changed",
  spendRequested: "com.admetos.cards.spend.requested",
  spendSettled: "com.admetos.cards.spend.settled",
  spendDeclined: "com.admetos.cards.spend.declined",
} as const;
export type CardsEventType = (typeof CARDS_EVENT_TYPES)[keyof typeof CARDS_EVENT_TYPES];

const By = z.string().min(1).max(200);
/** Why a card left the vault: a person removed it, its holder left the workspace or deleted their account, or the workspace was deleted. */
export const CARD_REMOVED_REASONS = ["removed", "member_removed", "person_erased", "organization_deleted"] as const;
export const CARDS_EVENT_DATA = {
  [CARDS_EVENT_TYPES.cardAdded]: z.object({ org: PrincipalId, cardId: CardId, owner: z.enum(["person", "org"]), by: By }).strict(),
  [CARDS_EVENT_TYPES.cardRemoved]: z.object({ org: PrincipalId, cardId: CardId, owner: z.enum(["person", "org"]), reason: z.enum(CARD_REMOVED_REASONS), by: By }).strict(),
  [CARDS_EVENT_TYPES.grantChanged]: z
    .object({
      org: PrincipalId,
      grantId: GrantId,
      cardId: CardId,
      agentId: AgentId,
      status: z.enum(GRANT_STATUSES),
      reason: GrantEndReason.nullable(),
      currency: CurrencyCode,
      perPayment: MinorUnits,
      periodLimit: MinorUnits,
      period: GrantPeriod,
      expiresAt: z.string().datetime(),
      by: By,
    })
    .strict(),
  [CARDS_EVENT_TYPES.spendRequested]: z.object({ org: PrincipalId, paymentId: PaymentId, grantId: GrantId, cardId: CardId, agentId: AgentId, amount: MinorUnits, currency: CurrencyCode }).strict(),
  [CARDS_EVENT_TYPES.spendSettled]: z.object({ org: PrincipalId, paymentId: PaymentId, grantId: GrantId, agentId: AgentId, amount: MinorUnits, currency: CurrencyCode }).strict(),
  [CARDS_EVENT_TYPES.spendDeclined]: z.object({ org: PrincipalId, paymentId: PaymentId, grantId: GrantId, agentId: AgentId, amount: MinorUnits, currency: CurrencyCode, reason: DeclineReason }).strict(),
} as const;

/** The record an event is about, in the shared model's URN form. */
export function cardsUrn(kind: "card" | "grant" | "payment", id: string): string {
  return `urn:admetos:${CARDS_APP}:${kind}:${id}`;
}

// ---- the vault's own service -------------------------------------------------

/** One payment as the card's holder sees it. The merchant is shown to them; it never goes on the bus. */
export const PaymentRow = z.object({
  paymentId: PaymentId,
  grantId: GrantId,
  cardId: CardId,
  orgId: PrincipalId,
  agentId: AgentId,
  merchant: MerchantDomain,
  amount: MinorUnits,
  currency: CurrencyCode,
  status: PaymentStatus,
  declineReason: DeclineReason.nullable(),
  createdAt: z.string().datetime(),
});
export type PaymentRow = z.infer<typeof PaymentRow>;

/** What an owner's cards page shows: their cards, who may pay with each, and the latest payments. */
export interface VaultView {
  cards: CardRef[];
  grants: CardGrant[];
  payments: PaymentRow[];
  /** Whether a grant may lock merchant categories with this provider. */
  categoryLocks: boolean;
}

/** A refusal the page can show as it is: `code` to branch on, `message` for a person. */
export type VaultResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

/**
 * The vault's service binding, called by Accounts only: Accounts has already
 * checked who the person is and what they may do with `owner` and `orgId`.
 * `by` is the person's user id. Nothing here takes or returns card data.
 */
export interface CardsVaultService {
  view(owner: CardOwner): Promise<VaultView>;
  /** The provider's hosted page where the person adds a card. */
  startEnrollment(owner: CardOwner, orgId: string, by: string): Promise<VaultResult<{ url: string }>>;
  renameCard(owner: CardOwner, cardId: string, nickname: string | null, orgId: string, by: string): Promise<VaultResult<null>>;
  removeCard(owner: CardOwner, cardId: string, orgId: string, by: string): Promise<VaultResult<null>>;
  grant(owner: CardOwner, input: { cardId: string; orgId: string; agentId: string; limits: GrantLimits }, by: string): Promise<VaultResult<{ grantId: string }>>;
  revokeGrant(owner: CardOwner, grantId: string, by: string): Promise<VaultResult<null>>;
  /** One of Accounts' lifecycle events, as published: grants end at once. Deduplicated by event id. */
  accountsEvent(envelope: unknown): Promise<{ applied: boolean }>;
}

/** Accounts' lifecycle events the vault acts on. */
export const CARDS_CONSUMED_EVENTS = [
  "com.admetos.accounts.member.removed",
  "com.admetos.accounts.agent.revoked",
  "com.admetos.accounts.installation.removed",
  "com.admetos.accounts.organization.deleted",
  "com.admetos.accounts.person.erased",
] as const;
