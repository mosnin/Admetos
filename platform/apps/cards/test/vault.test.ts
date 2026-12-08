import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, CARDS_EVENT_DATA, CARDS_EVENT_TYPES } from "@admetos/contracts";
import { agentGrants, applyAccountsEvent, cancelPayment, getPayment, pay, PERIOD_MS, readCheckout, sendCheckout, sweep, VaultError, CHECKOUT_WINDOW_MS } from "../src/vault.js";
import { ADA, AGENT, BOB, ORG, OTHER_AGENT, OTHER_ORG, PAUSED, PERSONAL, WORKSPACE, world, type World } from "./harness.js";

const args = (grantId: string, over: Record<string, unknown> = {}) => ({ grantId, merchantDomain: "shop.example", amount: 1_200, currency: "USD", description: "Two notebooks", idempotencyKey: "order-0001", ...over });
const who = { orgId: ORG, agentId: AGENT.id };

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof VaultError) return err.code;
    throw err;
  }
  throw new Error("expected a refusal");
}

let n = 0;
function accounts(type: string, data: Record<string, unknown>, org = ORG) {
  return { id: `evt_${++n}`, source: "adm://accounts", type, orgid: org, data: { org, by: "usr_admin001", ...data } };
}

async function paidThrough(w: World, grantId: string, over: Record<string, unknown> = {}) {
  const r = await pay(w.vault, who, args(grantId, over), null);
  return r;
}

describe("adding cards", () => {
  it("adds the card a hosted page hands over, with display data only", async () => {
    const w = await world();
    const cardId = await w.addCard();
    const view = await w.service.view(PERSONAL);
    expect(view.cards).toEqual([expect.objectContaining({ id: cardId, brand: "visa", last4: "1234", expMonth: 4, expYear: 2031, nickname: null })]);
    expect(w.outbox().map((e) => e.type)).toEqual([CARDS_EVENT_TYPES.cardAdded]);
    expect(w.audit().map((a) => a.action)).toEqual(["card.enrollment_started", "card.added"]);
  });

  it("gives the provider a random handle, never the owner's id", async () => {
    const w = await world();
    await w.service.startEnrollment(PERSONAL, ORG, ADA);
    const [s] = [...w.fake.sessions.values()];
    expect(s!.handle).toMatch(/^adm_[A-Za-z0-9]{32}$/);
    expect(s!.handle).not.toContain(ADA);
  });

  it("adds nothing for a page that expired, and stops reading it", async () => {
    const w = await world();
    const started = await w.service.startEnrollment(PERSONAL, ORG, ADA);
    if (!started.ok) throw new Error();
    w.fake.expireEnrollment(new URL(started.value.url).searchParams.get("vs")!);
    expect((await w.service.view(PERSONAL)).cards).toEqual([]);
    expect(w.raw.prepare("SELECT status FROM enrollment").get()).toEqual({ status: "expired" });
  });

  it("keeps a page open between the passkey linking it and the card landing", async () => {
    const w = await world();
    const started = await w.service.startEnrollment(PERSONAL, ORG, ADA);
    if (!started.ok) throw new Error();
    const sessionId = new URL(started.value.url).searchParams.get("vs")!;
    const { providerCardId } = w.fake.completeEnrollment(sessionId, { brand: "visa", last4: "1234", expMonth: 4, expYear: 2031 });
    const session = w.fake.sessions.get(sessionId) as unknown as { cardId: string | null };
    session.cardId = null;
    expect((await w.service.view(PERSONAL)).cards).toEqual([]);
    expect(w.raw.prepare("SELECT status FROM enrollment").get()).toEqual({ status: "pending" });
    session.cardId = providerCardId;
    expect((await w.service.view(PERSONAL)).cards).toHaveLength(1);
  });

  it("limits how many pages an owner opens in an hour", async () => {
    const w = await world();
    for (let i = 0; i < 10; i++) expect((await w.service.startEnrollment(PERSONAL, ORG, ADA)).ok).toBe(true);
    const r = await w.service.startEnrollment(PERSONAL, ORG, ADA);
    expect(r).toMatchObject({ ok: false, code: "too_many" });
  });

  it("keeps one owner's cards from another", async () => {
    const w = await world();
    await w.addCard(PERSONAL);
    expect((await w.service.view({ kind: "person", userId: BOB })).cards).toEqual([]);
    expect((await w.service.view(WORKSPACE)).cards).toEqual([]);
    const r = await w.service.removeCard({ kind: "person", userId: BOB }, (await w.service.view(PERSONAL)).cards[0]!.id, ORG, BOB);
    expect(r).toMatchObject({ ok: false, code: "not_found" });
  });
});

