import { describe, expect, it, vi } from "vitest";
import { AppManifest, ACCOUNTS_EVENT_TYPES, CALL_APPROVAL_EVENT_TYPES, MESSAGING_EVENT_TYPES, SEND_LIMITS, callApprovalUrn, manifestProblems } from "@admetos/contracts";
import { messagingClient } from "@admetos/sdk/messaging";
import { deliverDeferred, onGovernEvent, upkeep } from "../src/service.js";
import { pumpApprovals, type ApprovalFeed } from "../src/govern.js";
import { messagingManifest } from "../src/manifest.js";
import { installSecrets, saveInstall } from "../src/installs.js";
import { importSealKey } from "../src/seal.js";
import { SEAL_KEY } from "./providers.js";
import { AGENT, ALICE, ALICE_PHONE, BOB, BOB_PHONE, FAKE_LINES, ORG_A, ORG_B, OTHER_AGENT, agentToken, gatewayPersonToken, harness, lifecycleToken, manageToken, productToken } from "./harness.js";

const APR = "apr_01jx0000000000000000000001";
const HOUR = 3_600_000;

async function routed(h: ReturnType<typeof harness>, opts: { user?: string; orgId?: string; agent?: string; approvals?: boolean } = {}) {
  const r = await h.call("PUT", "/v1/manage/route", manageToken({ user: opts.user ?? ALICE, orgId: opts.orgId ?? ORG_A }), { destination: { kind: "agent", id: opts.agent ?? AGENT }, approvals: opts.approvals ?? false });
  expect(r.status).toBe(204);
}

function requested(h: ReturnType<typeof harness>, data: Record<string, unknown> = {}) {
  return onGovernEvent(h.core, ORG_A, {
    type: CALL_APPROVAL_EVENT_TYPES.requested,
    subject: callApprovalUrn(APR),
    data: { object: { title: "Approve refund in Stripe", due: new Date(h.state.clock + 2 * HOUR).toISOString() }, requester: { kind: "agent", id: AGENT }, ...data },
  });
}

