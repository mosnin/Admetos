import { describe, expect, it } from "vitest";
import { DRIVE_CONSUMED_EVENTS, type CardOwner, type CardsVaultService, type EventEnvelope, type VaultView } from "@admetos/contracts";
import { bindAgent, setAgentStatus } from "../src/agents.js";
import { handOver, money, readGrantForm, withCardVault } from "../src/cards.js";
import { location, org, person, setup, type Env } from "./helpers.js";

const NOW = Date.parse("2026-12-08T12:00:00Z");

/** The vault's service binding, in memory: what it was asked, and a view per owner. */
function vault(opts: { url?: string; down?: boolean } = {}) {
  const calls: { method: string; owner?: CardOwner; args: unknown[] }[] = [];
  const views = new Map<string, VaultView>();
  const key = (o: CardOwner) => (o.kind === "person" ? `person:${o.userId}` : `org:${o.orgId}`);
  const ok = <T>(value: T) => ({ ok: true as const, value });
  const service: CardsVaultService = {
    async view(owner) {
      calls.push({ method: "view", owner, args: [] });
      if (opts.down) throw new Error("unreachable");
      return views.get(key(owner)) ?? { cards: [], grants: [], payments: [], categoryLocks: false };
    },
    async startEnrollment(owner, ...args) {
      calls.push({ method: "startEnrollment", owner, args });
      return ok({ url: opts.url ?? "https://vault.provider.test/v?vs=abc" });
    },
    async renameCard(owner, ...args) {
      calls.push({ method: "renameCard", owner, args });
      return ok(null);
    },
    async removeCard(owner, ...args) {
      calls.push({ method: "removeCard", owner, args });
      return ok(null);
    },
    async grant(owner, ...args) {
      calls.push({ method: "grant", owner, args });
      return ok({ grantId: "grt_test000000000001" });
    },
    async revokeGrant(owner, ...args) {
      calls.push({ method: "revokeGrant", owner, args });
      return { ok: false, code: "not_found", message: "That card isn't shared with that agent" };
    },
    async accountsEvent(envelope) {
      calls.push({ method: "accountsEvent", args: [envelope] });
      return { applied: true };
    },
  };
  return { service, calls, views, key };
}

const card = (owner: CardOwner, id = "crd_test000000000001") => ({ id, owner, brand: "visa", last4: "1234", expMonth: 4, expYear: 2031, nickname: null, status: "active" as const, addedAt: "2026-12-01T00:00:00.000Z" });

async function agent(env: Env, orgId: string, agentId: string, name: string) {
  await bindAgent((await env.auth.$context).adapter, { orgId, agentId, name, appId: "govern" });
}

// Route tests use the real clock. Give them a future UTC date even across a year boundary.
const grantForm = (over: Record<string, string> = {}) => ({
  card: "crd_test000000000001", currency: "USD", perPayment: "50", periodLimit: "200.00", period: "week", merchants: "",
  ends: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
  ...over,
});