describe("grants", () => {
  it("refuses limits a payment could not fit, end dates in the past, and category locks the provider lacks", async () => {
    const w = await world({ categoryLocks: false });
    const cardId = await w.addCard();
    const base = { currency: "USD", perPayment: 100, periodLimit: 1_000, period: "day", merchants: [], categories: [], expiresAt: new Date(w.clock.t + 3600_000).toISOString() };
    const grant = (limits: Record<string, unknown>) => w.service.grant(PERSONAL, { cardId, orgId: ORG, agentId: AGENT.id, limits: { ...base, ...limits } as never }, ADA);
    expect(await grant({ perPayment: 2_000 })).toMatchObject({ ok: false, code: "invalid" });
    expect(await grant({ expiresAt: new Date(w.clock.t - 1).toISOString() })).toMatchObject({ ok: false, code: "invalid" });
    expect(await grant({ categories: ["travel"] })).toMatchObject({ ok: false, code: "unsupported" });
    expect(await grant({})).toMatchObject({ ok: true });
  });

  it("replaces an agent's grant on a card rather than stacking a second", async () => {
    const w = await world();
    const cardId = await w.addCard();
    const first = await w.grant(cardId);
    const second = await w.grant(cardId, { perPayment: 100, periodLimit: 100 });
    const view = await w.service.view(PERSONAL);
    expect(view.grants.map((g) => g.id)).toEqual([second]);
    expect(w.raw.prepare("SELECT status, ended_reason FROM card_grant WHERE id = ?").get(first)).toEqual({ status: "revoked", ended_reason: "revoked" });
    expect(w.outbox().filter((e) => e.type === CARDS_EVENT_TYPES.grantChanged)).toHaveLength(3);
  });

  it("keeps a workspace card to its own workspace's agents", async () => {
    const w = await world();
    const cardId = await w.addCard(WORKSPACE);
    await expect(w.grant(cardId, {}, { owner: WORKSPACE, orgId: OTHER_ORG })).rejects.toThrow(/not_found/);
  });

  it("tells an agent only the grants it holds, with what is left", async () => {
    const w = await world();
    const cardId = await w.addCard();
    const grantId = await w.grant(cardId);
    await w.grant(cardId, {}, { agentId: OTHER_AGENT.id });
    await paidThrough(w, grantId);
    const mine = await agentGrants(w.vault, ORG, AGENT.id);
    expect(mine).toEqual([expect.objectContaining({ grantId, card: { brand: "visa", last4: "1234", nickname: null }, remaining: 8_800 })]);
    expect(await agentGrants(w.vault, OTHER_ORG, AGENT.id)).toEqual([]);
  });
});