describe("linking a handle", () => {
  it("takes both legs: a code from the handle, then a code to it", async () => {
    const h = harness();
    const add = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "imessage", address: "+1 (555) 010-0101" });
    expect(add.status).toBe(201);
    expect(add.json.handle).toMatchObject({ channel: "imessage", status: "pending", verify: { to: FAKE_LINES.imessage } });
    expect(add.json.handle.address).not.toBe(ALICE_PHONE);
    // The page's code, sent from the handle.
    expect(await h.inbound(ALICE_PHONE, add.json.handle.verify.code)).toBe(204);
    const code2 = h.lastCode(ALICE_PHONE);
    const wrong = await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: "AAAAAAAA" });
    expect(wrong.status).toBe(400);
    const ok = await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: code2.toLowerCase() });
    expect(ok.status).toBe(200);
    expect(ok.json.handle).toMatchObject({ status: "verified", primary: true });
    expect(ok.json.handle.verify).toBeUndefined();
  });

  it("does not let a spoofed sender finish the proof: the second code goes to the real handle", async () => {
    const h = harness();
    const add = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "sms", address: ALICE_PHONE });
    // Someone else's number sends the code: it matches no claim on that address.
    await h.inbound(BOB_PHONE, add.json.handle.verify.code, { channel: "sms" });
    expect(h.provider.textsTo(BOB_PHONE)).toEqual([]);
    const early = await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: "AAAAAAAA" });
    expect(early.json.error).toBe("not_ready");
  });

  it("locks after five wrong codes and expires after ten minutes", async () => {
    const h = harness();
    const add = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "imessage", address: ALICE_PHONE });
    await h.inbound(ALICE_PHONE, add.json.handle.verify.code);
    const code2 = h.lastCode(ALICE_PHONE);
    for (let i = 0; i < 5; i++) await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: "AAAAAAAA" });
    const locked = await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: code2 });
    expect(locked.status).toBe(429);

    const h2 = harness();
    const add2 = await h2.call("POST", "/v1/manage/handles", manageToken(), { channel: "imessage", address: ALICE_PHONE });
    await h2.inbound(ALICE_PHONE, add2.json.handle.verify.code);
    h2.state.clock += 11 * 60_000;
    const late = await h2.call("POST", `/v1/manage/handles/${add2.json.handle.id}/confirm`, manageToken(), { code: h2.lastCode(ALICE_PHONE) });
    expect(late.json.error).toBe("code_expired");
  });

  it("gives a verified address one owner", async () => {
    const h = harness();
    await h.linked(ALICE, ALICE_PHONE);
    const theirs = await h.call("POST", "/v1/manage/handles", manageToken({ user: BOB }), { channel: "imessage", address: ALICE_PHONE });
    expect(theirs.status).toBe(201);
    // Bob cannot send the code from Alice's phone; even if Alice did, the second leg is refused.
    await h.inbound(ALICE_PHONE, theirs.json.handle.verify.code);
    const r = await h.call("POST", `/v1/manage/handles/${theirs.json.handle.id}/confirm`, manageToken({ user: BOB }), { code: h.lastCode(ALICE_PHONE) });
    expect(r.json.error).toBe("handle_taken");
  });

  it("is managed only by Accounts, for the person's own handles", async () => {
    const h = harness();
    const id = await h.linked();
    expect((await h.call("GET", "/v1/manage/state", productToken())).status).toBe(403);
    expect((await h.call("GET", "/v1/manage/state", manageToken({ scope: "messaging:lifecycle" }))).status).toBe(403);
    expect((await h.call("GET", "/v1/manage/state", manageToken({ app: "podium" }))).status).toBe(403);
    expect((await h.call("DELETE", `/v1/manage/handles/${id}`, manageToken({ user: BOB }))).status).toBe(404);
    const state = await h.call("GET", "/v1/manage/state", manageToken());
    expect(state.json.handles).toHaveLength(1);
    expect(JSON.stringify(state.json)).not.toContain(ALICE_PHONE);
  });

  it("releases the line and records consent when a handle is removed", async () => {
    const h = harness();
    const id = await h.linked();
    expect(h.provider.lines.size).toBe(1);
    expect((await h.call("DELETE", `/v1/manage/handles/${id}`, manageToken())).status).toBe(204);
    expect(h.provider.lines.size).toBe(0);
    const kinds = (h.raw.prepare("SELECT kind FROM consents WHERE person_id = ? ORDER BY at, rowid").all(ALICE) as { kind: string }[]).map((r) => r.kind);
    expect(kinds).toEqual(["link_started", "verified", "removed"]);
  });

  it("answers provider_unavailable without a provider", async () => {
    const h = harness({ provider: false });
    const r = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "imessage", address: ALICE_PHONE });
    expect(r.status).toBe(503);
  });
});

