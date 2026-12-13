import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, MESSAGING_EVENT_TYPES, QUESTION_TTL_MS, messagingUrn } from "@admetos/contracts";
import { applyReceipts, deliverDeferred, receive } from "../src/service.js";
import { AGENT, ALICE, ALICE_PHONE, BOB, BOB_PHONE, ORG_A, ORG_B, OTHER_AGENT, agentToken, harness, lifecycleToken, manageToken, productToken } from "./harness.js";

/** Questions an always-on agent asks a person (ADR 0071). */

const Q1 = `qst_${"1".repeat(32)}`;
const Q2 = `qst_${"2".repeat(32)}`;
const layer = (orgId = ORG_A) => productToken({ app: "agents", orgId });

async function ready(h: ReturnType<typeof harness>, user = ALICE, phone = ALICE_PHONE, agent = AGENT) {
  await h.linked(user, phone);
  const r = await h.call("PUT", "/v1/manage/route", manageToken({ user }), { destination: { kind: "agent", id: agent }, approvals: false });
  expect(r.status).toBe(204);
}

function ask(h: ReturnType<typeof harness>, o: { id?: string; person?: string; agent?: string; text?: string; token?: Promise<string> } = {}) {
  return h.call("POST", "/v1/questions", o.token ?? layer(), { id: o.id ?? Q1, agent: o.agent ?? AGENT, name: "Triage", person: o.person ?? ALICE, text: o.text ?? "Which client did you mean?", expiresAt: h.state.clock + QUESTION_TTL_MS });
}

const read = (h: ReturnType<typeof harness>, id = Q1, agent = AGENT) => h.call("GET", `/v1/questions/${id}?agent=${agent}`, layer());
const codeIn = (text: string) => /code ([A-Z0-9]{6})/.exec(text)![1]!;
const answered = (h: ReturnType<typeof harness>) => h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.questionAnswered);