describe("pay", () => {
  it("reserves within the grant and answers a one-time checkout", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    expect(r).toMatchObject({ status: "authorized", amount: 1_200, currency: "USD", merchant: "shop.example" });
    expect(r.checkoutUrl).toBe(`https://cards.test/v1/payments/${r.paymentId}/checkout`);
    expect(r.checkoutToken).toMatch(/^chk_/);
    // Only the hash of the credential is kept.
    const row = w.raw.prepare("SELECT checkout_hash FROM payment").get() as { checkout_hash: string };
    expect(row.checkout_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(w.raw.prepare("SELECT * FROM payment").all())).not.toContain(r.checkoutToken!);
    expect(w.outbox().at(-1)).toMatchObject({ type: CARDS_EVENT_TYPES.spendRequested, data: { amount: 1_200, currency: "USD", grantId, agentId: AGENT.id } });
  });

  it("refuses what the grant does not cover", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard(), { merchants: ["shop.example"] });
    expect(await refused(paidThrough(w, grantId, { currency: "EUR" }))).toBe("currency_mismatch");
    expect(await refused(paidThrough(w, grantId, { amount: 5_001 }))).toBe("over_payment_limit");
    expect(await refused(paidThrough(w, grantId, { merchantDomain: "elsewhere.example" }))).toBe("merchant_not_allowed");
    expect(await refused(pay(w.vault, { orgId: ORG, agentId: OTHER_AGENT.id }, args(grantId), null))).toBe("not_found");
    expect(await refused(pay(w.vault, { orgId: OTHER_ORG, agentId: AGENT.id }, args(grantId), null))).toBe("not_found");
    expect(await refused(paidThrough(w, grantId, { amount: 12.5 }))).toBe("invalid");
  });

  it("holds the period limit across payments, and frees it as the period rolls", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    await paidThrough(w, grantId, { amount: 5_000, idempotencyKey: "order-0001" });
    await paidThrough(w, grantId, { amount: 4_000, idempotencyKey: "order-0002" });
    expect(await refused(paidThrough(w, grantId, { amount: 1_001, idempotencyKey: "order-0003" }))).toBe("over_period_limit");
    expect((await paidThrough(w, grantId, { amount: 1_000, idempotencyKey: "order-0004" })).status).toBe("authorized");
    w.clock.t += PERIOD_MS.day + 1;
    // The old checkouts expired unsent: they no longer count either way.
    await sweep(w.vault);
    expect((await paidThrough(w, grantId, { amount: 5_000, idempotencyKey: "order-0005" })).status).toBe("authorized");
  });

  it("never lets two payments racing both fit where only one does", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard(), { perPayment: 6_000, periodLimit: 10_000 });
    const results = await Promise.allSettled([1, 2, 3, 4].map((i) => paidThrough(w, grantId, { amount: 6_000, idempotencyKey: `race-000${i}` })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((w.raw.prepare("SELECT SUM(amount) AS s FROM payment").get() as { s: number }).s).toBe(6_000);
  });

  it("answers the same key with the same payment, and refuses it for another", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const a = await paidThrough(w, grantId);
    const b = await paidThrough(w, grantId);
    expect(b.paymentId).toBe(a.paymentId);
    expect(b.checkoutToken).not.toBe(a.checkoutToken);
    expect(await refused(paidThrough(w, grantId, { amount: 1_300 }))).toBe("idempotency_conflict");
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM payment").get()).toEqual({ n: 1 });
    // The first credential no longer opens the checkout; the latest does.
    expect(await refused(sendCheckout(w.vault, a.paymentId, a.checkoutToken!, PAUSED))).toBe("not_found");
  });

  it("refuses an ended grant and a removed card", async () => {
    const w = await world();
    const cardId = await w.addCard();
    const grantId = await w.grant(cardId, { expiresAt: new Date(w.clock.t + 60_000).toISOString() });
    w.clock.t += 61_000;
    expect(await refused(paidThrough(w, grantId))).toBe("grant_ended");
    const again = await w.grant(cardId);
    await w.service.removeCard(PERSONAL, cardId, ORG, ADA);
    expect(await refused(paidThrough(w, again))).toBe("grant_ended");
  });
});

