import {
  ACCOUNTS_EVENT_DATA,
  ACCOUNTS_EVENT_TYPES,
  CARDS_APP,
  CARDS_EVENT_DATA,
  CARDS_EVENT_TYPES,
  CARD_REMOVED_REASONS,
  GrantLimits,
  MAX_GRANT_DAYS,
  PAYMENT_COUNTED,
  PayArguments,
  cardsUrn,
  type CardGrant,
  type CardOwner,
  type CardRef,
  type CardsEventType,
  type DeclineReason,
  type GrantEndReason,
  type PaymentRow,
  type PaymentStatus,
  type PaymentView,
  type VaultView,
} from "@admetos/contracts";
import { createLogger, errorFields, outboundTraceparent } from "@admetos/sdk/trace";
import { z } from "zod";
import { AlreadyPaying, ProviderRefused, SlowDown, type AuthorizationState, type CardProvider, type ProcessorResponse, type ProviderEvent } from "./provider.js";
import { canonicalJson, constantTimeEqual, newId, randomText, sha256Hex } from "./util.js";

/**
 * The card vault (ADR 0036): cards as references, grants that let one agent
 * pay with one card within limits, and the payments agents ask for. Every
 * change writes its bus event and audit row in the same batch, guarded on the
 * change itself, so a change that did not happen leaves neither and one that
 * did always leaves both. Nothing here sees a card number.
 */

const log = createLogger("cards");

export interface Vault {
  db: D1Database;
  provider: CardProvider;
  /** This service's public origin: the checkout URL an agent is given lives under it. */
  publicUrl: string;
  now: () => number;
}

export type Actor = { type: "person"; id: string } | { type: "agent"; id: string } | { type: "system"; id: string };

export class VaultError extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "invalid"
      | "grant_ended"
      | "card_removed"
      | "currency_mismatch"
      | "over_payment_limit"
      | "over_period_limit"
      | "merchant_not_allowed"
      | "idempotency_conflict"
      | "unsupported"
      | "too_many"
      | "checkout_closed"
      | "already_paying"
      | "already_paid"
      | "in_flight"
      | "slow_down"
      | "provider_unavailable",
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

// ---- limits ----------------------------------------------------------------

/** Rolling windows a grant's period limit counts over. */
export const PERIOD_MS = { day: 24 * 3600_000, week: 7 * 24 * 3600_000, month: 30 * 24 * 3600_000 } as const;
/** How long an agent has to send the checkout after `pay`. */
export const CHECKOUT_WINDOW_MS = 15 * 60_000;
/** A sent checkout with no answer after this long is marked unconfirmed by the sweep. */
const SUBMIT_STUCK_MS = 10 * 60_000;
/** The hosted page stays open this long. */
const ENROLLMENT_SECONDS = 30 * 60;
/** Hosted pages one owner may open per hour. */
const ENROLLMENTS_PER_HOUR = 10;
export const MAX_CARDS_PER_OWNER = 20;
export const MAX_GRANTS_PER_CARD = 50;
const RECENT_PAYMENTS = 25;

// ---- rows ------------------------------------------------------------------

interface CardRow {
  id: string;
  owner_kind: "person" | "org";
  owner_id: string;
  provider: string;
  provider_user_id: string;
  provider_card_id: string;
  brand: string;
  last4: string;
  exp_month: number | null;
  exp_year: number | null;
  nickname: string | null;
  status: "active" | "removed";
  added_by: string;
  added_at: number;
}

interface GrantRow {
  id: string;
  card_id: string;
  org_id: string;
  agent_id: string;
  currency: string;
  per_payment: number;
  period_limit: number;
  period: "day" | "week" | "month";
  merchants: string;
  categories: string;
  expires_at: number;
  status: "active" | "revoked" | "expired";
  ended_reason: GrantEndReason | null;
  created_by: string;
  created_at: number;
}

interface PaymentDbRow {
  id: string;
  grant_id: string;
  card_id: string;
  org_id: string;
  agent_id: string;
  merchant: string;
  description: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  decline_reason: DeclineReason | null;
  idempotency_key: string;
  args_hash: string;
  provider_ref: string | null;
  approval_url: string | null;
  checkout_hash: string | null;
  checkout_by: number | null;
  trace_id: string | null;
  created_at: number;
  updated_at: number;
}

interface EnrollmentRow {
  id: string;
  owner_kind: "person" | "org";
  owner_id: string;
  org_id: string;
  provider: string;
  provider_session_id: string;
  status: "pending" | "linked" | "expired";
  created_by: string;
  created_at: number;
  expires_at: number;
}

function ownerKey(owner: CardOwner): { kind: "person" | "org"; id: string } {
  return owner.kind === "person" ? { kind: "person", id: owner.userId } : { kind: "org", id: owner.orgId };
}

function ownerFrom(kind: "person" | "org", id: string): CardOwner {
  return kind === "person" ? { kind, userId: id } : { kind, orgId: id };
}

const iso = (ms: number) => new Date(ms).toISOString();

function cardRef(r: CardRow): CardRef {
  return {
    id: r.id,
    owner: ownerFrom(r.owner_kind, r.owner_id),
    brand: r.brand,
    last4: r.last4,
    expMonth: r.exp_month,
    expYear: r.exp_year,
    nickname: r.nickname,
    status: r.status,
    addedAt: iso(r.added_at),
  };
}

function limitsOf(g: GrantRow): GrantLimits {
  return {
    currency: g.currency,
    perPayment: g.per_payment,
    periodLimit: g.period_limit,
    period: g.period,
    merchants: JSON.parse(g.merchants) as string[],
    categories: JSON.parse(g.categories) as GrantLimits["categories"],
    expiresAt: iso(g.expires_at),
  };
}

function paymentRow(p: PaymentDbRow): PaymentRow {
  return {
    paymentId: p.id,
    grantId: p.grant_id,
    cardId: p.card_id,
    orgId: p.org_id,
    agentId: p.agent_id,
    merchant: p.merchant,
    amount: p.amount,
    currency: p.currency,
    status: p.status,
    declineReason: p.decline_reason,
    createdAt: iso(p.created_at),
  };
}

export function paymentView(p: PaymentDbRow): PaymentView {
  return {
    paymentId: p.id,
    grantId: p.grant_id,
    status: p.status,
    amount: p.amount,
    currency: p.currency,
    merchant: p.merchant,
    declineReason: p.decline_reason,
    approvalUrl: p.status === "awaiting_approval" ? p.approval_url : null,
    checkoutBy: p.status === "authorized" && p.checkout_by ? iso(p.checkout_by) : null,
    createdAt: iso(p.created_at),
  };
}

const COUNTED = PAYMENT_COUNTED.map((s) => `'${s}'`).join(", ");

async function periodUsed(v: Vault, g: Pick<GrantRow, "id" | "period">): Promise<number> {
  const r = await v.db
    .prepare(`SELECT COALESCE(SUM(amount), 0) AS used FROM payment WHERE grant_id = ? AND created_at > ? AND status IN (${COUNTED})`)
    .bind(g.id, v.now() - PERIOD_MS[g.period])
    .first<{ used: number }>();
  return r?.used ?? 0;
}