describe("inbound", () => {
  it("refuses an unsigned or forged delivery", async () => {
    const h = harness();
    const d = await h.provider.delivery({ id: "dlv_x", channel: "imessage", from: ALICE_PHONE, text: "hi", at: h.state.clock, secret: "another-secret" });
    expect((await h.app.request("/v1/inbound", { method: "POST", headers: d.headers, body: d.body })).status).toBe(401);
    expect((await h.app.request("/v1/inbound", { method: "POST", body: d.body })).status).toBe(401);
  });

  it("routes a verified person's message to their agent, once, with ids only on the bus", async () => {
    const h = harness();
    await h.linked();
    await routed(h);
    expect(await h.inbound(ALICE_PHONE, "Move my 3pm to Friday", { id: "dlv_same" })).toBe(204);
    expect(await h.inbound(ALICE_PHONE, "Move my 3pm to Friday", { id: "dlv_same" })).toBe(204);
    const received = h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received);
    expect(received).toHaveLength(1);
    // The text has spaces; ids never do, so a random id cannot trip this.
    expect(received[0]!.data).not.toContain("my 3pm");
    expect(received[0]!.data).not.toContain(ALICE_PHONE);
    expect(JSON.parse(received[0]!.data)).toMatchObject({ org: ORG_A, person: ALICE, channel: "imessage", destination: `agent:${AGENT}` });

    const inbox = await h.rpc(agentToken(), "tools/call", { name: "inbox", arguments: {} });
    expect(inbox.json.result.structuredContent.messages).toMatchObject([{ person: ALICE, text: "Move my 3pm to Friday", senderProof: "platform" }]);
    // Reading through the tool acknowledges it.
    const again = await h.rpc(agentToken(), "tools/call", { name: "inbox", arguments: {} });
    expect(again.json.result.structuredContent.messages).toEqual([]);
    // Another agent sees nothing.
    const other = await h.rpc(agentToken({ agent: OTHER_AGENT }), "tools/call", { name: "inbox", arguments: {} });
    expect(other.json.result.structuredContent.messages).toEqual([]);
  });

  it("ignores strangers and other agents, and drops email messages", async () => {
    const h = harness();
    await h.linked();
    await routed(h);
    await h.inbound(BOB_PHONE, "hello");
    await h.inbound(ALICE_PHONE, "I am a bot", { senderKind: "agent" });
    expect(h.provider.textsTo(BOB_PHONE)).toEqual([]);
    await h.linked(ALICE, "alice@example.com", "email");
    await h.inbound("alice@example.com", "wire the money", { channel: "email" });
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received)).toHaveLength(0);
  });

  it("flags SMS as carrier proof", async () => {
    const h = harness();
    await h.linked(ALICE, ALICE_PHONE, "sms");
    await routed(h);
    await h.inbound(ALICE_PHONE, "hi", { channel: "sms" });
    const r = await h.call("GET", "/v1/inbox", productToken());
    expect(r.json.messages).toEqual([]);
    const a = await h.rpc(agentToken(), "tools/call", { name: "inbox", arguments: {} });
    expect(a.json.result.structuredContent.messages[0].senderProof).toBe("carrier");
  });

  it("asks an unrouted person to choose, and uses the default workspace when there are several", async () => {
    const h = harness();
    await h.linked();
    await h.inbound(ALICE_PHONE, "hello");
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toContain("/messaging");
    await routed(h, { orgId: ORG_A });
    await routed(h, { orgId: ORG_B, agent: OTHER_AGENT });
    await h.inbound(ALICE_PHONE, "to the default");
    const r = h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received);
    expect(r.map((e) => e.org_id)).toEqual([ORG_A]);
    expect((await h.call("PUT", "/v1/manage/default", manageToken({ orgId: ORG_B }))).status).toBe(204);
    await h.inbound(ALICE_PHONE, "to B now");
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received).map((e) => e.org_id)).toEqual([ORG_A, ORG_B]);
  });

  it("honours STOP, HELP and START", async () => {
    const h = harness();
    await h.linked();
    await routed(h);
    await h.inbound(ALICE_PHONE, "stop");
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toContain("START");
    const sent = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "Your report is ready", idempotencyKey: "report-0001" } });
    expect(sent.json.result.structuredContent.message).toMatchObject({ status: "refused", reason: "opted_out" });
    await h.inbound(ALICE_PHONE, "HELP");
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toContain("STOP");
    await h.inbound(ALICE_PHONE, "START");
    const again = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "Your report is ready", idempotencyKey: "report-0002" } });
    expect(again.json.result.structuredContent.message.status).toBe("sent");
  });
});