describe("the checkout", () => {
  it("is sent once, waits for the card holder, then hands back the processor's answer", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    const sent = await sendCheckout(w.vault, r.paymentId, r.checkoutToken!, PAUSED);
    expect(sent).toMatchObject({ status: "awaiting_approval", response: null });
    expect(sent.approvalUrl).toMatch(/^https:\/\/vault\.fake\.invalid\/authorize/);
    const [ref, auth] = [...w.fake.authorizations.entries()][0]!;
    expect(auth.input).toMatchObject({ checkoutOrigin: "https://shop.example", amount: 1_200, currency: "USD", request: { psp: "stripe", url: PAUSED.request.url } });
    expect(await refused(sendCheckout(w.vault, r.paymentId, r.checkoutToken!, PAUSED))).toBe("checkout_closed");

    w.fake.decide(ref, "approve");
    const read = await readCheckout(w.vault, r.paymentId, r.checkoutToken!);
    expect(read).toMatchObject({ status: "approved", response: { status: 200 } });
    // The processor's answer is handed over, never kept.
    expect(JSON.stringify(w.raw.prepare("SELECT * FROM payment").all())).not.toContain("tok_");
    expect(w.outbox().map((e) => e.type)).toContain(CARDS_EVENT_TYPES.spendSettled);
  });

  it("records a decline and frees the reservation", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId, { amount: 5_000 });
    await sendCheckout(w.vault, r.paymentId, r.checkoutToken!, PAUSED);
    w.fake.decide([...w.fake.authorizations.keys()][0]!, "decline");
    expect(await readCheckout(w.vault, r.paymentId, r.checkoutToken!)).toMatchObject({ status: "declined", declineReason: "card_holder_declined" });
    expect(w.outbox().at(-1)).toMatchObject({ type: CARDS_EVENT_TYPES.spendDeclined, data: { reason: "card_holder_declined" } });
    expect((await agentGrants(w.vault, ORG, AGENT.id))[0]!.remaining).toBe(10_000);
  });

  it("declines when the provider refuses, and leaves the amount reserved when nobody can say what happened", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const a = await paidThrough(w, grantId, { idempotencyKey: "order-0001" });
    w.fake.nextAuthorize({ refuse: "invalid_request" });
    expect(await sendCheckout(w.vault, a.paymentId, a.checkoutToken!, PAUSED)).toMatchObject({ status: "declined", declineReason: "provider_refused" });
    const b = await paidThrough(w, grantId, { idempotencyKey: "order-0002" });
    w.fake.nextAuthorize("unreachable");
    expect(await refused(sendCheckout(w.vault, b.paymentId, b.checkoutToken!, PAUSED))).toBe("provider_unavailable");
    expect((await getPayment(w.vault, ORG, b.paymentId)).status).toBe("unconfirmed");
    expect((await agentGrants(w.vault, ORG, AGENT.id))[0]!.remaining).toBe(10_000 - 1_200);
  });

  it("refuses a wrong credential the same way as a missing payment", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    expect(await refused(sendCheckout(w.vault, r.paymentId, "chk_wrongwrongwrongwrongwrong", PAUSED))).toBe("not_found");
    expect(await refused(sendCheckout(w.vault, "cpy_missing000000000", r.checkoutToken!, PAUSED))).toBe("not_found");
  });

  it("closes after 15 minutes unsent", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    w.clock.t += CHECKOUT_WINDOW_MS + 1;
    expect(await refused(sendCheckout(w.vault, r.paymentId, r.checkoutToken!, PAUSED))).toBe("checkout_closed");
    await sweep(w.vault);
    expect((await getPayment(w.vault, ORG, r.paymentId)).status).toBe("expired");
  });

  it("refuses a checkout once the grant was revoked", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    await w.service.revokeGrant(PERSONAL, grantId, ADA);
    expect((await getPayment(w.vault, ORG, r.paymentId)).status).toBe("canceled");
    expect(await refused(sendCheckout(w.vault, r.paymentId, r.checkoutToken!, PAUSED))).toBe("not_found");
  });
});

describe("cancel_payment", () => {
  it("cancels an unsent payment and withdraws one waiting on the card holder", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const a = await paidThrough(w, grantId, { idempotencyKey: "order-0001" });
    expect((await cancelPayment(w.vault, ORG, a.paymentId, { type: "agent", id: AGENT.id }, AGENT.id)).status).toBe("canceled");
    const b = await paidThrough(w, grantId, { idempotencyKey: "order-0002" });
    await sendCheckout(w.vault, b.paymentId, b.checkoutToken!, PAUSED);
    expect((await cancelPayment(w.vault, ORG, b.paymentId, { type: "person", id: ADA })).status).toBe("canceled");
    expect([...w.fake.authorizations.values()][0]!.status).toBe("declined");
  });

  it("cannot take back what the card holder's device started paying", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    await sendCheckout(w.vault, r.paymentId, r.checkoutToken!, PAUSED);
    w.fake.startPaying([...w.fake.authorizations.keys()][0]!);
    expect(await refused(cancelPayment(w.vault, ORG, r.paymentId, { type: "agent", id: AGENT.id }, AGENT.id))).toBe("already_paying");
  });

  it("keeps another agent's payment out of reach", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    expect(await refused(cancelPayment(w.vault, ORG, r.paymentId, { type: "agent", id: OTHER_AGENT.id }, OTHER_AGENT.id))).toBe("not_found");
    expect(await refused(getPayment(w.vault, OTHER_ORG, r.paymentId))).toBe("not_found");
  });
});

