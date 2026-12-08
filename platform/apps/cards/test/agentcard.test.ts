import { describe, expect, it } from "vitest";
import { agentcardProvider, agentcardSignature, authorizationState, declineFrom, eventFrom } from "../src/agentcard.js";
import { ProviderRefused, SlowDown, WebhookSignatureError } from "../src/provider.js";

/** A recorded stand-in for AgentCard's API: no network, answers scripted per path. */
function recorder(answers: Record<string, (init: RequestInit) => { status: number; json: unknown }>) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: string | undefined; redirect: string | undefined }[] = [];
  const fetch: typeof globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body as string | undefined, redirect: init.redirect });
    const path = new URL(url).pathname;
    const key = Object.keys(answers).find((k) => `${init.method ?? "GET"} ${path}`.startsWith(k));
    if (!key) return new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
    const a = answers[key]!(init);
    return new Response(JSON.stringify(a.json), { status: a.status, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const TOKEN = { "POST /api/v2/oauth/token": () => ({ status: 200, json: { access_token: "tok_test", token_type: "Bearer", expires_in: 3600 } }) };
const options = { clientId: "cli_test", clientSecret: "secret_test", webhookSecret: "whsec_test", live: false };

describe("the AgentCard adapter", () => {
  it("takes a client-credentials token once and reuses it", async () => {
    const r = recorder({ ...TOKEN, "GET /api/v2/vault_sessions/": () => ({ status: 200, json: { status: "pending", user_id: null, card_id: null } }) });
    const p = agentcardProvider({ ...options, fetch: r.fetch });
    await p.readEnrollment("vs_1");
    await p.readEnrollment("vs_2");
    expect(r.calls.filter((c) => c.url.endsWith("/oauth/token"))).toHaveLength(1);
    expect(r.calls[0]!.headers.authorization).toBe(`Basic ${btoa("cli_test:secret_test")}`);
    expect(r.calls[1]!.headers.authorization).toBe("Bearer tok_test");
    expect(r.calls.every((c) => c.redirect === "manual" && c.url.startsWith("https://api.agentcard.sh/"))).toBe(true);
  });

  it("opens a hosted page for the owner's random handle and the registered return URL", async () => {
    const r = recorder({ ...TOKEN, "POST /api/v2/vault_sessions": () => ({ status: 201, json: { id: "vs_1", url: "https://vault.agentcard.sh/v?vs=abc", expires_at: "2026-12-09T12:00:00Z" } }) });
    const p = agentcardProvider({ ...options, returnUrl: "https://accounts.admetos.org/cards", fetch: r.fetch });
    const s = await p.startEnrollment({ handle: "adm_handle", expiresInSeconds: 3600 });
    expect(s).toEqual({ sessionId: "vs_1", url: "https://vault.agentcard.sh/v?vs=abc", expiresAt: Date.parse("2026-12-09T12:00:00Z") });
    expect(JSON.parse(r.calls[1]!.body!)).toEqual({ external_user_id: "adm_handle", steps: ["card"], expires_in: 3600, return_url: "https://accounts.admetos.org/cards" });
  });

  it("reads display data only, and the card a page handed over", async () => {
    const r = recorder({
      ...TOKEN,
      "GET /api/v2/vault_sessions/": () => ({ status: 200, json: { status: "linked", user_id: "usr_1", card: true, card_id: "vc_1" } }),
      "GET /api/v2/vault_cards": () => ({ status: 200, json: { data: [{ id: "vc_1", brand: "visa", last4: "0000", expiry_month: 4, expiry_year: 2031 }] } }),
    });
    const p = agentcardProvider({ ...options, fetch: r.fetch });
    expect(await p.readEnrollment("vs_1")).toEqual({ status: "linked", providerUserId: "usr_1", providerCardId: "vc_1" });
    expect(await p.listCards("usr_1")).toEqual([{ providerCardId: "vc_1", brand: "visa", last4: "0000", expMonth: 4, expYear: 2031 }]);
    expect(r.calls.at(-1)!.url).toBe("https://api.agentcard.sh/api/v2/vault_cards?user_id=usr_1");
  });

  it("refuses a listing that is not display data", async () => {
    const r = recorder({ ...TOKEN, "GET /api/v2/vault_cards": () => ({ status: 200, json: { data: [{ id: "vc_1", last4: "not four digits" }] } }) });
    await expect(agentcardProvider({ ...options, fetch: r.fetch }).listCards("usr_1")).rejects.toThrow();
  });

  it("asks the card holder to approve the reserved amount at the declared merchant, in lowercase currency", async () => {
    const r = recorder({ ...TOKEN, "POST /api/v2/checkout/authorizations": () => ({ status: 201, json: { id: "cauth_1", status: "awaiting_approval", approvalUrl: "https://vault.agentcard.sh/authorize?id=cauth_1", replay_attempted: false } }) });
    const p = agentcardProvider({ ...options, fetch: r.fetch });
    const s = await p.authorize({
      providerUserId: "usr_1",
      providerCardId: "vc_1",
      checkoutOrigin: "https://shop.example",
      description: "Two notebooks",
      amount: 1200,
      currency: "USD",
      request: { psp: "stripe", url: "https://api.processor.test/v1/tokens", method: "POST", headers: {}, body: "card=placeholder" },
      categories: [],
    });
    expect(s).toMatchObject({ status: "awaiting_approval", providerRef: "cauth_1", approvalUrl: "https://vault.agentcard.sh/authorize?id=cauth_1" });
    expect(JSON.parse(r.calls[1]!.body!)).toEqual({
      user: "usr_1",
      card_id: "vc_1",
      merchant: "shop.example",
      checkout_origin: "https://shop.example",
      amount: 1200,
      currency: "usd",
      psp: "stripe",
      request: { url: "https://api.processor.test/v1/tokens", method: "POST", headers: {}, body: "card=placeholder" },
      line_items: [{ title: "Two notebooks", quantity: 1, amount: 1200 }],
    });
  });

  it("maps refusals, slow-downs and a device already paying", async () => {
    let answer = { status: 400, json: { error: { code: "invalid_request" } } as unknown };
    const r = recorder({ ...TOKEN, "GET /api/v2/checkout/authorizations/": () => answer, "POST /api/v2/checkout/authorizations/": () => answer, "DELETE /api/v2/vault_users/": () => answer });
    const p = agentcardProvider({ ...options, fetch: r.fetch });
    await expect(p.readAuthorization("cauth_1")).rejects.toBeInstanceOf(ProviderRefused);
    answer = { status: 400, json: { error: { code: "slow_down", interval: 3 } } };
    await expect(p.readAuthorization("cauth_1")).rejects.toMatchObject({ retryAfterSeconds: 3 });
    await expect(p.readAuthorization("cauth_1")).rejects.toBeInstanceOf(SlowDown);
    answer = { status: 409, json: { error: { code: "outcome_unknown" } } };
    await expect(p.cancelAuthorization("cauth_1")).rejects.toThrow(/started paying/);
    answer = { status: 404, json: { error: { code: "connection_not_found" } } };
    await expect(p.disconnect("usr_1")).resolves.toBeUndefined();
    answer = { status: 503, json: { error: { code: "partner_disconnect_pending" } } };
    await expect(p.disconnect("usr_1")).rejects.not.toBeInstanceOf(ProviderRefused);
  });

  it("refuses to follow a redirect", async () => {
    const fetch = (async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } })) as unknown as typeof globalThis.fetch;
    await expect(agentcardProvider({ ...options, fetch }).readEnrollment("vs_1")).rejects.toThrow(/redirect/);
  });
});