// ---- events and audit, written with the change -------------------------------

interface Guard {
  sql: string;
  binds: unknown[];
}

const changed = (table: "card" | "card_grant" | "payment", id: string, change: string): Guard => ({ sql: `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND change_id = ?)`, binds: [id, change] });

function byOf(actor: Actor): string {
  return actor.type === "person" ? actor.id : `${actor.type}:${actor.id}`;
}

function eventStmt(v: Vault, orgId: string, type: CardsEventType, subject: string, data: Record<string, unknown>, guard: Guard): D1PreparedStatement {
  // The schema is strict: a field that is not an id or an amount cannot reach the bus.
  const parsed = CARDS_EVENT_DATA[type].parse(data);
  return v.db
    .prepare(`INSERT INTO outbox (id, org_id, type, subject, data, trace_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`)
    // The trace the change ran in goes on with the event, so a consumer's work joins it.
    .bind(newId("cev"), orgId, type, subject, JSON.stringify(parsed), outboundTraceparent() ?? null, v.now(), ...guard.binds);
}

function auditStmt(v: Vault, rec: { orgId: string; actor: Actor; action: string; target: string; detail?: Record<string, string | number | null> }, guard: Guard, traceId?: string | null): D1PreparedStatement {
  return v.db
    .prepare(`INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`)
    .bind(newId("aud"), v.now(), rec.orgId, rec.actor.type, rec.actor.id, rec.action, rec.target, JSON.stringify(rec.detail ?? {}), traceId ?? null, ...guard.binds);
}

function grantEventData(g: GrantRow, status: GrantRow["status"], reason: GrantEndReason | null, actor: Actor) {
  return {
    org: g.org_id,
    grantId: g.id,
    cardId: g.card_id,
    agentId: g.agent_id,
    status,
    reason,
    currency: g.currency,
    perPayment: g.per_payment,
    periodLimit: g.period_limit,
    period: g.period,
    expiresAt: iso(g.expires_at),
    by: byOf(actor),
  };
}

// ---- reading ---------------------------------------------------------------

async function cardOf(v: Vault, owner: CardOwner, cardId: string): Promise<CardRow> {
  const o = ownerKey(owner);
  const card = await v.db.prepare("SELECT * FROM card WHERE id = ? AND owner_kind = ? AND owner_id = ?").bind(cardId, o.kind, o.id).first<CardRow>();
  if (!card || card.status !== "active") throw new VaultError("not_found", "No such card");
  return card;
}

/** The owner's active cards, the grants on them, and their latest payments. */
export async function viewOwner(v: Vault, owner: CardOwner): Promise<VaultView> {
  const o = ownerKey(owner);
  const { results: cards } = await v.db.prepare("SELECT * FROM card WHERE owner_kind = ? AND owner_id = ? AND status = 'active' ORDER BY added_at").bind(o.kind, o.id).all<CardRow>();
  const { results: grants } = await v.db
    .prepare("SELECT g.* FROM card_grant g JOIN card c ON c.id = g.card_id WHERE c.owner_kind = ? AND c.owner_id = ? AND c.status = 'active' AND g.status = 'active' AND g.expires_at > ? ORDER BY g.created_at")
    .bind(o.kind, o.id, v.now())
    .all<GrantRow>();
  const { results: payments } = await v.db
    .prepare("SELECT p.* FROM payment p JOIN card c ON c.id = p.card_id WHERE c.owner_kind = ? AND c.owner_id = ? ORDER BY p.created_at DESC LIMIT ?")
    .bind(o.kind, o.id, RECENT_PAYMENTS)
    .all<PaymentDbRow>();
  const views: CardGrant[] = [];
  for (const g of grants) views.push({ id: g.id, cardId: g.card_id, orgId: g.org_id, agentId: g.agent_id, limits: limitsOf(g), status: g.status, endedReason: g.ended_reason, periodUsed: await periodUsed(v, g), createdBy: g.created_by, createdAt: iso(g.created_at) });
  return { cards: cards.map(cardRef), grants: views, payments: payments.map(paymentRow), categoryLocks: v.provider.categoryLocks };
}

// ---- adding cards ------------------------------------------------------------

async function handleFor(v: Vault, owner: CardOwner): Promise<string> {
  const o = ownerKey(owner);
  const found = await v.db.prepare("SELECT handle FROM vault_user WHERE owner_kind = ? AND owner_id = ? AND provider = ?").bind(o.kind, o.id, v.provider.id).first<{ handle: string }>();
  if (found) return found.handle;
  // Random, so the provider learns nothing about who the owner is from it.
  const handle = `adm_${randomText(32)}`;
  await v.db.prepare("INSERT OR IGNORE INTO vault_user (owner_kind, owner_id, provider, handle, created_at) VALUES (?, ?, ?, ?, ?)").bind(o.kind, o.id, v.provider.id, handle, v.now()).run();
  return (await v.db.prepare("SELECT handle FROM vault_user WHERE owner_kind = ? AND owner_id = ? AND provider = ?").bind(o.kind, o.id, v.provider.id).first<{ handle: string }>())!.handle;
}

/** Open the provider's hosted page where the owner adds a card. `orgId` is the workspace the person is in: where `card.added` goes. */
export async function startEnrollment(v: Vault, owner: CardOwner, orgId: string, actor: Actor): Promise<{ url: string }> {
  const o = ownerKey(owner);
  const recent = await v.db.prepare("SELECT COUNT(*) AS n FROM enrollment WHERE owner_kind = ? AND owner_id = ? AND created_at > ?").bind(o.kind, o.id, v.now() - 3600_000).first<{ n: number }>();
  if ((recent?.n ?? 0) >= ENROLLMENTS_PER_HOUR) throw new VaultError("too_many", "Too many cards started in the last hour. Try again later.");
  const active = await v.db.prepare("SELECT COUNT(*) AS n FROM card WHERE owner_kind = ? AND owner_id = ? AND status = 'active'").bind(o.kind, o.id).first<{ n: number }>();
  if ((active?.n ?? 0) >= MAX_CARDS_PER_OWNER) throw new VaultError("too_many", `At most ${MAX_CARDS_PER_OWNER} cards. Remove one first.`);
  const session = await v.provider.startEnrollment({ handle: await handleFor(v, owner), expiresInSeconds: ENROLLMENT_SECONDS });
  const id = newId("enr");
  const guard = { sql: "EXISTS (SELECT 1 FROM enrollment WHERE id = ?)", binds: [id] };
  await v.db.batch([
    v.db
      .prepare("INSERT INTO enrollment (id, owner_kind, owner_id, org_id, provider, provider_session_id, status, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)")
      .bind(id, o.kind, o.id, orgId, v.provider.id, session.sessionId, actor.id, v.now(), Math.min(session.expiresAt, v.now() + ENROLLMENT_SECONDS * 1000)),
    auditStmt(v, { orgId, actor, action: "card.enrollment_started", target: id, detail: { owner: o.kind } }, guard),
  ]);
  return { url: session.url };
}