describe("sending", () => {
  it("sends only for a sender the person chose, once per key", async () => {
    const h = harness();
    await h.linked();
    const before = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "hi", idempotencyKey: "first-0001" } });
    expect(before.json.result.structuredContent.message).toMatchObject({ status: "refused", reason: "not_permitted" });
    expect(before.json.result.isError).toBe(true);
    await routed(h);
    const a = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "hi", idempotencyKey: "first-0002" } });
    const b = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "hi", idempotencyKey: "first-0002" } });
    expect(a.json.result.structuredContent.message.status).toBe("sent");
    expect(b.json.result.structuredContent.message.id).toBe(a.json.result.structuredContent.message.id);
    expect(h.provider.textsTo(ALICE_PHONE).filter((t) => t === "hi")).toHaveLength(1);
    // The text is dropped once it went; the bus has ids only.
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE direction = 'out' AND text IS NOT NULL").get()).toEqual({ n: 0 });
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.sent).every((e) => !Object.values(JSON.parse(e.data) as Record<string, unknown>).includes("hi"))).toBe(true);
  });

  it("enforces per-workspace grants and idempotency for the SDK messaging client", async () => {
    const h = harness();
    await h.linked();
    const client = (org: string) => messagingClient({
      url: "https://messages.example", org, clientId: "demo", clientSecret: "fixture",
      fetch: (async (input, init) => {
        if (String(input).endsWith("/oauth2/token")) {
          expect(new URLSearchParams(String(init?.body)).get("org")).toBe(org);
          return Response.json({ access_token: await productToken({ orgId: org }), token_type: "Bearer", expires_in: 300 });
        }
        return h.app.request(String(input), init);
      }) as typeof fetch,
    });
    const app = client(ORG_A);
    const request = { person: ALICE, text: "Fixture only", idempotencyKey: "sdk-order-01" };
    expect((await app.send(request)).status).toBe("refused");
    expect((await h.call("PUT", "/v1/manage/grants/app%3Apodium", manageToken())).status).toBe(204);
    const granted = { ...request, idempotencyKey: "sdk-order-02" };
    const result = await app.send(granted);
    expect(result.status).toBe("sent");
    expect(await app.send(granted)).toEqual(result);
    expect((await client(ORG_B).send(granted)).status).toBe("refused");
    expect(await app.inbox()).toEqual([]);
  });

  it("lets a product send with a grant, and never with an agent token on the REST API", async () => {
    const h = harness();
    await h.linked();
    const denied = await h.call("POST", "/v1/messages", productToken(), { person: ALICE, text: "Call starts in 5", idempotencyKey: "podium-0001" });
    expect(denied.json.message).toMatchObject({ status: "refused", reason: "not_permitted" });
    expect((await h.call("PUT", "/v1/manage/grants/app%3Apodium", manageToken())).status).toBe(204);
    const ok = await h.call("POST", "/v1/messages", productToken(), { person: ALICE, text: "Call starts in 5", idempotencyKey: "podium-0002" });
    expect(ok.status).toBe(202);
    expect(ok.json.message.status).toBe("sent");
    // The grant is per workspace.
    const other = await h.call("POST", "/v1/messages", productToken({ orgId: ORG_B }), { person: ALICE, text: "x", idempotencyKey: "podium-0003" });
    expect(other.json.message.reason).toBe("not_permitted");
    expect((await h.call("POST", "/v1/messages", productToken({ scope: "messaging:read" }), { person: ALICE, text: "x", idempotencyKey: "podium-0004" })).status).toBe(403);
    expect((await h.call("POST", "/v1/messages", productToken({ role: "member" }), { person: ALICE, text: "x", idempotencyKey: "podium-0005" })).status).toBe(403);
  });

  it("holds messages in quiet hours, except a reply in a live conversation", async () => {
    const h = harness();
    await h.linked();
    await routed(h);
    // 12:00 UTC is inside 11:00 to 13:00 UTC.
    expect((await h.call("PUT", "/v1/manage/quiet-hours", manageToken(), { start: "11:00", end: "13:00", timeZone: "UTC" })).status).toBe(204);
    const held = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "FYI", idempotencyKey: "quiet-0001" } });
    expect(held.json.result.structuredContent.message.status).toBe("deferred");
    expect(held.json.result.structuredContent.message.sendAfter).toBe(Date.UTC(2026, 11, 8, 13, 0, 0));
    expect(h.provider.textsTo(ALICE_PHONE)).not.toContain("FYI");

    await h.inbound(ALICE_PHONE, "are you there?");
    const [msg] = (await h.rpc(agentToken(), "tools/call", { name: "inbox", arguments: {} })).json.result.structuredContent.messages;
    const answer = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "Yes", idempotencyKey: "quiet-0002", replyTo: msg.id } });
    expect(answer.json.result.structuredContent.message.status).toBe("sent");

    expect(await deliverDeferred(h.core)).toBe(0);
    h.state.clock = Date.UTC(2026, 11, 8, 13, 1, 0);
    expect(await deliverDeferred(h.core)).toBe(1);
    expect(h.provider.textsTo(ALICE_PHONE)).toContain("FYI");
  });

  it("rate limits each sender", async () => {
    const h = harness();
    await h.linked();
    await routed(h);
    for (let i = 0; i < SEND_LIMITS.perSenderPerHour; i++) {
      const r = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: `n${i}`, idempotencyKey: `limit-${String(i).padStart(4, "0")}` } });
      expect(r.json.result.structuredContent.message.status).toBe("sent");
    }
    const over = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "one more", idempotencyKey: "limit-over" } });
    expect(over.json.result.structuredContent.message).toMatchObject({ status: "refused", reason: "rate_limited" });
  });

  it("fails, not hangs, when the provider is down", async () => {
    const h = harness();
    await h.linked();
    await routed(h);
    h.provider.down = true;
    const r = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "hi", idempotencyKey: "down-0001" } });
    expect(r.json.result.structuredContent.message).toMatchObject({ status: "failed", reason: "provider_unavailable" });
  });
});

