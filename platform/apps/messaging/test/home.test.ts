import { describe, expect, it } from "vitest";
import { MESSAGING_EVENT_TYPES } from "@admetos/contracts";
import { AGENT, ALICE, ALICE_PHONE, BOB, BOB_PHONE, ORG_A, OTHER_AGENT, agentToken, harness, manageToken, productToken } from "./harness.js";

/** A resident's home conversation (ADR 0076): the agent layer reads and answers for the residents it hosts. */

const layer = (orgId = ORG_A) => productToken({ app: "agents", orgId });

async function chose(h: ReturnType<typeof harness>, user = ALICE, phone = ALICE_PHONE, agent = AGENT) {
  await h.linked(user, phone);
  const r = await h.call("PUT", "/v1/manage/route", manageToken({ user }), { destination: { kind: "agent", id: agent }, approvals: false });
  expect(r.status).toBe(204);
}

const received = (h: ReturnType<typeof harness>) => h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received);

describe("a resident's home conversation", () => {
  it("brings a person's messages to the resident they chose, as ids on the bus and text only to the agent layer", async () => {
    const h = harness();
    await chose(h);
    await h.inbound(ALICE_PHONE, "Can you check the Acme renewal?");
    await h.inbound(ALICE_PHONE, "and the invoice too");
    const events = received(h);
    expect(events).toHaveLength(2);
    expect(JSON.parse(events[0]!.data)).toMatchObject({ person: ALICE, destination: `agent:${AGENT}` });
    expect(events.map((e) => e.data).join()).not.toContain("Acme");
    const read = await h.call("GET", `/v1/agents/${AGENT}/inbox?name=Triage`, layer());
    expect(read.status).toBe(200);
    expect(read.json.messages.map((m: { text: string }) => m.text)).toEqual(["Can you check the Acme renewal?", "and the invoice too"]);
    // Reading does not consume: a turn that fails reads them again. Acknowledging does.
    expect((await h.call("GET", `/v1/agents/${AGENT}/inbox`, layer())).json.messages).toHaveLength(2);
    const ack = await h.call("POST", `/v1/agents/${AGENT}/inbox/ack`, layer(), { ids: read.json.messages.map((m: { id: string }) => m.id) });
    expect(ack.json.acknowledged).toBe(2);
    expect((await h.call("GET", `/v1/agents/${AGENT}/inbox`, layer())).json.messages).toEqual([]);
  });

  it("answers in the same conversation, once per key, scrubbed, under the person's consent", async () => {
    const h = harness();
    await chose(h);
    await h.inbound(ALICE_PHONE, "What is on today?");
    const [m] = (await h.call("GET", `/v1/agents/${AGENT}/inbox`, layer())).json.messages;
    const body = { agent: AGENT, name: "Triage", person: ALICE, text: "Two renewals. key sk_fake_0000000000000000000000", idempotencyKey: "home:eff_0001", replyTo: m.id };
    const sent = await h.call("POST", `/v1/agents/${AGENT}/messages`, layer(), body);
    expect(sent.status).toBe(202);
    expect(sent.json.message.status).toBe("sent");
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toBe("Two renewals. key [redacted]");
    // A retry with the same key is the same message.
    const again = await h.call("POST", `/v1/agents/${AGENT}/messages`, layer(), body);
    expect(again.json.message.id).toBe(sent.json.message.id);
    expect(h.provider.textsTo(ALICE_PHONE).filter((t) => t.startsWith("Two renewals"))).toHaveLength(1);
    // Someone who never chose it and never wrote to it is not written to.
    await h.linked(BOB, BOB_PHONE);
    const bob = await h.call("POST", `/v1/agents/${AGENT}/messages`, layer(), { ...body, person: BOB, idempotencyKey: "home:eff_0002", replyTo: undefined });
    expect(bob.json.message).toMatchObject({ status: "refused", reason: "not_permitted" });
  });

  it("is only the agent layer's: an agent's token, another product and a mismatched agent are refused", async () => {
    const h = harness();
    await chose(h);
    expect([401, 403]).toContain((await h.call("GET", `/v1/agents/${AGENT}/inbox`, agentToken())).status);
    expect((await h.call("GET", `/v1/agents/${AGENT}/inbox`, productToken({ app: "operate" }))).status).toBe(403);
    expect((await h.call("GET", `/v1/agents/${AGENT}/inbox`, productToken({ app: "agents", scope: "messaging:read" }))).status).toBe(403);
    const r = await h.call("POST", `/v1/agents/${AGENT}/messages`, layer(), { agent: OTHER_AGENT, name: "Triage", person: ALICE, text: "hi", idempotencyKey: "home:eff_0003" });
    expect(r.status).toBe(400);
    expect((await h.call("GET", `/v1/agents/not-an-agent/inbox`, layer())).status).toBe(400);
  });

  it("knows a resident by name once introduced, so @Name reaches it from someone who chose another agent", async () => {
    const h = harness();
    await chose(h, ALICE, ALICE_PHONE, OTHER_AGENT);
    expect((await h.call("PUT", `/v1/agents/${AGENT}`, layer(), { name: "Triage" })).status).toBe(204);
    await h.inbound(ALICE_PHONE, "@Triage what changed overnight?");
    expect(JSON.parse(received(h).at(-1)!.data)).toMatchObject({ destination: `agent:${AGENT}` });
    expect((await h.call("GET", `/v1/agents/${AGENT}/inbox`, layer())).json.messages.map((m: { text: string }) => m.text)).toEqual(["@Triage what changed overnight?"]);
  });
});