describe("AgentCard's words", () => {
  it("maps decline reasons", () => {
    expect(declineFrom("user_declined")).toBe("card_holder_declined");
    expect(declineFrom("amount_mismatch")).toBe("amount_mismatch");
    expect(declineFrom("processor_declined")).toBe("processor_declined");
    expect(declineFrom("merchant_request_aborted")).toBe("canceled");
    expect(declineFrom("merchant_blocked")).toBe("provider_refused");
    expect(declineFrom(null)).toBe("provider_refused");
  });

  it("calls an expiry after the device started paying unconfirmed, not a refusal", () => {
    expect(authorizationState({ id: "cauth_1", status: "expired", replay_attempted: true }).status).toBe("unconfirmed");
    expect(authorizationState({ id: "cauth_1", status: "expired", replay_attempted: false }).status).toBe("expired");
    expect(authorizationState({ id: "cauth_1", status: "submitted_on_device" }).status).toBe("approved");
    expect(authorizationState({ id: "cauth_1", status: "approved", settlement: { status: "settled" } }).settled).toBe(true);
    expect(authorizationState({ id: "cauth_1", status: "something_new" }).status).toBe("unconfirmed");
  });

  it("keeps only this client's events in this mode", () => {
    const e = (data: Record<string, unknown>, livemode = false) => ({ id: "evt_1", type: "checkout_authorization.declined", livemode, data: { authorization_id: "cauth_1", reason: "user_declined", ...data } });
    expect(eventFrom(e({}), { live: false, clientId: "cli_test" })).toMatchObject({ kind: "authorization", status: "declined", declineReason: "card_holder_declined" });
    expect(eventFrom(e({}, true), { live: false, clientId: "cli_test" })).toMatchObject({ kind: "ignored" });
    expect(eventFrom(e({ origin: { client_id: "cli_other" } }), { live: false, clientId: "cli_test" })).toMatchObject({ kind: "ignored" });
    expect(eventFrom({ id: "evt_2", type: "vault.card_stored", livemode: false, data: { vault_session_id: "vs_1", user_id: "usr_1", card_id: "vc_1" } }, { live: false, clientId: "cli_test" })).toEqual({ id: "evt_2", kind: "session", sessionId: "vs_1" });
    expect(eventFrom({ id: "evt_3", type: "order.placed", livemode: false, data: {} }, { live: false, clientId: "cli_test" })).toMatchObject({ kind: "ignored" });
  });

  it("verifies a webhook's signature and age", async () => {
    const p = agentcardProvider({ ...options, fetch: (() => { throw new Error("no network"); }) as unknown as typeof fetch });
    const body = JSON.stringify({ id: "evt_1", type: "vault.session_linked", livemode: false, data: { vault_session_id: "vs_1" } });
    const t = 1_800_000_000;
    const headers = (sig: string) => new Headers({ "agentcard-signature": sig });
    await expect(p.readWebhook(body, headers(await agentcardSignature("whsec_test", body, t)), t)).resolves.toMatchObject({ kind: "session" });
    // Two signatures during a secret rotation: either may match.
    await expect(p.readWebhook(body, headers(`${await agentcardSignature("whsec_test", body, t)},v1=00`), t)).resolves.toMatchObject({ kind: "session" });
    await expect(p.readWebhook(body, headers(await agentcardSignature("whsec_other", body, t)), t)).rejects.toBeInstanceOf(WebhookSignatureError);
    await expect(p.readWebhook(body, headers(await agentcardSignature("whsec_test", body, t)), t + 301)).rejects.toBeInstanceOf(WebhookSignatureError);
    await expect(p.readWebhook(body, new Headers(), t)).rejects.toBeInstanceOf(WebhookSignatureError);
  });
});