describe("a person's cards", () => {
  it("shows their cards, who may pay with each and the latest payments, and links from the account page", async () => {
    const v = vault();
    const env = await setup({ cards: v.service });
    const acme = await org(env, "acme");
    await agent(env, acme.id, "agt_live_ledger001", "Ledger bot");
    const owner: CardOwner = { kind: "person", userId: acme.owner.id };
    v.views.set(v.key(owner), {
      cards: [card(owner)],
      grants: [{ id: "grt_test000000000001", cardId: "crd_test000000000001", orgId: acme.id, agentId: "agt_live_ledger001", limits: { currency: "USD", perPayment: 5_000, periodLimit: 20_000, period: "week", merchants: ["shop.example.com"], categories: [], expiresAt: "2026-12-31T23:59:59.000Z" }, status: "active", endedReason: null, periodUsed: 1_200, createdBy: acme.owner.id, createdAt: "2026-12-01T00:00:00.000Z" }],
      payments: [{ paymentId: "pay_test000000000001", grantId: "grt_test000000000001", cardId: "crd_test000000000001", orgId: acme.id, agentId: "agt_live_ledger001", merchant: "shop.example.com", amount: 1_200, currency: "USD", status: "settled", declineReason: null, createdAt: "2026-12-02T00:00:00.000Z" }],
      categoryLocks: false,
    });
    expect(await (await acme.owner.browser.fetch("/")).text()).toContain('<a href="/cards">Cards</a>');
    const res = await acme.owner.browser.fetch("/cards");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(v.calls.find((c) => c.method === "view")!.owner).toEqual(owner);
    expect(html).toContain('<h1 class="ui-vt">Cards</h1>');
    expect(html).toContain("VISA ·· 1234 <small>04/2031</small>");
    expect(html).toContain('<span class="ui-row-title">Ledger bot</span><span class="ui-row-meta">ACME · $50.00 a payment · shop.example.com · until 2026-12-31</span>');
    expect(html).toContain('<span class="ui-fig" data-figure>$12.00 <small>of $200.00 a week</small></span><span class="ui-meter" role="img" aria-label="$12.00 of $200.00 a week"');
    expect(html).toMatch(/<button type="submit" class="ui-btn rounded-control" data-destructive aria-label="Stop Ledger bot[^"]*">Stop<\/button>/);
    expect(html).toContain('class="ui-btn rounded-control" data-destructive aria-label="Remove VISA ·· 1234">Remove card</button>');
    expect(html).toMatch(/<details>\s*<summary>/);
    expect(html).toContain('<h2 class="ui-sec-h" id="payments-h">Payments</h2>');
    expect(html).toContain('<span class="ui-fig" data-figure>$12.00</span> <span class="ui-state" data-tone="good">Paid</span>');
    expect(html).toContain('<option value="' + `${acme.id}/agt_live_ledger001` + '">Ledger bot (ACME)</option>');
    // Nothing card-number shaped is ever asked for.
    expect(html).not.toMatch(/name="(number|cvc|cvv|pan|expiry)"/i);
  });

  it("sends the person to the provider's page to add a card, and only an https one", async () => {
    const v = vault();
    const env = await setup({ cards: v.service });
    const ada = await person(env, "ada@example.com");
    const res = await ada.browser.post("/cards/add", {});
    expect(res.status).toBe(303);
    expect(location(res)).toBe("https://vault.provider.test/v?vs=abc");
    const call = v.calls.find((c) => c.method === "startEnrollment")!;
    expect(call.owner).toEqual({ kind: "person", userId: ada.id });
    expect(call.args[1]).toBe(ada.id);

    const bad = await setup({ cards: vault({ url: "http://169.254.169.254/" }).service });
    const eve = await person(bad, "eve@example.com");
    const refused = await eve.browser.post("/cards/add", {});
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Cards are unavailable right now");
  });

  it("grants a card only to a live agent in a workspace the person is in", async () => {
    const v = vault();
    const env = await setup({ cards: v.service });
    const acme = await org(env, "acme");
    const other = await org(env, "other");
    await agent(env, acme.id, "agt_live_ledger001", "Ledger bot");
    await agent(env, other.id, "agt_live_outside01", "Outsider");
    const ok = await acme.member.browser.post("/cards/grant", grantForm({ agent: `${acme.id}/agt_live_ledger001` }));
    expect(ok.status).toBe(303);
    const granted = v.calls.filter((c) => c.method === "grant");
    expect(granted).toHaveLength(1);
    expect(granted[0]!.owner).toEqual({ kind: "person", userId: acme.member.id });
    expect(granted[0]!.args[0]).toMatchObject({ orgId: acme.id, agentId: "agt_live_ledger001", limits: { currency: "USD", perPayment: 5_000, periodLimit: 20_000, period: "week", merchants: [], categories: [] } });

    const foreign = await acme.member.browser.post("/cards/grant", grantForm({ agent: `${other.id}/agt_live_outside01` }));
    expect(foreign.status).toBe(400);
    expect(await foreign.text()).toContain("Choose an agent");
    await setAgentStatus((await env.auth.$context).adapter, "agt_live_ledger001", "revoked");
    expect((await acme.member.browser.post("/cards/grant", grantForm({ agent: `${acme.id}/agt_live_ledger001` }))).status).toBe(400);
    expect(v.calls.filter((c) => c.method === "grant")).toHaveLength(1);
  });

  it("shows the vault's refusal and refuses a post from another origin", async () => {
    const v = vault();
    const env = await setup({ cards: v.service });
    const ada = await person(env, "ada@example.com");
    const res = await ada.browser.post("/cards/revoke", { grant: "grt_test000000000009" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("That card isn&#39;t shared with that agent");
    const cross = await ada.browser.fetch("/cards/remove", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" }, body: "card=crd_test000000000001" });
    expect(cross.status).toBe(403);
    expect(v.calls.some((c) => c.method === "removeCard")).toBe(false);
  });

  it("says so when the vault cannot be read, and shows no Cards at all without it", async () => {
    const env = await setup({ cards: vault({ down: true }).service });
    const ada = await person(env, "ada@example.com");
    const res = await ada.browser.fetch("/cards");
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("Cards are unavailable right now. Try again.");

    const none = await setup();
    const bob = await person(none, "bob@example.com");
    expect((await bob.browser.fetch("/cards")).status).toBe(404);
    expect(await (await bob.browser.fetch("/")).text()).not.toContain('href="/cards"');
  });
});

describe("a workspace's cards", () => {
  it("are for its owners and admins, linked from the workspace page", async () => {
    const v = vault();
    const env = await setup({ cards: v.service });
    const acme = await org(env, "acme");
    expect(await (await acme.owner.browser.fetch("/orgs/acme")).text()).toContain('href="/orgs/acme/cards"');
    expect(await (await acme.member.browser.fetch("/orgs/acme")).text()).not.toContain("/orgs/acme/cards");
    const res = await acme.owner.browser.fetch("/orgs/acme/cards");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<h1 class="ui-vt">ACME cards</h1>');
    expect(v.calls.find((c) => c.method === "view")!.owner).toEqual({ kind: "org", orgId: acme.id });
    expect((await acme.member.browser.fetch("/orgs/acme/cards")).status).toBe(403);
    expect((await acme.member.browser.post("/orgs/acme/cards/add", {})).status).toBe(403);
    const outsider = await person(env, "eve@example.com");
    expect((await outsider.browser.fetch("/orgs/acme/cards")).status).not.toBe(200);
    expect(v.calls.filter((c) => c.method === "startEnrollment")).toHaveLength(0);
  });

  it("grants a workspace card to that workspace's agents only", async () => {
    const v = vault();
    const env = await setup({ cards: v.service });
    const acme = await org(env, "acme");
    const other = await org(env, "other");
    await agent(env, acme.id, "agt_live_ledger001", "Ledger bot");
    await agent(env, other.id, "agt_live_outside01", "Outsider");
    expect((await acme.owner.browser.post("/orgs/acme/cards/grant", grantForm({ agent: `${acme.id}/agt_live_ledger001` }))).status).toBe(303);
    expect((await acme.owner.browser.post("/orgs/acme/cards/grant", grantForm({ agent: `${other.id}/agt_live_outside01` }))).status).toBe(400);
    expect((await acme.owner.browser.post("/orgs/acme/cards/grant", grantForm({ agent: `${acme.id}/agt_live_outside01` }))).status).toBe(400);
    const granted = v.calls.filter((c) => c.method === "grant");
    expect(granted).toHaveLength(1);
    expect(granted[0]!.owner).toEqual({ kind: "org", orgId: acme.id });
  });
});

describe("amounts on the page", () => {
  it("are money, from minor units, in the card's currency", () => {
    expect(money(1_200, "USD")).toBe("$12.00");
    expect(money(123_456, "USD")).toBe("$1,234.56");
    expect(money(500, "JPY")).toBe("¥500");
    expect(money(1_000, "EUR")).toBe("€10.00");
  });
});

describe("the grant form", () => {
  it("reads amounts into minor units and refuses what does not make sense", () => {
    const f = (over: Record<string, string>) => readGrantForm({ agent: "org_1/agt_1", ...grantForm({ ends: "2026-12-31", ...over }) }, NOW);
    expect(f({})).toMatchObject({ orgId: "org_1", agentId: "agt_1", limits: { perPayment: 5_000, periodLimit: 20_000, expiresAt: "2026-12-31T23:59:59.000Z" } });
    expect(f({ merchants: "Shop.Example.com, books.example.org shop.example.com" })).toMatchObject({ limits: { merchants: ["shop.example.com", "books.example.org"] } });
    expect(f({ perPayment: "500", periodLimit: "200" })).toBe("A payment can't be more than the period allows");
    expect(f({ perPayment: "abc" })).toBe("Enter amounts like 50.00");
    expect(f({ perPayment: "0" })).toBe("Enter amounts above zero");
    expect(f({ currency: "XXX" })).toBe("Choose a currency");
    expect(f({ period: "year" })).toBe("Choose a period");
    expect(f({ merchants: "http://shop.example.com/x" })).toBe("Enter sites like shop.example.com");
    expect(f({ ends: "2026-12-01" })).toBe("Pick an end date in the future");
    expect(f({ ends: "2028-01-01" })).toMatch(/at most/);
    expect(readGrantForm({ ...grantForm(), agent: "" }, NOW)).toBe("Choose an agent");
  });
});

describe("lifecycle events reach the vault", () => {
  const envelope = (type: string): EventEnvelope => ({ specversion: "1.0", id: `evt_${type.length}`, type, source: "urn:admetos:accounts", time: "2026-12-08T12:00:00Z", data: {} }) as unknown as EventEnvelope;
  const ORG = { id: "org_1" } as never;

  it("after the bus, the consumed types only", async () => {
    const v = vault();
    const sent: string[] = [];
    const bus = { publish: async (_o: unknown, es: EventEnvelope[]) => void sent.push(...es.map((e) => e.type)) };
    const p = withCardVault(bus, v.service)!;
    await p.publish(ORG, [envelope("com.admetos.accounts.member.added"), envelope("com.admetos.accounts.member.removed"), envelope("com.admetos.accounts.person.erased")]);
    expect(sent).toHaveLength(3);
    expect(v.calls.map((c) => (c.args[0] as EventEnvelope).type)).toEqual(["com.admetos.accounts.member.removed", "com.admetos.accounts.person.erased"]);
  });

  it("fails the batch when the vault did not take it, so it is sent again; and with no vault, is the bus", async () => {
    const down = { accountsEvent: async () => Promise.reject(new Error("unreachable")) };
    await expect(withCardVault(undefined, down)!.publish(ORG, [envelope("com.admetos.accounts.agent.revoked")])).rejects.toThrow();
    const bus = { publish: async () => undefined };
    expect(withCardVault(bus, undefined)).toBe(bus);
    expect(withCardVault(undefined, undefined)).toBeUndefined();
  });

  it("hands Drive its consumed types after the card vault, through the same path", async () => {
    const v = vault();
    const drive: string[] = [];
    const p = handOver(withCardVault(undefined, v.service), { accountsEvent: async (e: unknown) => void drive.push((e as EventEnvelope).type) }, DRIVE_CONSUMED_EVENTS, "Drive")!;
    await p.publish(ORG, [envelope("com.admetos.accounts.member.removed"), envelope("com.admetos.accounts.member.added"), envelope("com.admetos.accounts.member.role_changed"), envelope("com.admetos.accounts.member.teams_changed"), envelope("com.admetos.accounts.team.updated"), envelope("com.admetos.accounts.team.deleted"), envelope("com.admetos.accounts.organization.deleted")]);
    expect(drive).toEqual(["com.admetos.accounts.member.removed", "com.admetos.accounts.member.role_changed", "com.admetos.accounts.member.teams_changed", "com.admetos.accounts.team.updated", "com.admetos.accounts.team.deleted", "com.admetos.accounts.organization.deleted"]);
  });
});