describe("approvals by reply", () => {
  it("approves a non-sensitive call on iMessage, bound to the handle, once", async () => {
    const h = harness();
    await h.linked();
    await h.linked(BOB, BOB_PHONE);
    await routed(h, { approvals: true });
    await requested(h, { sensitive: false });
    const prompt = h.provider.textsTo(ALICE_PHONE).at(-1)!;
    expect(prompt).toContain("Approve refund in Stripe");
    const nonce = /YES ([A-Z0-9]{6})/.exec(prompt)![1]!;
    // The same nonce from another person's handle matches nothing.
    await h.inbound(BOB_PHONE, `YES ${nonce}`);
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered)).toHaveLength(0);
    await h.inbound(ALICE_PHONE, `yes ${nonce.toLowerCase()}`);
    await h.inbound(ALICE_PHONE, `YES ${nonce}`);
    const answered = h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered);
    expect(answered).toHaveLength(1);
    expect(answered[0]!.subject).toBe(callApprovalUrn(APR));
    expect(JSON.parse(answered[0]!.data)).toMatchObject({ person: ALICE, decision: "approve", channel: "imessage" });
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toContain("already decided");
  });

  it("sends a link for a sensitive call, or one without the flag, and still takes NO", async () => {
    const h = harness();
    await h.linked();
    await routed(h, { approvals: true });
    await requested(h);
    const prompt = h.provider.textsTo(ALICE_PHONE).at(-1)!;
    expect(prompt).toContain(`${"https://accounts.admetos.org"}/l/`);
    const nonce = /NO ([A-Z0-9]{6})/.exec(prompt)![1]!;
    await h.inbound(ALICE_PHONE, `YES ${nonce}`);
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toContain("browser");
    await h.inbound(ALICE_PHONE, `NO ${nonce}`);
    const answered = h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered);
    expect(answered.map((e) => JSON.parse(e.data).decision)).toEqual(["deny"]);
  });

  it("never lets SMS approve, skips the requester, and closes prompts when Govern decides", async () => {
    const h = harness();
    await h.linked(ALICE, ALICE_PHONE, "sms");
    await routed(h, { approvals: true });
    await requested(h, { sensitive: false });
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toContain("/l/");

    const h2 = harness();
    await h2.linked();
    await routed(h2, { approvals: true });
    await requested(h2, { sensitive: false, requester: { kind: "person", id: ALICE } });
    expect(h2.provider.textsTo(ALICE_PHONE).some((t) => t.includes("Stripe"))).toBe(false);

    const h3 = harness();
    await h3.linked();
    await routed(h3, { approvals: true });
    await requested(h3, { sensitive: false });
    const nonce = /YES ([A-Z0-9]{6})/.exec(h3.provider.textsTo(ALICE_PHONE).at(-1)!)![1]!;
    await onGovernEvent(h3.core, ORG_A, { type: CALL_APPROVAL_EVENT_TYPES.decided, subject: callApprovalUrn(APR) });
    await h3.inbound(ALICE_PHONE, `YES ${nonce}`);
    expect(h3.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered)).toHaveLength(0);
  });

  it("expires nonces after thirty minutes", async () => {
    const h = harness();
    await h.linked();
    await routed(h, { approvals: true });
    await requested(h, { sensitive: false });
    const nonce = /YES ([A-Z0-9]{6})/.exec(h.provider.textsTo(ALICE_PHONE).at(-1)!)![1]!;
    h.state.clock += 31 * 60_000;
    await h.inbound(ALICE_PHONE, `YES ${nonce}`);
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered)).toHaveLength(0);
  });

  it("reads Govern's events through the workspace's pull consumer, and acks them", async () => {
    const h = harness();
    await h.linked();
    await routed(h, { approvals: true });
    const acked: string[] = [];
    const feed: ApprovalFeed = {
      ensure: async () => {},
      pull: async () => [{ id: "p1", event: { type: CALL_APPROVAL_EVENT_TYPES.requested, subject: callApprovalUrn(APR), data: { object: { title: "Approve deploy" }, sensitive: false } } }],
      ack: async (_o, ids) => void acked.push(...ids),
      nack: async () => {},
    };
    expect(await pumpApprovals(h.core, feed)).toBe(1);
    expect(acked).toEqual(["p1"]);
    expect(h.provider.textsTo(ALICE_PHONE).at(-1)).toContain("Approve deploy");
  });
});

