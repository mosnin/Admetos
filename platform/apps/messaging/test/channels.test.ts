import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, MESSAGING_EVENT_TYPES } from "@admetos/contracts";
import { fakeMessagingProvider } from "@admetos/conformance";
import { applyReceipts, providerFor } from "../src/service.js";
import { AGENT, ALICE, ALICE_PHONE, ORG_A, ORG_B, OTHER_AGENT, agentToken, harness, lifecycleToken, manageToken } from "./harness.js";
import { slackUnderTest } from "./providers.js";

async function linkSlack(h: ReturnType<typeof harness>, p: ReturnType<typeof slackUnderTest>) {
  const add = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "slack" });
  expect(add.json.handle.verify.to).toBe("https://slack.com/app_redirect?app=A0EXAMPLE");
  const send = async (text: string, id: string) => {
    const d = await p.message(text, { id, now: h.state.clock });
    return (await h.app.request(p.path, { method: "POST", headers: d.headers, body: d.body })).status;
  };
  await send(add.json.handle.verify.code, "link1");
  const code2 = /code is ([A-Z0-9]{8})/.exec(p.sent.at(-1)!.text)![1]!;
  await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: code2 });
  return send;
}

describe("a line installed for one workspace", () => {
  it("routes what arrives on it to that workspace only", async () => {
    const p = slackUnderTest();
    const h = harness({ providers: (db) => [p.provider(db)] });
    // The Slack workspace belongs to ORG_B; the person's default is ORG_A.
    await p.setup!(h.d1, ORG_B);
    const send = await linkSlack(h, p);
    await h.call("PUT", "/v1/manage/route", manageToken(), { destination: { kind: "agent", id: AGENT }, approvals: false });
    expect(await send("hello", "m1")).toBe(204);
    // No route in ORG_B: the person is told where to choose, and nothing reaches ORG_A's agent.
    expect(p.sent.at(-1)!.text).toContain("/messaging");
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received)).toHaveLength(0);

    await h.call("PUT", "/v1/manage/route", manageToken({ orgId: ORG_B }), { destination: { kind: "agent", id: OTHER_AGENT }, approvals: false });
    expect(await send("hello again", "m2")).toBe(204);
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received).map((e) => e.org_id)).toEqual([ORG_B]);
    const inbox = await h.rpc(agentToken({ agent: OTHER_AGENT, orgId: ORG_B }), "tools/call", { name: "inbox", arguments: {} });
    expect(inbox.json.result.structuredContent.messages.map((m: { text: string }) => m.text)).toEqual(["hello again"]);
  });

  it("goes with its workspace", async () => {
    const p = slackUnderTest();
    const h = harness({ providers: (db) => [p.provider(db)] });
    await p.setup!(h.d1, ORG_A);
    const r = await h.call("POST", "/v1/lifecycle", lifecycleToken(), { events: [{ id: "evt_org_deleted_01", type: ACCOUNTS_EVENT_TYPES.organizationDeleted, orgid: ORG_A, data: { org: ORG_A, by: ALICE } }] });
    expect(r.json.applied).toBe(1);
    expect(r.status).toBe(200);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM installs").get()).toEqual({ n: 0 });
  });
});

describe("several providers", () => {
  it("serves a channel from the first provider that carries it, and keeps a handle on the one it wrote through", async () => {
    const a = fakeMessagingProvider({ channels: ["sms"] });
    const b = Object.assign(fakeMessagingProvider({ channels: ["sms", "whatsapp"] }), { name: "second" });
    const h = harness({ providers: () => [a, b] });
    expect(providerFor(h.core, "sms")).toBe(a);
    expect(providerFor(h.core, "whatsapp")).toBe(b);
    expect(providerFor(h.core, "sms", "second")).toBe(b);
    expect(providerFor(h.core, "imessage")).toBeUndefined();
    const state = await h.call("GET", "/v1/manage/state", manageToken());
    expect(state.json.channels).toEqual(["sms", "whatsapp"]);

    // The person writes their code through the second provider: the handle moves to it.
    const add = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "sms", address: ALICE_PHONE });
    const d = await b.delivery({ id: "dlv_b_1", channel: "sms", from: ALICE_PHONE, text: add.json.handle.verify.code, at: h.state.clock });
    expect((await h.app.request("/v1/inbound/second", { method: "POST", headers: d.headers, body: d.body })).status).toBe(204);
    expect(b.textsTo(ALICE_PHONE)).toHaveLength(1);
    expect(a.textsTo(ALICE_PHONE)).toHaveLength(0);
    expect(h.raw.prepare("SELECT provider FROM handles").get()).toEqual({ provider: "second" });
    // An unknown provider's path is not a webhook.
    expect((await h.app.request("/v1/inbound/nobody", { method: "POST", headers: d.headers, body: d.body })).status).toBe(503);
  });

  it("never moves a receipt backwards, and ignores receipts for messages it did not send", async () => {
    const h = harness();
    await h.linked();
    await h.call("PUT", "/v1/manage/route", manageToken(), { destination: { kind: "agent", id: AGENT }, approvals: false });
    const sent = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "hi", idempotencyKey: "receipt-0001" } });
    expect(sent.json.result.structuredContent.message.status).toBe("sent");
    const pid = (h.raw.prepare("SELECT provider_message_id AS id FROM messages WHERE direction = 'out'").get() as { id: string }).id;
    const at = h.state.clock;
    expect(await applyReceipts(h.core, "fake", [{ deliveryId: "r1", providerMessageId: pid, status: "read", at }])).toBe(1);
    expect(await applyReceipts(h.core, "fake", [{ deliveryId: "r2", providerMessageId: pid, status: "delivered", at }])).toBe(0);
    expect(await applyReceipts(h.core, "fake", [{ deliveryId: "r3", providerMessageId: pid, status: "failed", at }])).toBe(0);
    expect(await applyReceipts(h.core, "other", [{ deliveryId: "r4", providerMessageId: pid, status: "read", at }])).toBe(0);
    expect(await applyReceipts(h.core, "fake", [{ deliveryId: "r5", providerMessageId: "unknown", status: "read", at }])).toBe(0);
    expect(h.raw.prepare("SELECT delivery FROM messages WHERE direction = 'out'").get()).toEqual({ delivery: "read" });
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.delivered)).toHaveLength(1);
  });
});