describe("the provider's webhooks", () => {
  async function deliver(w: World, body: string, headers: Headers) {
    return w.app.request("https://cards.test/v1/provider/webhook", { method: "POST", headers, body });
  }

  it("settles a payment once, however often the event arrives", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    await sendCheckout(w.vault, r.paymentId, r.checkoutToken!, PAUSED);
    const ref = [...w.fake.authorizations.keys()][0]!;
    const approved = await w.fake.webhook("checkout_authorization.approved", { authorization_id: ref, status: "approved" }, { id: "evt_a1" });
    const settled = await w.fake.webhook("checkout_authorization.settled", { authorization_id: ref, settlement: { status: "settled" } }, { id: "evt_a2" });
    for (const d of [approved, settled, settled]) expect((await deliver(w, d.body, d.headers)).status).toBe(200);
    expect((await getPayment(w.vault, ORG, r.paymentId)).status).toBe("settled");
    expect(w.outbox().filter((e) => e.type === CARDS_EVENT_TYPES.spendSettled)).toHaveLength(1);
  });

  it("refuses an unsigned or stale delivery", async () => {
    const w = await world();
    const d = await w.fake.webhook("vault.session_linked", { vault_session_id: "vs_x" });
    expect((await deliver(w, d.body.replace("vs_x", "vs_y"), d.headers)).status).toBe(401);
    const stale = await w.fake.webhook("vault.session_linked", { vault_session_id: "vs_x" }, { at: w.clock.t - 600_000 });
    expect((await deliver(w, stale.body, stale.headers)).status).toBe(401);
    expect((await deliver(w, d.body, new Headers({ "content-type": "application/json" }))).status).toBe(401);
  });

  it("adds a card when the provider says a page linked", async () => {
    const w = await world();
    const started = await w.service.startEnrollment(PERSONAL, ORG, ADA);
    if (!started.ok) throw new Error();
    const sessionId = new URL(started.value.url).searchParams.get("vs")!;
    w.fake.completeEnrollment(sessionId, { brand: "mastercard", last4: "5678", expMonth: 1, expYear: 2030 });
    const d = await w.fake.webhook("vault.session_linked", { vault_session_id: sessionId, user_id: "usr_x" });
    expect((await deliver(w, d.body, d.headers)).status).toBe(200);
    expect(w.raw.prepare("SELECT brand, last4 FROM card").all()).toEqual([{ brand: "mastercard", last4: "5678" }]);
  });
});

describe("Accounts' lifecycle events", () => {
  it("ends a revoked agent's grants at once and cancels what it had not sent", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await paidThrough(w, grantId);
    expect(await applyAccountsEvent(w.vault, accounts(ACCOUNTS_EVENT_TYPES.agentRevoked, { agentId: AGENT.id }))).toBe(true);
    expect(w.raw.prepare("SELECT status, ended_reason FROM card_grant").get()).toEqual({ status: "revoked", ended_reason: "agent_revoked" });
    expect((await getPayment(w.vault, ORG, r.paymentId)).status).toBe("canceled");
    expect(await refused(paidThrough(w, grantId, { idempotencyKey: "order-0002" }))).toBe("grant_ended");
  });

  it("ignores a payload naming another workspace than its envelope, and repeats", async () => {
    const w = await world();
    await w.grant(await w.addCard());
    const e = accounts(ACCOUNTS_EVENT_TYPES.agentRevoked, { agentId: AGENT.id });
    expect(await applyAccountsEvent(w.vault, { ...e, orgid: OTHER_ORG })).toBe(false);
    expect(w.raw.prepare("SELECT status FROM card_grant").get()).toEqual({ status: "active" });
    expect(await applyAccountsEvent(w.vault, e)).toBe(true);
    expect(await applyAccountsEvent(w.vault, e)).toBe(false);
  });

  it("ends every grant when the vault or Govern is removed, and nothing for another app", async () => {
    const w = await world();
    await w.grant(await w.addCard());
    expect(await applyAccountsEvent(w.vault, accounts(ACCOUNTS_EVENT_TYPES.installationRemoved, { appId: "operate", installationId: "ins_00000001" }))).toBe(false);
    expect(await applyAccountsEvent(w.vault, accounts(ACCOUNTS_EVENT_TYPES.installationRemoved, { appId: "cards", installationId: "ins_00000002" }))).toBe(true);
    expect(w.raw.prepare("SELECT ended_reason FROM card_grant").get()).toEqual({ ended_reason: "installation_removed" });
  });

  it("takes a member's cards out of the workspace they left, and only that one", async () => {
    const w = await world();
    const personal = await w.addCard(PERSONAL, { last4: "1111" });
    // Ada adds the workspace card from the same account at the provider, as its passkey links it.
    const { provider_user_id } = w.raw.prepare("SELECT provider_user_id FROM card").get() as { provider_user_id: string };
    const shared = await w.addCard(WORKSPACE, { last4: "2222", providerUserId: provider_user_id });
    await w.grant(personal);
    await w.grant(personal, {}, { orgId: OTHER_ORG });
    await w.grant(shared, {}, { owner: WORKSPACE });
    await applyAccountsEvent(w.vault, accounts(ACCOUNTS_EVENT_TYPES.memberRemoved, { memberId: "mem_00000001", userId: ADA, role: "admin", reason: "removed" }));
    const grants = w.raw.prepare("SELECT org_id, status FROM card_grant ORDER BY created_at").all();
    expect(grants).toEqual([
      { org_id: ORG, status: "revoked" },
      { org_id: OTHER_ORG, status: "active" },
      { org_id: ORG, status: "revoked" },
    ]);
    expect((await w.service.view(PERSONAL)).cards.map((c) => c.id)).toEqual([personal]);
    expect((await w.service.view(WORKSPACE)).cards).toEqual([]);
    // Ada's account at the provider still holds her own card here: it stays connected.
    expect(w.fake.disconnected).toEqual([]);
  });

  it("disconnects a provider account no card here rests on any more", async () => {
    const w = await world();
    await w.addCard(WORKSPACE, { last4: "2222" });
    await applyAccountsEvent(w.vault, accounts(ACCOUNTS_EVENT_TYPES.memberRemoved, { memberId: "mem_00000001", userId: ADA, role: "admin", reason: "left" }));
    expect(w.fake.disconnected).toHaveLength(1);
  });

  it("erases a person's card references everywhere and asks the provider to forget them", async () => {
    const w = await world();
    const cardId = await w.addCard(PERSONAL);
    await w.grant(cardId);
    await applyAccountsEvent(w.vault, accounts(ACCOUNTS_EVENT_TYPES.personErased, { userId: ADA }));
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM card").get()).toEqual({ n: 0 });
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM enrollment").get()).toEqual({ n: 0 });
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM vault_user").get()).toEqual({ n: 0 });
    expect(w.raw.prepare("SELECT status, ended_reason FROM card_grant").get()).toEqual({ status: "revoked", ended_reason: "person_erased" });
    expect(w.fake.disconnected).toHaveLength(1);
    expect(w.outbox().filter((e) => e.type === CARDS_EVENT_TYPES.cardRemoved)[0]).toMatchObject({ data: { reason: "person_erased" } });
  });

  it("deletes a workspace's cards when the workspace is deleted", async () => {
    const w = await world();
    const shared = await w.addCard(WORKSPACE);
    await w.grant(shared, {}, { owner: WORKSPACE });
    await applyAccountsEvent(w.vault, accounts(ACCOUNTS_EVENT_TYPES.organizationDeleted, {}));
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM card").get()).toEqual({ n: 0 });
    expect(w.raw.prepare("SELECT ended_reason FROM card_grant").get()).toEqual({ ended_reason: "organization_deleted" });
  });
});