/** Read the owner's open hosted pages and add the card each one handed over. Bounded: a page costs a provider read. */
export async function syncEnrollments(v: Vault, owner: CardOwner): Promise<number> {
  const o = ownerKey(owner);
  const { results } = await v.db
    .prepare("SELECT * FROM enrollment WHERE owner_kind = ? AND owner_id = ? AND provider = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 5")
    .bind(o.kind, o.id, v.provider.id)
    .all<EnrollmentRow>();
  let added = 0;
  for (const e of results) {
    try {
      if (await syncEnrollment(v, e)) added++;
    } catch (err) {
      log.warn("reading a card enrollment failed", { enrollment: e.id, ...errorFields(err) });
    }
  }
  return added;
}

async function syncEnrollment(v: Vault, e: EnrollmentRow): Promise<boolean> {
  if (e.expires_at <= v.now()) {
    await v.db.prepare("UPDATE enrollment SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(e.id).run();
    return false;
  }
  const state = await v.provider.readEnrollment(e.provider_session_id);
  if (state.status === "expired") {
    await v.db.prepare("UPDATE enrollment SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(e.id).run();
    return false;
  }
  if (state.status !== "linked") return false;
  // The person's passkey links the page before the card lands, seconds later: it stays open until the provider hands a card.
  if (!state.providerCardId) {
    await v.db.prepare("UPDATE enrollment SET provider_user_id = ? WHERE id = ? AND status = 'pending'").bind(state.providerUserId, e.id).run();
    return false;
  }
  const linked = await v.db
    .prepare("UPDATE enrollment SET status = 'linked', provider_user_id = ?, provider_card_id = ? WHERE id = ? AND status = 'pending'")
    .bind(state.providerUserId, state.providerCardId, e.id)
    .run();
  if (!linked.meta.changes) return false;
  return addCard(v, e, state.providerUserId, state.providerCardId);
}

/** Add the one card a hosted page handed over, with the display data the provider shows for it. */
async function addCard(v: Vault, e: EnrollmentRow, providerUserId: string, providerCardId: string): Promise<boolean> {
  const shown = (await v.provider.listCards(providerUserId)).find((c) => c.providerCardId === providerCardId);
  if (!shown) {
    log.warn("the provider does not list the card a page handed over", { enrollment: e.id });
    return false;
  }
  const actor: Actor = { type: "person", id: e.created_by };
  const existing = await v.db
    .prepare("SELECT id, status FROM card WHERE owner_kind = ? AND owner_id = ? AND provider = ? AND provider_card_id = ?")
    .bind(e.owner_kind, e.owner_id, e.provider, providerCardId)
    .first<{ id: string; status: string }>();
  if (existing?.status === "active") return false;
  const change = randomText(16);
  const id = existing?.id ?? newId("crd");
  const brand = shown.brand.slice(0, 40) || "card";
  const write = existing
    ? v.db
        .prepare("UPDATE card SET status = 'active', provider_user_id = ?, brand = ?, last4 = ?, exp_month = ?, exp_year = ?, added_by = ?, added_at = ?, removed_at = NULL, change_id = ? WHERE id = ? AND status = 'removed'")
        .bind(providerUserId, brand, shown.last4, shown.expMonth, shown.expYear, e.created_by, v.now(), change, id)
    : v.db
        .prepare(
          `INSERT INTO card (id, owner_kind, owner_id, provider, provider_user_id, provider_card_id, brand, last4, exp_month, exp_year, nickname, status, added_by, added_at, change_id)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'active', ?, ?, ? WHERE (SELECT COUNT(*) FROM card WHERE owner_kind = ? AND owner_id = ? AND status = 'active') < ?`,
        )
        .bind(id, e.owner_kind, e.owner_id, e.provider, providerUserId, providerCardId, brand, shown.last4, shown.expMonth, shown.expYear, e.created_by, v.now(), change, e.owner_kind, e.owner_id, MAX_CARDS_PER_OWNER);
  const guard = changed("card", id, change);
  await v.db.batch([
    write,
    eventStmt(v, e.org_id, CARDS_EVENT_TYPES.cardAdded, cardsUrn("card", id), { org: e.org_id, cardId: id, owner: e.owner_kind, by: byOf(actor) }, guard),
    auditStmt(v, { orgId: e.org_id, actor, action: "card.added", target: id, detail: { owner: e.owner_kind } }, guard),
  ]);
  return Boolean(await v.db.prepare("SELECT 1 AS x FROM card WHERE id = ? AND change_id = ?").bind(id, change).first());
}

export async function renameCard(v: Vault, owner: CardOwner, cardId: string, nickname: string | null, orgId: string, actor: Actor): Promise<void> {
  const card = await cardOf(v, owner, cardId);
  const name = nickname?.trim() ? nickname.trim().slice(0, 60) : null;
  const change = randomText(16);
  const guard = changed("card", card.id, change);
  await v.db.batch([
    v.db.prepare("UPDATE card SET nickname = ?, change_id = ? WHERE id = ? AND status = 'active'").bind(name, change, card.id),
    auditStmt(v, { orgId, actor, action: "card.renamed", target: card.id }, guard),
  ]);
}

// ---- removing cards ------------------------------------------------------------

/** Remove a card from the vault: its grants end and payments not yet sent are cancelled. The card stays at the provider, the holder's. */
export async function removeCard(v: Vault, owner: CardOwner, cardId: string, orgId: string, actor: Actor): Promise<void> {
  await removeCardRow(v, await cardOf(v, owner, cardId), "removed", orgId, actor);
}

async function removeCardRow(v: Vault, card: CardRow, reason: (typeof CARD_REMOVED_REASONS)[number], orgId: string, actor: Actor): Promise<void> {
  const change = randomText(16);
  const guard = changed("card", card.id, change);
  await v.db.batch([
    v.db.prepare("UPDATE card SET status = 'removed', removed_at = ?, change_id = ? WHERE id = ? AND status = 'active'").bind(v.now(), change, card.id),
    eventStmt(v, orgId, CARDS_EVENT_TYPES.cardRemoved, cardsUrn("card", card.id), { org: orgId, cardId: card.id, owner: card.owner_kind, reason, by: byOf(actor) }, guard),
    auditStmt(v, { orgId, actor, action: "card.removed", target: card.id, detail: { reason } }, guard),
  ]);
  const grantReason: GrantEndReason = reason === "removed" ? "card_removed" : reason;
  await endGrants(v, { sql: "card_id = ?", binds: [card.id] }, grantReason, actor);
}

// ---- grants ------------------------------------------------------------------

export async function createGrant(v: Vault, owner: CardOwner, input: { cardId: string; orgId: string; agentId: string; limits: unknown }, actor: Actor): Promise<{ grantId: string }> {
  const parsed = GrantLimits.safeParse(input.limits);
  if (!parsed.success) throw new VaultError("invalid", parsed.error.issues[0]?.message ?? "Those limits are not valid");
  const limits = parsed.data;
  const card = await cardOf(v, owner, input.cardId);
  // A workspace's card pays for that workspace's agents only.
  if (owner.kind === "org" && input.orgId !== owner.orgId) throw new VaultError("not_found", "No such card");
  const expiresAt = Date.parse(limits.expiresAt);
  if (!(expiresAt > v.now())) throw new VaultError("invalid", "Pick an end date in the future");
  if (expiresAt > v.now() + MAX_GRANT_DAYS * 24 * 3600_000) throw new VaultError("invalid", `A grant lasts at most ${MAX_GRANT_DAYS} days`);
  if (limits.categories.length && !v.provider.categoryLocks) throw new VaultError("unsupported", "This card provider can't lock merchant categories");
  const count = await v.db.prepare("SELECT COUNT(*) AS n FROM card_grant WHERE card_id = ? AND status = 'active'").bind(card.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_GRANTS_PER_CARD) throw new VaultError("too_many", `At most ${MAX_GRANTS_PER_CARD} agents per card`);
  // Changing an agent's limits on a card ends the old grant and starts a new one: each grant's limits never change.
  await endGrants(v, { sql: "card_id = ? AND org_id = ? AND agent_id = ?", binds: [card.id, input.orgId, input.agentId] }, "revoked", actor);
  const g: GrantRow = {
    id: newId("cgr"),
    card_id: card.id,
    org_id: input.orgId,
    agent_id: input.agentId,
    currency: limits.currency,
    per_payment: limits.perPayment,
    period_limit: limits.periodLimit,
    period: limits.period,
    merchants: JSON.stringify([...new Set(limits.merchants)]),
    categories: JSON.stringify([...new Set(limits.categories)]),
    expires_at: expiresAt,
    status: "active",
    ended_reason: null,
    created_by: actor.id,
    created_at: v.now(),
  };
  const change = randomText(16);
  const guard = changed("card_grant", g.id, change);
  await v.db.batch([
    v.db
      .prepare(
        `INSERT INTO card_grant (id, card_id, org_id, agent_id, currency, per_payment, period_limit, period, merchants, categories, expires_at, status, created_by, created_at, change_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ? WHERE EXISTS (SELECT 1 FROM card WHERE id = ? AND status = 'active')`,
      )
      .bind(g.id, g.card_id, g.org_id, g.agent_id, g.currency, g.per_payment, g.period_limit, g.period, g.merchants, g.categories, g.expires_at, g.created_by, g.created_at, change, card.id),
    eventStmt(v, g.org_id, CARDS_EVENT_TYPES.grantChanged, cardsUrn("grant", g.id), grantEventData(g, "active", null, actor), guard),
    auditStmt(v, { orgId: g.org_id, actor, action: "grant.created", target: g.id, detail: { cardId: card.id, agentId: g.agent_id, currency: g.currency, perPayment: g.per_payment, periodLimit: g.period_limit, period: g.period } }, guard),
  ]);
  return { grantId: g.id };
}

export async function revokeGrant(v: Vault, owner: CardOwner, grantId: string, actor: Actor): Promise<void> {
  const o = ownerKey(owner);
  const g = await v.db
    .prepare("SELECT g.* FROM card_grant g JOIN card c ON c.id = g.card_id WHERE g.id = ? AND c.owner_kind = ? AND c.owner_id = ?")
    .bind(grantId, o.kind, o.id)
    .first<GrantRow>();
  if (!g) throw new VaultError("not_found", "No such grant");
  await endGrant(v, g, "revoked", "revoked", actor);
}

/** End every active grant matching `where` (on `card_grant`), and cancel what their agents have not sent yet. */
async function endGrants(v: Vault, where: Guard, reason: GrantEndReason, actor: Actor): Promise<number> {
  let ended = 0;
  // Bounded pages: a workspace's grants end in as many passes as it takes.
  for (;;) {
    const { results } = await v.db.prepare(`SELECT * FROM card_grant WHERE status = 'active' AND ${where.sql} LIMIT 200`).bind(...where.binds).all<GrantRow>();
    if (!results.length) return ended;
    for (const g of results) if (await endGrant(v, g, "revoked", reason, actor)) ended++;
  }
}

async function endGrant(v: Vault, g: GrantRow, status: "revoked" | "expired", reason: GrantEndReason, actor: Actor): Promise<boolean> {
  const change = randomText(16);
  const guard = changed("card_grant", g.id, change);
  const [update] = await v.db.batch([
    v.db.prepare("UPDATE card_grant SET status = ?, ended_reason = ?, ended_at = ?, ended_by = ?, change_id = ? WHERE id = ? AND status = 'active'").bind(status, reason, v.now(), byOf(actor), change, g.id),
    eventStmt(v, g.org_id, CARDS_EVENT_TYPES.grantChanged, cardsUrn("grant", g.id), grantEventData(g, status, reason, actor), guard),
    auditStmt(v, { orgId: g.org_id, actor, action: status === "expired" ? "grant.expired" : "grant.revoked", target: g.id, detail: { reason } }, guard),
  ]);
  if (!update?.meta.changes) return false;
  // What the agent reserved but has not sent stops now; what waits on the card holder is withdrawn where the provider still can.
  const { results } = await v.db.prepare("SELECT * FROM payment WHERE grant_id = ? AND status IN ('authorized', 'awaiting_approval')").bind(g.id).all<PaymentDbRow>();
  for (const p of results) {
    try {
      await withdraw(v, p, "grant_ended", actor);
    } catch (err) {
      log.warn("withdrawing a payment after its grant ended failed", { payment: p.id, ...errorFields(err) });
    }
  }
  return true;
}

// ---- payments ----------------------------------------------------------------

const NEXT: Record<PaymentStatus, readonly PaymentStatus[]> = {
  authorized: ["awaiting_approval", "approved", "settled", "declined", "expired", "canceled", "unconfirmed"],
  awaiting_approval: ["approved", "settled", "declined", "expired", "canceled", "unconfirmed"],
  // The processor reported no charge after all.
  approved: ["settled", "declined"],
  unconfirmed: ["approved", "settled", "declined"],
  settled: [],
  declined: [],
  expired: [],
  canceled: [],
};
const PAID: readonly PaymentStatus[] = ["approved", "settled"];

/**
 * Move a payment from the status it was read in to `to`, with its event:
 * `spend.settled` the first time the card pays, `spend.declined` when it
 * ends without paying. Nothing happens when another writer got there first.
 */
async function transition(
  v: Vault,
  p: PaymentDbRow,
  to: PaymentStatus,
  reason: DeclineReason | null,
  actor: Actor,
  set: { providerRef?: string; approvalUrl?: string | null; clearCheckout?: boolean } = {},
): Promise<boolean> {
  if (!NEXT[p.status].includes(to)) return false;
  const change = randomText(16);
  const guard = changed("payment", p.id, change);
  const stmts = [
    v.db
      .prepare(
        `UPDATE payment SET status = ?, decline_reason = ?, provider_ref = COALESCE(?, provider_ref), approval_url = ?, checkout_by = CASE WHEN ? THEN NULL ELSE checkout_by END, updated_at = ?, change_id = ?
          WHERE id = ? AND status = ?`,
      )
      .bind(to, reason, set.providerRef ?? null, set.approvalUrl ?? null, set.clearCheckout ? 1 : 0, v.now(), change, p.id, p.status),
    auditStmt(v, { orgId: p.org_id, actor, action: `payment.${to}`, target: p.id, detail: { amount: p.amount, currency: p.currency, reason } }, guard, p.trace_id),
  ];
  const base = { org: p.org_id, paymentId: p.id, grantId: p.grant_id, agentId: p.agent_id, amount: p.amount, currency: p.currency };
  if (PAID.includes(to) && !PAID.includes(p.status)) stmts.push(eventStmt(v, p.org_id, CARDS_EVENT_TYPES.spendSettled, cardsUrn("payment", p.id), base, guard));
  if (to === "declined" || to === "expired" || to === "canceled") {
    const why: DeclineReason = to === "expired" ? "expired" : (reason ?? "canceled");
    stmts.push(eventStmt(v, p.org_id, CARDS_EVENT_TYPES.spendDeclined, cardsUrn("payment", p.id), { ...base, reason: why }, guard));
  }
  const [update] = await v.db.batch(stmts);
  return Boolean(update?.meta.changes);
}

/** The result of `pay`: a reserved payment and how to send its checkout. */
export interface PayResult extends PaymentView {
  /** Where the agent sends the checkout its browser paused, with `checkoutToken` as the bearer. Absent once sent. */
  checkoutUrl: string | null;
  checkoutToken: string | null;
}

async function checkoutCredential(): Promise<{ token: string; hash: string }> {
  const token = `chk_${randomText(43)}`;
  return { token, hash: await sha256Hex(token) };
}

/**
 * An agent asks to pay with a card it was granted. Runs after the gateway's
 * policy check approved the call. The vault checks the grant (this agent, this
 * workspace, unexpired, the currency, the per-payment cap, the merchants) and
 * reserves the amount against the period limit in one guarded insert, so two
 * payments racing cannot both fit where only one does.
 */
export async function pay(v: Vault, who: { orgId: string; agentId: string }, rawArgs: unknown, traceId: string | null): Promise<PayResult> {
  const parsed = PayArguments.safeParse(rawArgs);
  if (!parsed.success) throw new VaultError("invalid", parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; "));
  const args = parsed.data;
  const argsHash = await sha256Hex(canonicalJson(args));
  const prior = await v.db.prepare("SELECT * FROM payment WHERE org_id = ? AND agent_id = ? AND idempotency_key = ?").bind(who.orgId, who.agentId, args.idempotencyKey).first<PaymentDbRow>();
  if (prior) return replay(v, prior, argsHash);

  const g = await v.db.prepare("SELECT * FROM card_grant WHERE id = ? AND org_id = ? AND agent_id = ?").bind(args.grantId, who.orgId, who.agentId).first<GrantRow>();
  // Another agent's grant, or another workspace's, reads as missing: its existence is not this agent's to learn.
  if (!g) throw new VaultError("not_found", "No such grant for this agent");
  if (g.status !== "active" || g.expires_at <= v.now()) throw new VaultError("grant_ended", "This grant has ended");
  if (args.currency !== g.currency) throw new VaultError("currency_mismatch", `This grant pays in ${g.currency}`);
  if (args.amount > g.per_payment) throw new VaultError("over_payment_limit", `At most ${g.per_payment} per payment`);
  const merchants = JSON.parse(g.merchants) as string[];
  if (merchants.length && !merchants.includes(args.merchantDomain)) throw new VaultError("merchant_not_allowed", "This grant does not cover that merchant");

  const id = newId("cpy");
  const { token, hash } = await checkoutCredential();
  const now = v.now();
  const change = randomText(16);
  const guard = changed("payment", id, change);
  const insert = v.db
    .prepare(
      `INSERT INTO payment (id, grant_id, card_id, org_id, agent_id, merchant, description, amount, currency, status, idempotency_key, args_hash, checkout_hash, checkout_by, trace_id, created_at, updated_at, change_id)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'authorized', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM card_grant gr JOIN card c ON c.id = gr.card_id WHERE gr.id = ? AND gr.status = 'active' AND gr.expires_at > ? AND c.status = 'active')
          AND (SELECT COALESCE(SUM(amount), 0) FROM payment WHERE grant_id = ? AND created_at > ? AND status IN (${COUNTED})) + ? <= (SELECT period_limit FROM card_grant WHERE id = ?)`,
    )
    .bind(id, g.id, g.card_id, who.orgId, who.agentId, args.merchantDomain, args.description, args.amount, args.currency, args.idempotencyKey, argsHash, hash, now + CHECKOUT_WINDOW_MS, traceId, now, now, change, g.id, now, g.id, now - PERIOD_MS[g.period], args.amount, g.id);
  const data = { org: who.orgId, paymentId: id, grantId: g.id, cardId: g.card_id, agentId: who.agentId, amount: args.amount, currency: args.currency };
  try {
    await v.db.batch([
      insert,
      eventStmt(v, who.orgId, CARDS_EVENT_TYPES.spendRequested, cardsUrn("payment", id), data, guard),
      auditStmt(v, { orgId: who.orgId, actor: { type: "agent", id: who.agentId }, action: "payment.authorized", target: id, detail: { grantId: g.id, amount: args.amount, currency: args.currency } }, guard, traceId),
    ]);
  } catch (err) {
    // The same key racing itself: the other request won, and this one answers what it wrote.
    if (/UNIQUE/i.test(String((err as Error)?.message))) {
      const won = await v.db.prepare("SELECT * FROM payment WHERE org_id = ? AND agent_id = ? AND idempotency_key = ?").bind(who.orgId, who.agentId, args.idempotencyKey).first<PaymentDbRow>();
      if (won) return replay(v, won, argsHash);
    }
    throw err;
  }
  const row = await v.db.prepare("SELECT * FROM payment WHERE id = ?").bind(id).first<PaymentDbRow>();
  if (!row) {
    const now2 = await v.db.prepare("SELECT status, expires_at FROM card_grant WHERE id = ?").bind(g.id).first<{ status: string; expires_at: number }>();
    if (now2?.status !== "active" || now2.expires_at <= v.now()) throw new VaultError("grant_ended", "This grant has ended");
    const used = await periodUsed(v, g);
    throw new VaultError("over_period_limit", `This grant has ${Math.max(0, g.period_limit - used)} ${g.currency} minor units left in this ${g.period}`);
  }
  return { ...paymentView(row), checkoutUrl: checkoutUrlFor(v, id), checkoutToken: token };
}

function checkoutUrlFor(v: Vault, id: string): string {
  return `${v.publicUrl.replace(/\/$/, "")}/v1/payments/${id}/checkout`;
}

/** The same key again: the same arguments answer the first payment (with a fresh checkout credential while it is unsent), other arguments are refused. */
async function replay(v: Vault, p: PaymentDbRow, argsHash: string): Promise<PayResult> {
  if (!constantTimeEqual(p.args_hash, argsHash)) throw new VaultError("idempotency_conflict", "That idempotency key was used for a different payment");
  if (p.status === "authorized" && p.checkout_by && p.checkout_by > v.now()) {
    const { token, hash } = await checkoutCredential();
    const r = await v.db.prepare("UPDATE payment SET checkout_hash = ?, updated_at = ? WHERE id = ? AND status = 'authorized' AND checkout_by > ?").bind(hash, v.now(), p.id, v.now()).run();
    if (r.meta.changes) return { ...paymentView(p), checkoutUrl: checkoutUrlFor(v, p.id), checkoutToken: token };
  }
  const fresh = (await v.db.prepare("SELECT * FROM payment WHERE id = ?").bind(p.id).first<PaymentDbRow>()) ?? p;
  return { ...paymentView(fresh), checkoutUrl: null, checkoutToken: null };
}

/** A payment as its agent (or a person in its workspace) reads it. Another workspace's reads as missing. */
export async function getPayment(v: Vault, orgId: string, paymentId: string, agentId?: string): Promise<PaymentView> {
  const p = await v.db.prepare("SELECT * FROM payment WHERE id = ? AND org_id = ?").bind(paymentId, orgId).first<PaymentDbRow>();
  if (!p || (agentId && p.agent_id !== agentId)) throw new VaultError("not_found", "No such payment");
  return paymentView(p);
}

/** The grants an agent holds in a workspace, with what each still allows. Display data only. */
export async function agentGrants(v: Vault, orgId: string, agentId: string) {
  const { results } = await v.db
    .prepare("SELECT g.*, c.brand, c.last4, c.nickname FROM card_grant g JOIN card c ON c.id = g.card_id WHERE g.org_id = ? AND g.agent_id = ? AND g.status = 'active' AND g.expires_at > ? AND c.status = 'active' ORDER BY g.created_at")
    .bind(orgId, agentId, v.now())
    .all<GrantRow & { brand: string; last4: string; nickname: string | null }>();
  const out = [];
  for (const g of results) {
    const used = await periodUsed(v, g);
    out.push({
      grantId: g.id,
      card: { brand: g.brand, last4: g.last4, nickname: g.nickname },
      ...limitsOf(g),
      remaining: Math.max(0, g.period_limit - used),
    });
  }
  return out;
}

/**
 * Stop a payment before the card is used: the compensation for `pay`. An
 * unsent checkout is cancelled here; one waiting on the card holder is
 * withdrawn at the provider. Once the card holder's device started paying,
 * or the card paid, it cannot be taken back here.
 */
export async function cancelPayment(v: Vault, orgId: string, paymentId: string, actor: Actor, agentId?: string): Promise<PaymentView> {
  const p = await v.db.prepare("SELECT * FROM payment WHERE id = ? AND org_id = ?").bind(paymentId, orgId).first<PaymentDbRow>();
  if (!p || (agentId && p.agent_id !== agentId)) throw new VaultError("not_found", "No such payment");
  if (p.status === "canceled" || p.status === "declined" || p.status === "expired") return paymentView(p);
  if (PAID.includes(p.status) || p.status === "unconfirmed") throw new VaultError("already_paid", "The card already paid or may have; a refund is the merchant's");
  await withdraw(v, p, "canceled", actor);
  return paymentView((await v.db.prepare("SELECT * FROM payment WHERE id = ?").bind(p.id).first<PaymentDbRow>())!);
}

async function withdraw(v: Vault, p: PaymentDbRow, reason: "canceled" | "grant_ended", actor: Actor): Promise<void> {
  if (p.status === "authorized") {
    // Sent, waiting for the provider's first answer: there is nothing here to cancel yet.
    if (p.checkout_by === null) throw new VaultError("in_flight", "The checkout is being sent; try again in a moment");
    // Guarded on the checkout still being unsent, so a checkout racing this cancel is either sent or cancelled, never both.
    const change = randomText(16);
    const guard = changed("payment", p.id, change);
    const base = { org: p.org_id, paymentId: p.id, grantId: p.grant_id, agentId: p.agent_id, amount: p.amount, currency: p.currency };
    const [update] = await v.db.batch([
      v.db
        .prepare("UPDATE payment SET status = 'canceled', decline_reason = ?, checkout_by = NULL, checkout_hash = NULL, updated_at = ?, change_id = ? WHERE id = ? AND status = 'authorized' AND checkout_by IS NOT NULL")
        .bind(reason, v.now(), change, p.id),
      eventStmt(v, p.org_id, CARDS_EVENT_TYPES.spendDeclined, cardsUrn("payment", p.id), { ...base, reason }, guard),
      auditStmt(v, { orgId: p.org_id, actor, action: "payment.canceled", target: p.id, detail: { reason } }, guard, p.trace_id),
    ]);
    if (!update?.meta.changes) throw new VaultError("in_flight", "The checkout is being sent; try again in a moment");
    return;
  }
  if (p.status === "awaiting_approval" && p.provider_ref) {
    try {
      await v.provider.cancelAuthorization(p.provider_ref);
    } catch (err) {
      if (err instanceof AlreadyPaying) throw new VaultError("already_paying", "The card holder's device already started paying");
      throw new VaultError("provider_unavailable", "The card provider could not be reached; try again");
    }
    await transition(v, p, "canceled", reason, actor);
  }
}

// ---- the checkout ------------------------------------------------------------

const HeaderValue = z.string().max(8192);
export const CheckoutBody = z
  .object({
    psp: z.string().regex(/^[a-z0-9_-]{2,40}$/),
    request: z
      .object({
        url: z.string().url().max(2048).refine((u) => new URL(u).protocol === "https:", "must be https"),
        method: z.enum(["POST", "PUT", "PATCH", "GET"]),
        headers: z.record(z.string().max(200), HeaderValue).refine((h) => Object.keys(h).length <= 50, "too many headers"),
        body: z.string().max(65_536),
      })
      .strict(),
  })
  .strict();
export type CheckoutBody = z.infer<typeof CheckoutBody>;

/** What the checkout endpoints answer: where the payment stands, and, once approved, the processor's answer to replay. */
export interface CheckoutAnswer {
  paymentId: string;
  status: PaymentStatus;
  approvalUrl: string | null;
  declineReason: DeclineReason | null;
  /** Passed through from the provider once, never stored. */
  response: ProcessorResponse | null;
}

async function paymentByCredential(v: Vault, paymentId: string, credential: string): Promise<PaymentDbRow> {
  const p = await v.db.prepare("SELECT * FROM payment WHERE id = ?").bind(paymentId).first<PaymentDbRow>();
  // One answer for a missing payment and a wrong credential.
  if (!p?.checkout_hash || !constantTimeEqual(p.checkout_hash, await sha256Hex(credential))) throw new VaultError("not_found", "No such checkout");
  return p;
}

/**
 * The agent's browser paused a checkout at the merchant's payment processor
 * with the provider's placeholder card; this hands the paused request to the
 * provider for the reserved payment. Sent once: the claim clears the window,
 * so a second send is refused. The request is forwarded, never stored or
 * logged, and the vault never fetches its URL itself.
 */
export async function sendCheckout(v: Vault, paymentId: string, credential: string, body: CheckoutBody): Promise<CheckoutAnswer> {
  const p = await paymentByCredential(v, paymentId, credential);
  const claim = await v.db
    .prepare(
      `UPDATE payment SET checkout_by = NULL, updated_at = ? WHERE id = ? AND status = 'authorized' AND checkout_by > ?
         AND EXISTS (SELECT 1 FROM card_grant g JOIN card c ON c.id = g.card_id WHERE g.id = payment.grant_id AND g.status = 'active' AND g.expires_at > ? AND c.status = 'active')`,
    )
    .bind(v.now(), p.id, v.now(), v.now())
    .run();
  if (!claim.meta.changes) throw new VaultError("checkout_closed", p.status === "authorized" && p.checkout_by === null ? "This checkout was already sent" : "This payment can no longer be checked out");
  const sent: PaymentDbRow = { ...p, checkout_by: null };
  const card = (await v.db.prepare("SELECT * FROM card WHERE id = ?").bind(p.card_id).first<CardRow>())!;
  const grant = (await v.db.prepare("SELECT * FROM card_grant WHERE id = ?").bind(p.grant_id).first<GrantRow>())!;
  const system: Actor = { type: "agent", id: p.agent_id };
  let state: AuthorizationState;
  try {
    state = await v.provider.authorize({
      providerUserId: card.provider_user_id,
      providerCardId: card.provider_card_id,
      checkoutOrigin: `https://${p.merchant}`,
      description: p.description,
      amount: p.amount,
      currency: p.currency,
      request: { psp: body.psp, ...body.request },
      categories: v.provider.categoryLocks ? (JSON.parse(grant.categories) as string[]) : [],
    });
  } catch (err) {
    if (err instanceof ProviderRefused) {
      await transition(v, sent, "declined", "provider_refused", system);
      return answer(v, p.id, null);
    }
    // Nobody can say whether the provider started anything: the amount stays reserved until a person or the provider settles it.
    log.error("sending a checkout to the provider failed", { payment: p.id, ...errorFields(err) });
    await transition(v, sent, "unconfirmed", null, system);
    throw new VaultError("provider_unavailable", "The card provider could not be reached; the payment is unconfirmed");
  }
  await applyState(v, sent, state, system);
  return answer(v, p.id, state.status === "approved" ? state.response : null);
}

/** Read where a sent checkout stands; once approved, the processor's answer the browser replays. */
export async function readCheckout(v: Vault, paymentId: string, credential: string): Promise<CheckoutAnswer> {
  const p = await paymentByCredential(v, paymentId, credential);
  if (!p.provider_ref || !["awaiting_approval", "approved", "settled", "unconfirmed"].includes(p.status)) return answer(v, p.id, null);
  let state: AuthorizationState;
  try {
    state = await v.provider.readAuthorization(p.provider_ref);
  } catch (err) {
    if (err instanceof SlowDown) throw new VaultError("slow_down", "Read again later", err.retryAfterSeconds);
    throw new VaultError("provider_unavailable", "The card provider could not be reached; try again");
  }
  await applyState(v, p, state, { type: "system", id: CARDS_APP });
  return answer(v, p.id, state.status === "approved" ? state.response : null);
}

async function answer(v: Vault, paymentId: string, response: ProcessorResponse | null): Promise<CheckoutAnswer> {
  const p = (await v.db.prepare("SELECT * FROM payment WHERE id = ?").bind(paymentId).first<PaymentDbRow>())!;
  return { paymentId: p.id, status: p.status, approvalUrl: p.status === "awaiting_approval" ? p.approval_url : null, declineReason: p.decline_reason, response: PAID.includes(p.status) ? response : null };
}

async function applyState(v: Vault, p: PaymentDbRow, s: AuthorizationState, actor: Actor): Promise<void> {
  const set = { providerRef: s.providerRef };
  switch (s.status) {
    case "awaiting_approval":
      if (p.status !== "awaiting_approval") await transition(v, p, "awaiting_approval", null, actor, { ...set, approvalUrl: s.approvalUrl });
      return;
    case "approved":
      await transition(v, p, s.settled === true ? "settled" : s.settled === false ? "declined" : "approved", s.settled === false ? "processor_declined" : null, actor, set);
      return;
    case "declined":
      await transition(v, p, s.declineReason === "canceled" ? "canceled" : "declined", s.declineReason === "canceled" ? "canceled" : (s.declineReason ?? "provider_refused"), actor, set);
      return;
    case "expired":
      await transition(v, p, "expired", "expired", actor, set);
      return;
    case "unconfirmed":
      if (p.status !== "unconfirmed") await transition(v, p, "unconfirmed", null, actor, set);
      return;
  }
}

// ---- the provider's webhooks -------------------------------------------------

/** Apply one verified provider event, once. Returns false for a duplicate. */
export async function applyProviderEvent(v: Vault, e: ProviderEvent): Promise<boolean> {
  const seen = await v.db.prepare("SELECT 1 AS x FROM received_event WHERE source = 'provider' AND id = ?").bind(e.id).first();
  if (seen) return false;
  if (e.kind === "session") {
    const en = await v.db.prepare("SELECT * FROM enrollment WHERE provider = ? AND provider_session_id = ?").bind(v.provider.id, e.sessionId).first<EnrollmentRow>();
    if (en?.status === "pending") await syncEnrollment(v, en);
  } else if (e.kind === "authorization") {
    const p = await v.db.prepare("SELECT * FROM payment WHERE provider_ref = ?").bind(e.providerRef).first<PaymentDbRow>();
    if (p) {
      const system: Actor = { type: "system", id: CARDS_APP };
      if (e.status === "approved") await transition(v, p, "approved", null, system);
      else if (e.status === "settled") await transition(v, p, "settled", null, system);
      else if (e.status === "not_settled") await transition(v, p, "declined", "processor_declined", system);
      else if (e.status === "expired") await transition(v, p, "expired", "expired", system);
      else if (e.status === "unconfirmed") await transition(v, p, "unconfirmed", null, system);
      else await transition(v, p, e.declineReason === "canceled" ? "canceled" : "declined", e.declineReason ?? "provider_refused", system);
    }
  }
  await v.db.prepare("INSERT OR IGNORE INTO received_event (source, id, received_at) VALUES ('provider', ?, ?)").bind(e.id, v.now()).run();
  return true;
}

// ---- Accounts' lifecycle events ------------------------------------------------

const AccountsEnvelope = z.object({ id: z.string().min(1).max(200), source: z.literal("adm://accounts"), type: z.string(), orgid: z.string().min(1), data: z.unknown() });

/**
 * One of Accounts' lifecycle events (ADR 0036): grants end at once, and what
 * the event takes away (a member's cards in that workspace, a workspace's
 * cards, a person's cards everywhere) leaves the vault. Returns false for an
 * event already applied, or one the vault does not act on.
 */
export async function applyAccountsEvent(v: Vault, raw: unknown): Promise<boolean> {
  const env = AccountsEnvelope.safeParse(raw);
  if (!env.success) return false;
  const e = env.data;
  const seen = await v.db.prepare("SELECT 1 AS x FROM received_event WHERE source = 'accounts' AND id = ?").bind(e.id).first();
  if (seen) return false;
  const schema = (ACCOUNTS_EVENT_DATA as Record<string, z.ZodTypeAny>)[e.type];
  const parsed = schema?.safeParse(e.data);
  // A payload naming another workspace than its envelope is ignored.
  if (!parsed?.success || (parsed.data as { org?: string }).org !== e.orgid) return false;
  const data = parsed.data as Record<string, string>;
  const org = e.orgid;
  const actor: Actor = { type: "system", id: "accounts" };
  let acted = true;
  switch (e.type) {
    case ACCOUNTS_EVENT_TYPES.agentRevoked:
      await endGrants(v, { sql: "org_id = ? AND agent_id = ?", binds: [org, data.agentId] }, "agent_revoked", actor);
      break;
    case ACCOUNTS_EVENT_TYPES.installationRemoved:
      // Removing the vault (or Govern, which vouches for every agent) ends every grant in the workspace.
      if (data.appId === CARDS_APP || data.appId === "govern") await endGrants(v, { sql: "org_id = ?", binds: [org] }, "installation_removed", actor);
      else acted = false;
      break;
    case ACCOUNTS_EVENT_TYPES.memberRemoved:
      await memberLeft(v, org, data.userId!, actor);
      break;
    case ACCOUNTS_EVENT_TYPES.organizationDeleted:
      await organizationDeleted(v, org, actor);
      break;
    case ACCOUNTS_EVENT_TYPES.personErased:
      await personErased(v, org, data.userId!, actor);
      break;
    default:
      acted = false;
  }
  await v.db.prepare("INSERT OR IGNORE INTO received_event (source, id, received_at) VALUES ('accounts', ?, ?)").bind(e.id, v.now()).run();
  return acted;
}

/** A person left a workspace: their own cards stop paying for its agents, and the workspace cards they added leave with them (they sit in their account at the provider). */
async function memberLeft(v: Vault, org: string, userId: string, actor: Actor): Promise<void> {
  await endGrants(v, { sql: "org_id = ? AND card_id IN (SELECT id FROM card WHERE owner_kind = 'person' AND owner_id = ?)", binds: [org, userId] }, "member_removed", actor);
  const { results } = await v.db.prepare("SELECT * FROM card WHERE owner_kind = 'org' AND owner_id = ? AND added_by = ? AND status = 'active'").bind(org, userId).all<CardRow>();
  for (const c of results) await removeCardRow(v, c, "member_removed", org, actor);
  await disconnectUnused(v, results.map((c) => c.provider_user_id));
}

async function organizationDeleted(v: Vault, org: string, actor: Actor): Promise<void> {
  await endGrants(v, { sql: "org_id = ?", binds: [org] }, "organization_deleted", actor);
  const { results } = await v.db.prepare("SELECT * FROM card WHERE owner_kind = 'org' AND owner_id = ?").bind(org).all<CardRow>();
  for (const c of results.filter((c) => c.status === "active")) await removeCardRow(v, c, "organization_deleted", org, actor);
  // The workspace is gone: its card references and hosted pages go with it. Payments and the audit log stay as its record.
  await v.db.batch([
    v.db.prepare("DELETE FROM card WHERE owner_kind = 'org' AND owner_id = ?").bind(org),
    v.db.prepare("DELETE FROM enrollment WHERE owner_kind = 'org' AND owner_id = ?").bind(org),
    v.db.prepare("DELETE FROM vault_user WHERE owner_kind = 'org' AND owner_id = ?").bind(org),
  ]);
  await disconnectUnused(v, results.map((c) => c.provider_user_id));
}

/**
 * A person deleted their account (ADR 0020): every grant on their cards ends,
 * in every workspace, and their card references, hosted pages and handle are
 * deleted. The provider is asked to end its connection to their account there
 * when no other owner's card still rests on it; their cards stay theirs at the
 * provider. Arrives once per workspace they were in; the first does the work.
 */
async function personErased(v: Vault, org: string, userId: string, actor: Actor): Promise<void> {
  const { results } = await v.db.prepare("SELECT * FROM card WHERE owner_kind = 'person' AND owner_id = ?").bind(userId).all<CardRow>();
  for (const c of results.filter((c) => c.status === "active")) await removeCardRow(v, c, "person_erased", org, actor);
  const { results: linked } = await v.db.prepare("SELECT provider_user_id FROM enrollment WHERE owner_kind = 'person' AND owner_id = ? AND provider_user_id IS NOT NULL").bind(userId).all<{ provider_user_id: string }>();
  await v.db.batch([
    v.db.prepare("DELETE FROM card WHERE owner_kind = 'person' AND owner_id = ?").bind(userId),
    v.db.prepare("DELETE FROM enrollment WHERE owner_kind = 'person' AND owner_id = ?").bind(userId),
    v.db.prepare("DELETE FROM vault_user WHERE owner_kind = 'person' AND owner_id = ?").bind(userId),
  ]);
  await disconnectUnused(v, [...results.map((c) => c.provider_user_id), ...linked.map((l) => l.provider_user_id)]);
}

/** Ask the provider to forget each account no active card of anyone still rests on. Failures are logged; the cards are already gone here. */
async function disconnectUnused(v: Vault, providerUserIds: readonly string[]): Promise<void> {
  for (const id of new Set(providerUserIds)) {
    const still = await v.db.prepare("SELECT 1 AS x FROM card WHERE provider = ? AND provider_user_id = ? AND status = 'active' LIMIT 1").bind(v.provider.id, id).first();
    if (still) continue;
    try {
      await v.provider.disconnect(id);
    } catch (err) {
      log.error("disconnecting a provider account failed", errorFields(err));
    }
  }
}

// ---- the sweep -----------------------------------------------------------------

/** Run every minute: grants past their end, checkouts never sent, sends with no answer, payments the provider may have finished, pages left open. */
export async function sweep(v: Vault): Promise<{ grants: number; payments: number }> {
  const now = v.now();
  const system: Actor = { type: "system", id: CARDS_APP };
  let grants = 0;
  const { results: due } = await v.db.prepare("SELECT * FROM card_grant WHERE status = 'active' AND expires_at <= ? LIMIT 200").bind(now).all<GrantRow>();
  for (const g of due) if (await endGrant(v, g, "expired", "expired", system)) grants++;
  let payments = 0;
  const { results: unsent } = await v.db.prepare("SELECT * FROM payment WHERE status = 'authorized' AND checkout_by IS NOT NULL AND checkout_by <= ? LIMIT 200").bind(now).all<PaymentDbRow>();
  for (const p of unsent) if (await transition(v, p, "expired", "expired", system, { clearCheckout: true })) payments++;
  const { results: stuck } = await v.db.prepare("SELECT * FROM payment WHERE status = 'authorized' AND checkout_by IS NULL AND updated_at <= ? LIMIT 50").bind(now - SUBMIT_STUCK_MS).all<PaymentDbRow>();
  for (const p of stuck) if (await transition(v, p, "unconfirmed", null, system)) payments++;
  // The provider ends an unanswered authorization after 15 minutes; read the ones a lost webhook left behind.
  const { results: waiting } = await v.db.prepare("SELECT * FROM payment WHERE status = 'awaiting_approval' AND updated_at <= ? LIMIT 20").bind(now - 20 * 60_000).all<PaymentDbRow>();
  for (const p of waiting) {
    try {
      await applyState(v, p, await v.provider.readAuthorization(p.provider_ref!), system);
      payments++;
    } catch (err) {
      log.warn("reading an unanswered authorization failed", { payment: p.id, ...errorFields(err) });
    }
  }
  await v.db.prepare("UPDATE enrollment SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?").bind(now).run();
  await v.db.prepare("DELETE FROM received_event WHERE received_at < ?").bind(now - 30 * 24 * 3600_000).run();
  return { grants, payments };
}
