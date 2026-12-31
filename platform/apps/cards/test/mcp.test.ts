import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CARD_TOOLS, CARDS_AUDIENCE, CARDS_PAY_SCOPE, buildCompensatingCall, changedFields, missingWrittenField, writtenFields } from "@admetos/contracts";
import { readCheckout, sendCheckout } from "@admetos/sdk/cards";
import { checkManifest } from "@admetos/sdk/manifest";
import { runConformance, TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import { ADA, AGENT, checkout, ORG, OTHER_AGENT, PAUSED, world } from "./harness.js";

const manifest = JSON.parse(readFileSync(new URL("../admetos.app.json", import.meta.url), "utf8")) as unknown;

describe("the manifest", () => {
  it("is valid and declares the tools the endpoint lists", async () => {
    const m = checkManifest(manifest);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.manifest.mcp?.tools).toEqual(CARD_TOOLS);
    const w = await world();
    const listed = await w.mcp(await w.agentToken(), "tools/list");
    expect((listed.json.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(CARD_TOOLS.map((t) => t.name));
  });

  it("declares pay external, in billing, with no environment, and cancel_payment as its compensation", () => {
    const pay = CARD_TOOLS.find((t) => t.name === "pay")!;
    expect(pay).toMatchObject({ effect: "external", areas: ["billing"], compensation: { tool: "cancel_payment", arguments: { paymentId: "/result/paymentId" } } });
    expect(pay).not.toHaveProperty("environment");
  });
});

describe("the MCP endpoint", () => {
  it("lets an agent list its grants, pay, read and cancel its own payment", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const token = await w.agentToken();
    const listed = await w.tool(token, "list_cards");
    expect(listed.structuredContent.grants).toEqual([expect.objectContaining({ grantId, remaining: 10_000 })]);
    const paid = await w.tool(token, "pay", { grantId, merchantDomain: "shop.example", amount: 900, currency: "USD", description: "A cable", idempotencyKey: "order-0001" });
    expect(paid.isError).toBeUndefined();
    const paymentId = paid.structuredContent.paymentId as string;
    expect(paid.structuredContent).toMatchObject({ status: "authorized", checkoutUrl: `https://cards.test/v1/payments/${paymentId}/checkout` });
    expect((await w.tool(token, "get_payment", { paymentId })).structuredContent).toMatchObject({ paymentId, status: "authorized" });
    expect((await w.tool(token, "cancel_payment", { paymentId })).structuredContent).toMatchObject({ status: "canceled" });
  });

  it("reads the payment back before a cancel, on what pay asked for, merchant included (ADR 0032 decision 5)", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const token = await w.agentToken();
    const pay = CARD_TOOLS.find((t) => t.name === "pay")!;
    const args = { grantId, merchantDomain: "shop.example", amount: 900, currency: "USD", description: "A cable", idempotencyKey: "order-0001" };
    const call = { arguments: args, result: (await w.tool(token, "pay", args)).structuredContent };
    expect(missingWrittenField(pay.observe!, call)).toBeUndefined();
    const reader = buildCompensatingCall(pay.observe!, call);
    if (!reader.ok) throw new Error(reader.unresolved);
    const read = (await w.tool(token, reader.call.tool, reader.call.arguments)).structuredContent;
    const written = writtenFields(pay.observe!, call);
    expect(written.map((f) => f.at)).toEqual(["/result/grantId", "/result/merchant", "/result/amount", "/result/currency"]);
    const same = (f: { value: unknown }, now: unknown) => JSON.stringify(f.value) === JSON.stringify(now);
    expect(changedFields(written, read, same)).toEqual([]);
    // Its status moves on its own (approval, checkout), so it is not compared; a different merchant is.
    expect(changedFields(written, { ...read, status: "awaiting_approval", merchant: "other.example" }, same)).toEqual(["/result/merchant"]);
  });

  it("answers a refusal as a tool error, not a transport error", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const r = await w.tool(await w.agentToken(), "pay", { grantId, merchantDomain: "shop.example", amount: 9_000, currency: "USD", description: "Too much", idempotencyKey: "order-0001" });
    expect(r).toMatchObject({ isError: true, structuredContent: { error: "over_payment_limit" } });
  });

  it("lets only agents pay, and only managers read another's payment", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const admin = await w.personToken(ADA, "admin");
    const member = await w.personToken("usr_member01", "member");
    expect(await w.tool(admin, "pay", { grantId, merchantDomain: "shop.example", amount: 100, currency: "USD", description: "x", idempotencyKey: "order-0001" })).toMatchObject({ isError: true, structuredContent: { error: "agents_only" } });
    const paid = await w.tool(await w.agentToken(), "pay", { grantId, merchantDomain: "shop.example", amount: 100, currency: "USD", description: "x", idempotencyKey: "order-0001" });
    const paymentId = paid.structuredContent.paymentId;
    expect((await w.tool(admin, "get_payment", { paymentId })).structuredContent).toMatchObject({ paymentId });
    expect(await w.tool(member, "get_payment", { paymentId })).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
    expect(await w.tool(await w.agentToken(OTHER_AGENT), "get_payment", { paymentId })).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
    // A person's list shows their own cards, display data only.
    expect((await w.tool(admin, "list_cards")).structuredContent.cards).toEqual([{ id: expect.any(String), brand: "visa", last4: "1234", expMonth: 4, expYear: 2031, nickname: null }]);
  });

  it("refuses a missing, foreign or scopeless token", async () => {
    const w = await world();
    const post = (auth?: string) => w.app.request("https://cards.test/mcp", { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect((await post()).status).toBe(401);
    expect((await post("not-a-token")).status).toBe(401);
    expect((await post(await w.iss.agentToken({ audience: "urn:admetos:app:operate", agent: AGENT, org: ORG, scope: CARDS_PAY_SCOPE }))).status).toBe(401);
    expect((await post(await w.agentToken(AGENT, ORG, "openid"))).status).toBe(401);
  });

  it("limits a caller's calls a minute", async () => {
    const w = await world();
    const token = await w.agentToken();
    let last = 0;
    for (let i = 0; i < 121; i++) last = (await w.mcp(token, "ping")).status;
    expect(last).toBe(429);
  });
});