describe("events and audit", () => {
  it("carries ids and amounts only, each matching its strict schema", async () => {
    const w = await world();
    const cardId = await w.addCard();
    const grantId = await w.grant(cardId, { merchants: ["shop.example"] });
    const r = await paidThrough(w, grantId);
    await sendCheckout(w.vault, r.paymentId, r.checkoutToken!, PAUSED);
    w.fake.decide([...w.fake.authorizations.keys()][0]!, "approve");
    await readCheckout(w.vault, r.paymentId, r.checkoutToken!);
    await w.service.removeCard(PERSONAL, cardId, ORG, ADA);
    const events = w.outbox();
    expect(new Set(events.map((e) => e.type))).toEqual(new Set(Object.values(CARDS_EVENT_TYPES).filter((t) => t !== CARDS_EVENT_TYPES.spendDeclined)));
    for (const e of events) {
      const schema = CARDS_EVENT_DATA[e.type as keyof typeof CARDS_EVENT_DATA];
      expect(schema.safeParse(e.data).success, e.type).toBe(true);
      const text = JSON.stringify(e.data);
      for (const leak of ["1234", "visa", "shop.example", "Two notebooks", "stripe"]) expect(text, `${e.type} carries ${leak}`).not.toContain(leak);
    }
  });

  it("writes an audit row for every vault change, and the log cannot be edited", async () => {
    const w = await world();
    const cardId = await w.addCard();
    const grantId = await w.grant(cardId);
    await w.service.renameCard(PERSONAL, cardId, "Travel", ORG, ADA);
    await w.service.revokeGrant(PERSONAL, grantId, ADA);
    await w.service.removeCard(PERSONAL, cardId, ORG, ADA);
    expect(w.audit().map((a) => a.action)).toEqual(["card.enrollment_started", "card.added", "grant.created", "card.renamed", "grant.revoked", "card.removed"]);
    expect(() => w.raw.prepare("UPDATE audit_log SET action = 'x'").run()).toThrow();
    expect(() => w.raw.prepare("DELETE FROM audit_log").run()).toThrow();
  });
});
