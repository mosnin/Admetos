import { describe, expect, it } from "vitest";
import { CALL_APPROVAL_EVENT_TYPES, MESSAGING_EVENT_TYPES, callApprovalUrn } from "@admetos/contracts";
import { onGovernEvent } from "../src/service.js";
import { AGENT, ALICE, ORG_A, agentToken, harness, manageToken } from "./harness.js";
import { birdUnderTest, photonUnderTest, slackUnderTest, type ProviderUnderTest } from "./providers.js";

/**
 * One scenario, every provider: a person links a handle, their message
 * reaches the agent they chose, the agent answers in the same conversation, a
 * held call is approved (or, where the channel cannot vouch for the sender,
 * refused) by reply, a receipt lands, and STOP ends it. The service code is
 * the same for each; only the adapter and its fake transport change.
 */
const APR = "apr_01jx0000000000000000000001";
const HOUR = 3_600_000;

const cases: { label: string; make: () => ProviderUnderTest; approves: boolean }[] = [
  { label: "Photon, iMessage", make: () => photonUnderTest("imessage"), approves: true },
  { label: "Slack", make: () => slackUnderTest(), approves: true },
  { label: "Bird, WhatsApp", make: () => birdUnderTest("whatsapp"), approves: true },
  { label: "Bird, SMS (carrier proof: refuse only)", make: () => birdUnderTest("sms"), approves: false },
  { label: "Bird, Standard Webhooks signing", make: () => birdUnderTest("whatsapp", "standard"), approves: true },
];

describe.each(cases)("the same scenario through $label", ({ make, approves }) => {
  it("links, routes, answers, approves by reply, reports delivery and stops", async () => {
    const p = make();
    const h = harness({ providers: (db) => [p.provider(db)] });
    await p.setup?.(h.d1, ORG_A);
    let seq = 0;
    const post = async (d: Promise<{ headers: Headers; body: string }>) => {
      const { headers, body } = await d;
      const res = await h.app.request(p.path, { method: "POST", headers, body });
      return res.status;
    };
    const say = (text: string) => post(p.message(text, { id: `m${++seq}`, now: h.state.clock }));
    const last = () => p.sent.at(-1)!;

    // 1. Link: the page's code from the handle, the second code back to it.
    const add = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: p.channel, ...(p.typed ? { address: p.typed } : {}) });
    expect(add.status).toBe(201);
    expect(await say(add.json.handle.verify.code)).toBe(204);
    const code2 = /code is ([A-Z0-9]{8})/.exec(last().text)![1]!;
    expect(last().to).toBe(p.member);
    const done = await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: code2 });
    expect(done.json.handle).toMatchObject({ status: "verified", channel: p.channel });

    // 2. Route to the agent, with approval requests.
    expect((await h.call("PUT", "/v1/manage/route", manageToken(), { destination: { kind: "agent", id: AGENT }, approvals: true })).status).toBe(204);

    // 3. A message reaches the agent's inbox, and the bus says so with ids only.
    expect(await say("Is the deploy done?")).toBe(204);
    const peek = async () => (await h.rpc(agentToken(), "tools/call", { name: "peek", arguments: {} })).json.result.structuredContent.messages;
    const preview = await peek();
    expect(await peek()).toEqual(preview);
    const inbox = await h.rpc(agentToken(), "tools/call", { name: "inbox", arguments: {} });
    expect(inbox.json.result.structuredContent.messages).toEqual(preview);
    expect(await peek()).toEqual([]);
    const messages = inbox.json.result.structuredContent.messages;
    expect(messages).toEqual([expect.objectContaining({ person: ALICE, channel: p.channel, text: "Is the deploy done?" })]);
    const received = h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received);
    expect(received).toHaveLength(1);
    expect(received[0]!.data).not.toContain("deploy");

    // 4. The agent answers in the same conversation.
    const reply = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "Done ten minutes ago.", idempotencyKey: "answer-0001", replyTo: messages[0].id } });
    expect(reply.json.result.structuredContent.message.status).toBe("sent");
    expect(last()).toMatchObject({ to: p.member, text: "Done ten minutes ago." });

    // 5. A receipt for that answer, where the provider sends them; once.
    if (p.receipt) {
      const id = p.lastId();
      expect(await post(p.receipt(id, { id: "r1", now: h.state.clock }))).toBe(204);
      expect(await post(p.receipt(id, { id: "r1", now: h.state.clock }))).toBe(204);
      const delivered = h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.delivered);
      expect(delivered.map((e) => JSON.parse(e.data))).toEqual([expect.objectContaining({ person: ALICE, sender: `agent:${AGENT}`, status: "delivered", channel: p.channel })]);
    }

    // 6. A held call: approve by reply where the channel vouches for the sender, else refuse.
    await onGovernEvent(h.core, ORG_A, {
      type: CALL_APPROVAL_EVENT_TYPES.requested,
      subject: callApprovalUrn(APR),
      data: { object: { title: "Approve refund in Stripe", due: new Date(h.state.clock + 2 * HOUR).toISOString() }, sensitive: false },
    });
    const prompt = last();
    expect(prompt.text).toContain("Approve refund in Stripe");
    const nonce = /NO ([A-Z0-9]{6})/.exec(prompt.text)![1]!;
    const word = approves ? "YES" : "NO";
    if (p.press) {
      // The channel draws buttons; pressing one is the same reply.
      expect(prompt.actions?.map((a) => a.reply)).toEqual(approves ? [`YES ${nonce}`, `NO ${nonce}`] : [`NO ${nonce}`]);
      expect(await post(p.press(`${word} ${nonce}`, { id: "1796817601", now: h.state.clock }))).toBe(204);
    } else {
      expect(await say(`${word} ${nonce}`)).toBe(204);
    }
    const answered = h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered);
    expect(answered.map((e) => [e.subject, JSON.parse(e.data).decision, JSON.parse(e.data).channel])).toEqual([[callApprovalUrn(APR), approves ? "approve" : "deny", p.channel]]);
    expect(last().text).toBe(approves ? "Approved." : "Refused.");

    // 7. STOP: confirmed once, then nothing goes out.
    expect(await say("stop")).toBe(204);
    expect(last().text).toContain("START");
    const after = p.sent.length;
    const refused = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "One more thing", idempotencyKey: "after-stop-01" } });
    expect(refused.json.result.structuredContent.message).toMatchObject({ status: "refused", reason: "opted_out" });
    expect(p.sent.length).toBe(after);
    // And a forged delivery is refused before anything reads it.
    const forged = await p.message("START", { id: "forged", now: h.state.clock });
    expect((await h.app.request(p.path, { method: "POST", headers: forged.headers, body: forged.body.replace("START", "START ") })).status).toBe(401);
  });
});