describe("the checkout endpoint", () => {
  it("binds an SDK checkout to the local vault, payment and one-time approval", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const { structuredContent: result } = await w.tool(await w.agentToken(), "pay", {
      grantId, merchantDomain: "shop.example", amount: 900, currency: "USD",
      description: "A cable", idempotencyKey: "order-0001",
    });
    const session = { checkoutUrl: result.checkoutUrl as string, checkoutToken: result.checkoutToken as string };
    const opts = {
      vaultOrigin: "https://cards.test",
      fetch: (async (input, init) => w.app.request(String(input), init)) as typeof fetch,
    };
    const paused = { psp: PAUSED.psp, ...PAUSED.request };
    await expect(sendCheckout(session, paused, { fetch: opts.fetch })).rejects.toMatchObject({ code: "invalid" });
    expect((await sendCheckout(session, paused, opts)).status).toBe("awaiting_approval");
    await expect(sendCheckout(session, paused, opts)).rejects.toMatchObject({ code: "checkout_closed", status: 409 });
    w.fake.decide([...w.fake.authorizations.keys()][0]!, "approve");
    expect(await readCheckout(session, opts)).toMatchObject({ paymentId: result.paymentId, status: "approved", response: { status: 200 } });
    expect(w.fake.authorizations.size).toBe(1);
  });

  it("sends once and reads back, for the bearer of the checkout credential only", async () => {
    const w = await world();
    const grantId = await w.grant(await w.addCard());
    const paid = await w.tool(await w.agentToken(), "pay", { grantId, merchantDomain: "shop.example", amount: 900, currency: "USD", description: "A cable", idempotencyKey: "order-0001" });
    const url = paid.structuredContent.checkoutUrl as string;
    const token = paid.structuredContent.checkoutToken as string;
    expect((await checkout(w, url, "chk_wrongwrongwrongwrongwrong")).status).toBe(404);
    expect((await checkout(w, url, token, { psp: "stripe", request: { ...PAUSED.request, url: "http://api.processor.test/v1" } })).status).toBe(400);
    const sent = await checkout(w, url, token);
    expect(sent).toMatchObject({ status: 200, json: { status: "awaiting_approval" } });
    expect((await checkout(w, url, token)).status).toBe(409);
    w.fake.decide([...w.fake.authorizations.keys()][0]!, "approve");
    expect(await checkout(w, url, token, undefined, "GET")).toMatchObject({ status: 200, json: { status: "approved", response: { status: 200 } } });
  });
});

describe("Admetos conformance", () => {
  it("passes the kit's token and policy rules", async () => {
    const w = await world();
    const call = async (token: string) => {
      const res = await w.app.request("https://cards.test/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_cards", arguments: {} } }) });
      if (res.status !== 200) return null;
      const body = (await res.json()) as { result: { structuredContent: Record<string, unknown> } };
      return "grants" in body.result.structuredContent ? "agent" : "person";
    };
    const { results } = await runConformance(
      {
        manifest,
        acceptsToken: async (t) => (await call(t)) !== null,
        acceptsAgentToken: async (t) => (await call(t)) === "agent",
        requiredScopes: [CARDS_PAY_SCOPE],
        requiredAgentScopes: [CARDS_PAY_SCOPE],
        mcpTools: async () => (await w.mcp(await w.agentToken({ id: TEST_AGENT.id, name: "Test" }, TEST_ORG.id), "tools/list")).json.result,
        spendingTools: ["pay"],
      },
      { issuer: w.iss },
    );
    const failed = results.filter((r) => !r.ok);
    // Accounts hands the vault its lifecycle events over the service binding, ahead of the bus
    // (ADR 0036), so the manifest names no bus subscription for them. The kit's declaration rules
    // look for one; the vault's reaction to each event is tested in vault.test.ts.
    expect(failed.map((r) => r.id).sort()).toEqual(["lifecycle.agent-revoked-declared", "lifecycle.org-end-declared"]);
    const ran = results.filter((r) => r.ok && !r.notApplicable).map((r) => r.id);
    for (const id of ["token.valid-accepted", "token.missing-scope-refused", "token.agent-valid-accepted", "token.agent-person-token-refused", "policy.spend-declared", "policy.declarations-match-tools", "mcp.gateway-token-refused"]) expect(ran).toContain(id);
    expect(CARDS_AUDIENCE).toBe("urn:admetos:app:cards");
  });
});