describe("questions an agent asks a person", () => {
  it("asks as one send, and the first reply on that handle is the answer, published as ids only", async () => {
    const h = harness();
    await ready(h);
    const a = await ask(h);
    expect(a.status).toBe(201);
    expect(a.json.question).toMatchObject({ id: Q1, status: "open" });
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toMatch(/^Triage asks: Which client did you mean\?\nReply to answer \(code [A-Z0-9]{6}\)\.$/);
    // A retry of the same question is the same question: nothing more is sent.
    const sends = h.provider.textsTo(ALICE_PHONE).length;
    expect((await ask(h)).json.question.status).toBe("open");
    expect(h.provider.textsTo(ALICE_PHONE)).toHaveLength(sends);

    expect(await h.inbound(ALICE_PHONE, "Acme, the Berlin office")).toBe(204);
    const q = (await read(h)).json.question;
    expect(q).toMatchObject({ status: "answered", answer: { text: "Acme, the Berlin office", channel: "imessage", senderProof: "platform" } });
    const [e] = answered(h);
    expect(e!.subject).toBe(messagingUrn("question", Q1));
    expect(JSON.parse(e!.data)).toEqual({ org: ORG_A, person: ALICE, question: Q1, agent: AGENT, message: q.answer.message });
    expect(e!.data).not.toContain("Acme");
    // It is the question's answer, not a second copy in the agent's inbox.
    const inbox = await h.rpc(agentToken(), "tools/call", { name: "inbox", arguments: {} });
    expect(inbox.json.result.structuredContent.messages).toEqual([]);
    // The next message is an ordinary one again.
    await h.inbound(ALICE_PHONE, "Also, thanks");
    expect(answered(h)).toHaveLength(1);
    expect(h.outbox().filter((x) => x.type === MESSAGING_EVENT_TYPES.received)).toHaveLength(1);
  });

  it("claims once under concurrent replies: one answer wins, the other is an ordinary message", async () => {
    const h = harness();
    await ready(h);
    await ask(h);
    await Promise.all([h.inbound(ALICE_PHONE, "Acme"), h.inbound(ALICE_PHONE, "No wait, Globex")]);
    expect(answered(h)).toHaveLength(1);
    expect(h.outbox().filter((x) => x.type === MESSAGING_EVENT_TYPES.received)).toHaveLength(1);
    const q = (await read(h)).json.question;
    expect(["Acme", "No wait, Globex"]).toContain(q.answer.text);
    // A redelivered reply is the provider's duplicate and changes nothing.
    await h.inbound(ALICE_PHONE, "Acme", { id: "dlv_again" });
    await h.inbound(ALICE_PHONE, "Acme", { id: "dlv_again" });
    expect(answered(h)).toHaveLength(1);
  });

  it("ignores a reply from anyone but the person asked", async () => {
    const h = harness();
    await ready(h);
    await ready(h, BOB, BOB_PHONE);
    await ask(h);
    await h.inbound(BOB_PHONE, "It was Globex");
    expect(answered(h)).toHaveLength(0);
    expect((await read(h)).json.question.status).toBe("open");
    // A stranger is ignored outright.
    await h.inbound("+15550100199", "Globex");
    expect((await read(h)).json.question.status).toBe("open");
  });

  it("tells two open questions apart by their code", async () => {
    const h = harness();
    await ready(h);
    await ask(h, { id: Q1, text: "Which client?" });
    const second = await ask(h, { id: Q2, text: "Which week?", agent: AGENT });
    expect(second.json.question.status).toBe("open");
    const code2 = codeIn(h.provider.textsTo(ALICE_PHONE).at(-1)!);
    await h.inbound(ALICE_PHONE, "Next week");
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toBe("More than one question is open. Start your answer with its code.");
    expect(answered(h)).toHaveLength(0);
    await h.inbound(ALICE_PHONE, `${code2.toLowerCase()}: next week`);
    expect((await read(h, Q2)).json.question.answer.text).toBe("next week");
    expect((await read(h, Q1)).json.question.status).toBe("open");
  });

  it("never sends a reply carrying a settled question's code to another open question", async () => {
    const h = harness();
    await ready(h);
    await ask(h, { id: Q1, text: "Which client?" });
    const code1 = codeIn(h.provider.textsTo(ALICE_PHONE).at(-1)!);
    await ask(h, { id: Q2, text: "Which week?" });
    await h.inbound(ALICE_PHONE, `${code1} Acme`);
    expect((await read(h, Q1)).json.question.answer.text).toBe("Acme");
    await h.inbound(ALICE_PHONE, `${code1} no wait, Globex`);
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toBe("That question is closed.");
    expect((await read(h, Q2)).json.question.status).toBe("open");
    expect(answered(h)).toHaveLength(1);
    expect(h.outbox().filter((x) => x.type === MESSAGING_EVENT_TYPES.received)).toHaveLength(0);
    // Without a code, the one question still open is the one answered.
    await h.inbound(ALICE_PHONE, "Next week");
    expect((await read(h, Q2)).json.question.answer.text).toBe("Next week");
  });

  it("resends the same code when a retry follows a send whose row was not updated", async () => {
    const h = harness();
    await ready(h);
    await ask(h, { id: Q1, text: "Which client?" });
    const text = h.provider.textsTo(ALICE_PHONE).at(-1)!;
    const code1 = codeIn(text);
    const before = h.raw.prepare("SELECT nonce_hash, nonce FROM questions WHERE id = ?").get(Q1) as { nonce_hash: string; nonce: string | null };
    expect(before.nonce).toBeNull();
    // As if the process stopped after the message went but before the question learned its message.
    h.raw.prepare("UPDATE questions SET message_id = NULL, nonce = ? WHERE id = ?").run(code1, Q1);
    const sends = h.provider.textsTo(ALICE_PHONE).length;
    expect((await ask(h, { id: Q1, text: "Which client?" })).json.question.status).toBe("open");
    expect(h.provider.textsTo(ALICE_PHONE)).toHaveLength(sends);
    expect((h.raw.prepare("SELECT nonce_hash FROM questions WHERE id = ?").get(Q1) as { nonce_hash: string }).nonce_hash).toBe(before.nonce_hash);
    await ask(h, { id: Q2, text: "Which week?" });
    await h.inbound(ALICE_PHONE, `${code1}: Acme`);
    expect((await read(h, Q1)).json.question.answer.text).toBe("Acme");
    expect((await read(h, Q2)).json.question.status).toBe("open");
  });

  it("never sends a question that closed while quiet hours held it", async () => {
    const h = harness();
    await ready(h);
    // 12:00 UTC is inside 11:00 to 13:00 UTC.
    expect((await h.call("PUT", "/v1/manage/quiet-hours", manageToken(), { start: "11:00", end: "13:00", timeZone: "UTC" })).status).toBe(204);
    const sends = h.provider.textsTo(ALICE_PHONE).length;
    expect((await ask(h)).json.question.status).toBe("open");
    const msg = () => h.raw.prepare("SELECT m.status, m.reason, m.text FROM messages m JOIN questions q ON q.message_id = m.id WHERE q.id = ?").get(Q1) as { status: string; reason: string | null; text: string | null };
    expect(msg().status).toBe("deferred");
    // The resident is paused: the host closes its question.
    expect((await h.call("POST", `/v1/questions/${Q1}/close`, layer(), { agent: AGENT })).json.question.status).toBe("closed");
    expect(msg()).toEqual({ status: "refused", reason: "withdrawn", text: null });
    h.state.clock = Date.UTC(2026, 11, 8, 13, 1, 0);
    expect(await deliverDeferred(h.core)).toBe(0);
    expect(h.provider.textsTo(ALICE_PHONE)).toHaveLength(sends);
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.sent).map((e) => JSON.parse(e.data).reason)).toContain("withdrawn");
  });

  it("links the question before the provider is called, so a reply during a stalled send answers it and the ack changes nothing", async () => {
    const h = harness();
    await ready(h);
    const original = h.provider.send.bind(h.provider);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let stalled!: () => void;
    const inFlight = new Promise<void>((r) => (stalled = r));
    let first = true;
    h.provider.send = async (req) => {
      // Only the question stalls; the service's own reply to the answer goes straight through.
      if (first) {
        first = false;
        stalled();
        await gate;
      }
      return original(req);
    };
    const asking = ask(h);
    await inFlight;
    // The send is still with the provider; the question already knows its message.
    expect(h.raw.prepare("SELECT message_id IS NOT NULL AS linked, nonce FROM questions WHERE id = ?").get(Q1)).toEqual({ linked: 1, nonce: null });
    expect(await h.inbound(ALICE_PHONE, "Acme")).toBe(204);
    expect((await read(h)).json.question).toMatchObject({ status: "answered", answer: { text: "Acme" } });
    release();
    expect((await asking).json.question).toMatchObject({ status: "answered", answer: { text: "Acme" } });
    expect((await read(h)).json.question).toMatchObject({ status: "answered", answer: { text: "Acme" } });
    expect(answered(h)).toHaveLength(1);
  });

  it("settles a held question as unsent, once, when its message cannot go after quiet hours", async () => {
    const h = harness();
    await ready(h);
    expect((await h.call("PUT", "/v1/manage/quiet-hours", manageToken(), { start: "11:00", end: "13:00", timeZone: "UTC" })).status).toBe(204);
    expect((await ask(h)).json.question.status).toBe("open");
    const handle = h.raw.prepare("SELECT m.handle_id AS id FROM messages m JOIN questions q ON q.message_id = m.id WHERE q.id = ?").get(Q1) as { id: string };
    expect((await h.call("DELETE", `/v1/manage/handles/${handle.id}`, manageToken())).status).toBe(204);
    h.state.clock = Date.UTC(2026, 11, 8, 13, 1, 0);
    await deliverDeferred(h.core);
    const q = (await read(h)).json.question;
    expect(q.status).toBe("refused");
    expect(q.answer).toBeUndefined();
    const [e, ...rest] = answered(h);
    expect(rest).toEqual([]);
    expect(e!.subject).toBe(messagingUrn("question", Q1));
    expect(JSON.parse(e!.data)).toMatchObject({ org: ORG_A, person: ALICE, question: Q1, agent: AGENT, outcome: "unsent" });
    // Running it again sends nothing and tells nobody twice.
    await deliverDeferred(h.core);
    expect(answered(h)).toHaveLength(1);
    expect((await read(h)).json.question.status).toBe("refused");
  });

  it("settles a question as unsent, once, when the provider reports its message was not delivered", async () => {
    const h = harness();
    await ready(h);
    expect((await ask(h)).json.question.status).toBe("open");
    const sent = h.raw.prepare("SELECT m.provider, m.provider_message_id AS pid FROM messages m JOIN questions q ON q.message_id = m.id WHERE q.id = ?").get(Q1) as { provider: string; pid: string };
    // Accepted by the provider, nothing heard yet: still open.
    expect((await read(h)).json.question.status).toBe("open");
    expect(answered(h)).toHaveLength(0);
    const receipt = (id: string, status: "failed" | "delivered") => ({ deliveryId: id, providerMessageId: sent.pid, status, at: h.state.clock });
    expect(await applyReceipts(h.core, sent.provider, [receipt("rcp_1", "failed")])).toBe(1);
    // Settled by the receipt itself, before anyone reads it.
    expect(h.raw.prepare("SELECT status, reason FROM questions WHERE id = ?").get(Q1)).toEqual({ status: "refused", reason: "undelivered" });
    expect(answered(h)).toHaveLength(1);
    expect((await read(h)).json.question).toMatchObject({ status: "refused", reason: "undelivered" });
    expect(answered(h).map((e) => JSON.parse(e.data))).toEqual([expect.objectContaining({ question: Q1, outcome: "unsent" })]);
    // The same receipt again, and a late "delivered": the message's own receipts as ever, the question stays settled.
    expect(await applyReceipts(h.core, sent.provider, [receipt("rcp_1", "failed")])).toBe(0);
    await applyReceipts(h.core, sent.provider, [receipt("rcp_2", "delivered")]);
    expect(h.raw.prepare("SELECT delivery FROM messages WHERE provider_message_id = ?").get(sent.pid)).toEqual({ delivery: "delivered" });
    expect((await read(h)).json.question.status).toBe("refused");
    expect(answered(h)).toHaveLength(1);
    // A reply now is an ordinary message.
    await h.inbound(ALICE_PHONE, "Acme");
    expect(answered(h)).toHaveLength(1);
  });

  it("reads a question whose message failed delivery as unsent even if the receipt left it open", async () => {
    const h = harness();
    await ready(h);
    await ask(h);
    // As if an older build recorded the failed receipt without settling the question.
    h.raw.prepare("UPDATE messages SET delivery = 'failed' WHERE id = (SELECT message_id FROM questions WHERE id = ?)").run(Q1);
    expect((await read(h)).json.question).toMatchObject({ status: "refused", reason: "undelivered" });
    expect((await read(h)).json.question.status).toBe("refused");
    expect(answered(h).map((e) => JSON.parse(e.data).outcome)).toEqual(["unsent"]);
  });

  it("does not send a held question that expired before quiet hours ended, even if nobody closed it", async () => {
    const h = harness();
    await ready(h);
    expect((await h.call("PUT", "/v1/manage/quiet-hours", manageToken(), { start: "11:00", end: "13:00", timeZone: "UTC" })).status).toBe(204);
    const sends = h.provider.textsTo(ALICE_PHONE).length;
    await h.call("POST", "/v1/questions", layer(), { id: Q1, agent: AGENT, name: "Triage", person: ALICE, text: "Which client?", expiresAt: h.state.clock + 30 * 60_000 });
    h.state.clock = Date.UTC(2026, 11, 8, 13, 1, 0);
    expect(await deliverDeferred(h.core)).toBe(0);
    expect(h.provider.textsTo(ALICE_PHONE)).toHaveLength(sends);
  });

  it("keeps an id closed when its close arrives before its create, and the create then sends nothing", async () => {
    const h = harness();
    await ready(h);
    expect((await h.call("PUT", "/v1/manage/quiet-hours", manageToken(), { start: "11:00", end: "13:00", timeZone: "UTC" })).status).toBe(204);
    const sends = h.provider.textsTo(ALICE_PHONE).length;
    const close = await h.call("POST", `/v1/questions/${Q1}/close`, layer(), { agent: AGENT });
    expect(close.status).toBe(200);
    expect(close.json.question).toMatchObject({ id: Q1, status: "closed", reason: "withdrawn" });
    // The row names nobody and holds no code.
    expect(h.raw.prepare("SELECT person_id, nonce_hash, nonce, message_id FROM questions WHERE id = ?").get(Q1)).toEqual({ person_id: null, nonce_hash: null, nonce: null, message_id: null });
    const a = await ask(h);
    expect(a.json.question).toMatchObject({ status: "closed", reason: "withdrawn" });
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE direction = 'out' AND idempotency_key = ?").get(`question:${Q1}`)).toEqual({ n: 0 });
    h.state.clock = Date.UTC(2026, 11, 8, 13, 1, 0);
    expect(await deliverDeferred(h.core)).toBe(0);
    expect(h.provider.textsTo(ALICE_PHONE)).toHaveLength(sends);
    expect(answered(h)).toHaveLength(0);
    // A reply now is an ordinary message.
    await h.inbound(ALICE_PHONE, "Acme");
    expect(answered(h)).toHaveLength(0);
  });

  it("never lets one agent's early close take another agent's or workspace's question id", async () => {
    const h = harness();
    await ready(h);
    await ask(h);
    expect((await h.call("POST", `/v1/questions/${Q1}/close`, layer(), { agent: OTHER_AGENT })).status).toBe(404);
    expect((await h.call("POST", `/v1/questions/${Q1}/close`, layer(ORG_B), { agent: AGENT })).status).toBe(404);
    expect((await read(h)).json.question.status).toBe("open");
    // An id another agent closed first is that agent's: asking with it is a conflict, not a takeover.
    expect((await h.call("POST", `/v1/questions/${Q2}/close`, layer(), { agent: OTHER_AGENT })).json.question.status).toBe("closed");
    expect((await ask(h, { id: Q2 })).status).toBe(409);
  });

  it("takes no answer once closed or expired, and an answer that won first stays the answer", async () => {
    const h = harness();
    await ready(h);
    await ask(h);
    const closed = await h.call("POST", `/v1/questions/${Q1}/close`, layer(), { agent: AGENT });
    expect(closed.json.question).toMatchObject({ status: "closed", reason: "closed" });
    await h.inbound(ALICE_PHONE, "Acme");
    expect(answered(h)).toHaveLength(0);

    await ask(h, { id: Q2 });
    h.state.clock += QUESTION_TTL_MS;
    expect((await read(h, Q2)).json.question).toMatchObject({ status: "closed", reason: "expired" });
    await h.inbound(ALICE_PHONE, "Acme");
    expect(answered(h)).toHaveLength(0);
    expect((await h.call("POST", `/v1/questions/${Q2}/close`, layer(), { agent: AGENT })).json.question).toMatchObject({ status: "closed", reason: "expired" });

    const h2 = harness();
    await ready(h2);
    await ask(h2);
    await h2.inbound(ALICE_PHONE, "Acme");
    expect((await h2.call("POST", `/v1/questions/${Q1}/close`, layer(), { agent: AGENT })).json.question).toMatchObject({ status: "answered", answer: { text: "Acme" } });
  });

  it("asks only someone who chose the agent, through the same consent as any send", async () => {
    const h = harness();
    await h.linked();
    const a = await ask(h);
    expect(a.json.question).toMatchObject({ status: "refused", reason: "not_permitted" });
    // Settled with the refusal, in the same batch: the asker is told once that it never went.
    expect(answered(h).map((e) => JSON.parse(e.data).outcome)).toEqual(["unsent"]);
    await h.inbound(ALICE_PHONE, "Acme");
    expect(answered(h)).toHaveLength(1);
    expect((await read(h)).json.question).toMatchObject({ status: "refused", reason: "not_permitted" });
  });

  it("never leaves a question open on a message that did not go, whatever stopped in between", async () => {
    const h = harness();
    await h.linked();
    await ask(h);
    // As if an older build stopped after recording the refused message and linking it, before settling the question.
    h.raw.prepare("UPDATE questions SET status = 'open', reason = NULL, settled_at = NULL, settled_by = NULL WHERE id = ?").run(Q1);
    h.raw.prepare("DELETE FROM outbox WHERE type = ?").run(MESSAGING_EVENT_TYPES.questionAnswered);
    // A retried ask, a read and a close all see it as it is: never sent, told once.
    expect((await ask(h)).json.question).toMatchObject({ status: "refused", reason: "not_permitted" });
    expect((await read(h)).json.question).toMatchObject({ status: "refused", reason: "not_permitted" });
    expect((await h.call("POST", `/v1/questions/${Q1}/close`, layer(), { agent: AGENT })).json.question).toMatchObject({ status: "refused" });
    expect(answered(h).map((e) => JSON.parse(e.data).outcome)).toEqual(["unsent"]);
  });

  it("is the agent layer's alone, and another agent's or workspace's question is not there", async () => {
    const h = harness();
    await ready(h);
    expect((await ask(h, { token: productToken({ app: "podium" }) })).status).toBe(403);
    expect((await h.call("POST", "/v1/questions", agentToken(), {})).status).toBe(401);
    await ask(h);
    expect((await read(h, Q1, OTHER_AGENT)).status).toBe(404);
    expect((await h.call("GET", `/v1/questions/${Q1}?agent=${AGENT}`, layer(ORG_B))).status).toBe(404);
    // The same id cannot be taken over by another agent.
    expect((await ask(h, { agent: OTHER_AGENT })).status).toBe(409);
    // Nor asked for longer than a day.
    expect((await h.call("POST", "/v1/questions", layer(), { id: Q2, agent: AGENT, name: "Triage", person: ALICE, text: "?", expiresAt: h.state.clock + 2 * QUESTION_TTL_MS })).status).toBe(400);
  });

  it("closes a person's questions when they leave the workspace, and erases them with the account", async () => {
    const h = harness();
    await ready(h);
    await ask(h);
    await h.call("POST", "/v1/lifecycle", lifecycleToken(), { events: [{ id: "evt_left_0001", type: ACCOUNTS_EVENT_TYPES.memberRemoved, orgid: ORG_A, data: { org: ORG_A, memberId: "mem_00000001", userId: ALICE, role: "member", reason: "left", by: ALICE } }] });
    expect((await read(h)).json.question).toMatchObject({ status: "closed", reason: "member_removed" });
    await h.call("POST", "/v1/lifecycle", lifecycleToken(), { events: [{ id: "evt_gone_0001", type: ACCOUNTS_EVENT_TYPES.personErased, orgid: ORG_A, data: { org: ORG_A, userId: ALICE, by: ALICE } }] });
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM questions").get()).toEqual({ n: 0 });
  });

  describe("in a thread started on the question", () => {
    // Slack's "Reply in thread" on a question sent at the top of a direct message names the thread by the
    // question's own message, not by the conversation it was sent in.
    async function onQuestion(h: ReturnType<typeof harness>) {
      const row = h.raw.prepare("SELECT m.provider_message_id AS root, hd.line, hd.provider FROM messages m JOIN questions q ON q.message_id = m.id JOIN handles hd ON hd.id = m.handle_id WHERE q.id = ?").get(Q1) as { root: string; line: string | null; provider: string | null };
      let n = 0;
      return (text: string, conversation = row.root) =>
        receive(h.core, [{ deliveryId: `thr_${++n}`, providerMessageId: `pt_${n}`, channel: "imessage", from: ALICE_PHONE, conversation, line: row.line ?? "", text, senderKind: "human", at: h.state.clock }], row.provider ?? undefined);
    }

    it("an uncoded reply answers it", async () => {
      const h = harness();
      await ready(h);
      await ask(h);
      const say = await onQuestion(h);
      expect(await say("Acme")).toEqual(["answer"]);
      expect((await read(h)).json.question.answer.text).toBe("Acme");
      expect(answered(h)).toHaveLength(1);
    });

    it("a coded reply answers it, and the code of another question in its own thread answers that one", async () => {
      const h = harness();
      await ready(h);
      await ask(h, { id: Q1, text: "Which client?" });
      const code1 = codeIn(h.provider.textsTo(ALICE_PHONE).at(-1)!);
      await ask(h, { id: Q2, text: "Which week?" });
      const say = await onQuestion(h);
      expect(await say(`${code1} Acme`)).toEqual(["answer"]);
      expect((await read(h, Q1)).json.question.answer.text).toBe("Acme");
      expect((await read(h, Q2)).json.question.status).toBe("open");
    });

    it("an uncoded reply in a thread on some other message is not an answer", async () => {
      const h = harness();
      await ready(h);
      await ask(h);
      const say = await onQuestion(h);
      expect(await say("Acme", "conv_elsewhere:12345")).not.toEqual(["answer"]);
      expect((await read(h)).json.question.status).toBe("open");
    });
  });

  describe("in a shared thread", () => {
    async function thread(h: ReturnType<typeof harness>) {
      const row = h.raw.prepare("SELECT m.conversation, hd.line, hd.provider FROM messages m JOIN questions q ON q.message_id = m.id JOIN handles hd ON hd.id = m.handle_id WHERE q.id = ?").get(Q1) as { conversation: string; line: string | null; provider: string | null };
      let n = 0;
      return (from: string, text: string, conversation = row.conversation) =>
        receive(h.core, [{ deliveryId: `amb_${++n}_${from}`, providerMessageId: `pm_${n}`, channel: "imessage", from, conversation, line: row.line ?? "", text, senderKind: "human", at: h.state.clock, ambient: true }], row.provider ?? undefined);
    }

    it("a coded reply in the question's thread answers it", async () => {
      const h = harness();
      await ready(h);
      await ask(h);
      const code = codeIn(h.provider.textsTo(ALICE_PHONE).at(-1)!);
      const say = await thread(h);
      expect(await say(ALICE_PHONE, `${code} Acme`)).toEqual(["answer"]);
      expect((await read(h)).json.question.answer.text).toBe("Acme");
      // The code again, now the question is closed: told so, nothing recorded.
      expect(await say(ALICE_PHONE, `${code} Globex`)).toEqual(["answer"]);
      expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toBe("That question is closed.");
      expect(answered(h)).toHaveLength(1);
    });

    it("a coded reply in the thread answers it while the send is still in flight, and the acknowledgement changes nothing", async () => {
      const h = harness();
      await ready(h);
      const original = h.provider.send.bind(h.provider);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let stalled!: () => void;
      const inFlight = new Promise<void>((r) => (stalled = r));
      let first = true;
      h.provider.send = async (req) => {
        if (first) {
          first = false;
          stalled();
          await gate;
          return { ...(await original(req)), conversation: "some-other-thread" };
        }
        return original(req);
      };
      const asking = ask(h);
      await inFlight;
      // The thread it is going into is known before the provider answers.
      const before = h.raw.prepare("SELECT m.conversation FROM messages m JOIN questions q ON q.message_id = m.id WHERE q.id = ?").get(Q1) as { conversation: string | null };
      expect(before.conversation).not.toBeNull();
      const code = codeIn((h.raw.prepare("SELECT m.text FROM messages m JOIN questions q ON q.message_id = m.id WHERE q.id = ?").get(Q1) as { text: string }).text);
      const say = await thread(h);
      expect(await say(ALICE_PHONE, `${code} Acme`)).toEqual(["answer"]);
      expect((await read(h)).json.question.answer.text).toBe("Acme");
      release();
      expect((await asking).json.question).toMatchObject({ status: "answered", answer: { text: "Acme" } });
      // The acknowledgement never moves the message to another thread.
      expect(h.raw.prepare("SELECT m.conversation FROM messages m JOIN questions q ON q.message_id = m.id WHERE q.id = ?").get(Q1)).toEqual(before);
      expect(answered(h)).toHaveLength(1);
    });

    it("a reply heard in a thread started on the question itself answers it, coded or not", async () => {
      const h = harness();
      await ready(h);
      await ask(h);
      const code = codeIn(h.provider.textsTo(ALICE_PHONE).at(-1)!);
      const root = (h.raw.prepare("SELECT m.provider_message_id AS root FROM messages m JOIN questions q ON q.message_id = m.id WHERE q.id = ?").get(Q1) as { root: string }).root;
      const say = await thread(h);
      expect(await say(ALICE_PHONE, `${code} Acme`, root)).toEqual(["answer"]);
      expect((await read(h)).json.question.answer.text).toBe("Acme");

      const h2 = harness();
      await ready(h2);
      await ask(h2);
      const root2 = (h2.raw.prepare("SELECT m.provider_message_id AS root FROM messages m JOIN questions q ON q.message_id = m.id WHERE q.id = ?").get(Q1) as { root: string }).root;
      const say2 = await thread(h2);
      expect(await say2(ALICE_PHONE, "Globex", root2)).toEqual(["answer"]);
      expect((await read(h2)).json.question.answer.text).toBe("Globex");
    });

    it("an uncoded reply from the person asked, in that thread, answers it", async () => {
      const h = harness();
      await ready(h);
      await ask(h);
      const say = await thread(h);
      // Elsewhere it is ordinary chatter.
      expect(await say(ALICE_PHONE, "Acme", "some-other-thread")).not.toEqual(["answer"]);
      expect((await read(h)).json.question.status).toBe("open");
      expect(await say(ALICE_PHONE, "Acme")).toEqual(["answer"]);
      expect((await read(h)).json.question.answer.text).toBe("Acme");
    });

    it("a reply from someone else in the thread stays ambient and leaves the question open", async () => {
      const h = harness();
      await ready(h);
      await ready(h, BOB, BOB_PHONE);
      await ask(h);
      const say = await thread(h);
      expect(await say(BOB_PHONE, "Acme")).not.toEqual(["answer"]);
      expect((await read(h)).json.question.status).toBe("open");
      expect(answered(h)).toHaveLength(0);
    });
  });
});