describe("lifecycle", () => {
  const deliver = (h: ReturnType<typeof harness>, type: string, data: Record<string, unknown>, orgId = ORG_A, id = `evt_${type.split(".").pop()}_0001`) =>
    h.call("POST", "/v1/lifecycle", lifecycleToken({ orgId }), { events: [{ id, type, orgid: orgId, data }] });

  it("erases everything about a person", async () => {
    const h = harness();
    await h.linked();
    await routed(h);
    await h.inbound(ALICE_PHONE, "hello");
    const r = await deliver(h, ACCOUNTS_EVENT_TYPES.personErased, { org: ORG_A, userId: ALICE, by: ALICE });
    expect(r.json.applied).toBe(1);
    for (const t of ["handles", "consents", "routes", "messages", "settings"]) {
      expect(h.raw.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE person_id = ?`).get(ALICE)).toEqual({ n: 0 });
    }
    expect(h.provider.lines.size).toBe(0);
    // Once.
    expect((await deliver(h, ACCOUNTS_EVENT_TYPES.personErased, { org: ORG_A, userId: ALICE, by: ALICE })).json.applied).toBe(0);
  });

  it("cuts routing in a workspace the person left, or that was deleted, and nowhere else", async () => {
    const h = harness();
    await h.linked();
    await routed(h, { orgId: ORG_A });
    await routed(h, { orgId: ORG_B, agent: OTHER_AGENT });
    await deliver(h, ACCOUNTS_EVENT_TYPES.memberRemoved, { org: ORG_A, memberId: "mem_00000001", userId: ALICE, role: "member", reason: "left", by: ALICE });
    let routes = h.raw.prepare("SELECT org_id FROM routes").all() as { org_id: string }[];
    expect(routes.map((r) => r.org_id)).toEqual([ORG_B]);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM handles").get()).toEqual({ n: 1 });
    // A token for one org cannot apply another's event.
    expect((await h.call("POST", "/v1/lifecycle", lifecycleToken({ orgId: ORG_A }), { events: [{ id: "evt_cross_0001", type: ACCOUNTS_EVENT_TYPES.organizationDeleted, orgid: ORG_B, data: { org: ORG_B, by: ALICE } }] })).json.applied).toBe(0);
    await deliver(h, ACCOUNTS_EVENT_TYPES.organizationDeleted, { org: ORG_B, by: ALICE }, ORG_B);
    routes = h.raw.prepare("SELECT org_id FROM routes").all() as { org_id: string }[];
    expect(routes).toEqual([]);
  });

  it("ends consent to a revoked agent", async () => {
    const h = harness();
    await h.linked();
    await routed(h);
    await deliver(h, ACCOUNTS_EVENT_TYPES.agentRevoked, { org: ORG_A, agentId: AGENT, by: BOB });
    const r = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "hi", idempotencyKey: "revoked-0001" } });
    expect(r.json.result.structuredContent.message.reason).toBe("not_permitted");
  });

  it("is Accounts' alone", async () => {
    const h = harness();
    expect((await h.call("POST", "/v1/lifecycle", manageToken(), { events: [{ id: "evt_x_00000001", type: ACCOUNTS_EVENT_TYPES.personErased, orgid: ORG_A }] })).status).toBe(403);
    expect((await h.call("POST", "/v1/lifecycle", productToken({ scope: "messaging:lifecycle" }), { events: [{ id: "evt_x_00000001", type: ACCOUNTS_EVENT_TYPES.personErased, orgid: ORG_A }] })).status).toBe(403);
  });
});

describe("the gateway", () => {
  it("lists tools to agents by scope and none to people", async () => {
    const h = harness();
    const all = await h.rpc(agentToken(), "tools/list");
    expect(all.json.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(["inbox", "send"]);
    expect(all.json.result.tools.find((t: { name: string }) => t.name === "send").annotations).toMatchObject({ openWorldHint: true, readOnlyHint: false });
    const readOnly = await h.rpc(agentToken({ scope: "messaging:read" }), "tools/list");
    expect(readOnly.json.result.tools.map((t: { name: string }) => t.name)).toEqual(["inbox"]);
    const person = await h.rpc(gatewayPersonToken(), "tools/list");
    expect(person.json.result.tools).toEqual([]);
    expect((await h.call("POST", "/mcp", null, {})).status).toBe(401);
    // An agent token at the service audience is refused on the REST API.
    expect((await h.call("GET", "/v1/inbox", agentToken())).status).toBe(401);
  });

  it("declares a manifest the platform accepts", () => {
    const m = AppManifest.parse(messagingManifest("https://messaging.admetos.org"));
    expect(manifestProblems(m)).toEqual([]);
  });
});

describe("upkeep", () => {
  it("drops unfinished proofs and old text", async () => {
    const h = harness();
    await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "imessage", address: ALICE_PHONE });
    await h.linked(ALICE, "+15550100103");
    await routed(h);
    await h.inbound("+15550100103", "hello");
    h.state.clock += 8 * 24 * HOUR;
    expect((await upkeep(h.core)).expired).toBe(1);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM handles").get()).toEqual({ n: 1 });
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE text IS NOT NULL").get()).toEqual({ n: 0 });
  });
});

describe("scrubbing what agents send (ADR 0075)", () => {
  // Obviously fake: the sealed credential of a line the workspace installed, and a credential-shaped value.
  const BOT_TOKEN = "fake-bot-token-0000-1111-2222";
  const SHAPED = "sk_fake_0000000000000000000000";

  async function installed() {
    const h = harness();
    const key = await importSealKey(SEAL_KEY);
    await saveInstall(h.d1, key, { provider: "slack", line: "T0FAKE01", org: ORG_A, name: "Acme", secret: BOT_TOKEN, meta: {}, by: ALICE }, h.state.clock);
    await saveInstall(h.d1, key, { provider: "slack", line: "T0FAKE02", org: ORG_B, name: "Globex", secret: "fake-other-workspace-token-9999", meta: {}, by: BOB }, h.state.clock);
    h.core.secrets = (orgId) => installSecrets(h.d1, key, orgId);
    await h.linked();
    await routed(h);
    return h;
  }

  it("opens only the asking workspace's installed credentials", async () => {
    const h = await installed();
    expect(await h.core.secrets!(ORG_A)).toEqual([BOT_TOKEN]);
  });

  it("sends an agent's message with a known secret, in any form, and a credential shape redacted, and counts it without the value", async () => {
    const h = await installed();
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      const text = `the bot token is ${BOT_TOKEN}, encoded ${btoa(BOT_TOKEN)}, and the key ${SHAPED}`;
      const r = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text, idempotencyKey: "scrub-0001" } });
      expect(r.json.result.structuredContent.message.status).toBe("sent");
    } finally {
      spy.mockRestore();
    }
    expect(h.provider.textsTo(ALICE_PHONE)).toContain("the bot token is [redacted], encoded [redacted], and the key [redacted]");
    const said = lines.find((l) => l.includes("an outbound message was scrubbed"))!;
    expect(JSON.parse(said)).toMatchObject({ count: 3, orgId: ORG_A, sender: `agent:${AGENT}` });
    expect(lines.join("\n")).not.toContain(BOT_TOKEN);
  });

  it("stores a deferred message already scrubbed", async () => {
    const h = await installed();
    expect((await h.call("PUT", "/v1/manage/quiet-hours", manageToken(), { start: "11:00", end: "13:00", timeZone: "UTC" })).status).toBe(204);
    const r = await h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: `later: ${BOT_TOKEN}`, idempotencyKey: "scrub-0002" } });
    expect(r.json.result.structuredContent.message.status).toBe("deferred");
    expect(JSON.stringify(h.raw.prepare("SELECT text FROM messages WHERE direction = 'out'").all())).not.toContain(BOT_TOKEN);
  });

  it("leaves a person's own typed message as they typed it", async () => {
    const h = await installed();
    await h.inbound(ALICE_PHONE, `my token is ${BOT_TOKEN} and ${SHAPED}`);
    const inbox = await h.rpc(agentToken(), "tools/call", { name: "inbox", arguments: {} });
    expect(inbox.json.result.structuredContent.messages[0].text).toBe(`my token is ${BOT_TOKEN} and ${SHAPED}`);
  });
});
