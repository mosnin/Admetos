import { describe, expect, it } from "vitest";
import { MESSAGING_EVENT_TYPES } from "@admetos/contracts";
import { COPY, mentionedAgent } from "../src/service.js";
import { hostedAgents, hostsAgent } from "../src/hosted.js";
import { AGENT, ALICE, ALICE_PHONE, BOB, BOB_PHONE, ORG_A, OTHER_AGENT, agentToken, harness, manageToken, productToken } from "./harness.js";
import { SLACK_TEAM, slackSign, slackUnderTest } from "./providers.js";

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
    const body = { agent: AGENT, name: "Triage", person: ALICE, text: "Two renewals. key sk_fake_0000000000000000000000", idempotencyKey: "home:eff_0001", replyTo: m.id, untrusted: true };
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
    const r = await h.call("POST", `/v1/agents/${AGENT}/messages`, layer(), { agent: OTHER_AGENT, name: "Triage", person: ALICE, text: "hi", idempotencyKey: "home:eff_0003", untrusted: true });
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

  it("serves only agents the agent layer hosts: any other agent in the workspace is not found, and nothing reads the registry, nothing is served", async () => {
    const h = harness();
    const STRANGER = "agt_00000000000000aa";
    await chose(h, ALICE, ALICE_PHONE, STRANGER);
    await h.inbound(ALICE_PHONE, "private to another agent");
    expect((await h.call("GET", `/v1/agents/${STRANGER}/inbox`, layer())).status).toBe(404);
    expect((await h.call("POST", `/v1/agents/${STRANGER}/inbox/ack`, layer(), { ids: ["msg_00000000000000000000000000"] })).status).toBe(404);
    expect((await h.call("PUT", `/v1/agents/${STRANGER}`, layer(), { name: "Hijack" })).status).toBe(404);
    const sent = await h.call("POST", `/v1/agents/${STRANGER}/messages`, layer(), { agent: STRANGER, name: "Hijack", person: ALICE, text: "hi", idempotencyKey: "home:eff_0009", untrusted: true });
    expect(sent.status).toBe(404);
    expect((await h.call("POST", "/v1/questions", layer(), { id: "qst_00000000000000000000000000000000", agent: STRANGER, name: "Hijack", person: ALICE, text: "?", expiresAt: h.state.clock + 60_000 })).status).toBe(404);
    expect((await h.call("GET", `/v1/questions/qst_00000000000000000000000000000000?agent=${STRANGER}`, layer())).status).toBe(404);
    // The other agent's message is untouched and its name was never set.
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE party = ? AND read_at IS NULL").get(`agent:${STRANGER}`)).toEqual({ n: 1 });
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM agents WHERE agent_id = ?").get(STRANGER)).toEqual({ n: 0 });
    // No registry to read: nothing is served.
    delete h.core.hosted;
    expect((await h.call("GET", `/v1/agents/${AGENT}/inbox`, layer())).status).toBe(503);
  });

  it("reads hosting from the graph: a live resident that says it is this agent, and Govern saying the agent is that resident", () => {
    const resident = "urn:admetos:agents:resident:res_0123456789abcdefghijklmnop";
    const other = "urn:admetos:agents:resident:res_zzzzzzzzzzzzzzzzzzzzzzzzzz";
    const card = (status: string) => ({ is: "agent", title: "Triage", status });
    const live = card("active");
    const govern = [{ rel: "same_as", urn: resident, is: "agent" }];
    expect(hostsAgent([{ rel: "same_as", urn: resident, object: card("active") }], govern, live)).toBe(true);
    expect(hostsAgent([{ rel: "same_as", urn: resident, object: card("paused") }], govern, live)).toBe(true);
    expect(hostsAgent([{ rel: "same_as", urn: resident, object: card("stopped") }], govern, live)).toBe(false);
    expect(hostsAgent([{ rel: "same_as", urn: resident }], govern, live)).toBe(false);
    expect(hostsAgent([{ rel: "mentions", urn: resident, object: card("active") }], govern, live)).toBe(false);
    expect(hostsAgent([{ rel: "same_as", urn: "urn:admetos:operate:agent:a1", object: card("active") }], [{ rel: "same_as", urn: "urn:admetos:operate:agent:a1" }], live)).toBe(false);
    expect(hostsAgent([{ rel: "same_as", urn: "urn:admetos:agents:specialist:operate", object: card("active") }], [{ rel: "same_as", urn: "urn:admetos:agents:specialist:operate" }], live)).toBe(false);
    // The agent layer's word alone is not enough: Govern must have provisioned the agent for that very resident.
    expect(hostsAgent([{ rel: "same_as", urn: resident, object: card("active") }], [], live)).toBe(false);
    expect(hostsAgent([{ rel: "same_as", urn: resident, object: card("active") }], [{ rel: "same_as", urn: other, is: "agent" }], live)).toBe(false);
    expect(hostsAgent([{ rel: "same_as", urn: resident, object: card("active") }], [{ rel: "about", urn: resident }], live)).toBe(false);
    // Nor is Govern's alone.
    expect(hostsAgent([], govern, live)).toBe(false);
  });

  it("does not count a Govern link that has gone stale: the agent stopped, suspended, gone, or moved to another resident", () => {
    const resident = "urn:admetos:agents:resident:res_0123456789abcdefghijklmnop";
    const other = "urn:admetos:agents:resident:res_zzzzzzzzzzzzzzzzzzzzzzzzzz";
    const card = (status?: string) => ({ is: "agent", title: "Triage", ...(status ? { status } : {}) });
    const says = [{ rel: "same_as", urn: resident, object: card("active") }];
    const govern = [{ rel: "same_as", urn: resident, is: "agent", time: "2026-12-01T00:00:00.000Z", eventId: "e1" }];
    // The old link stays in the graph after a suspension or a revocation; the agent's own card says it is not live.
    expect(hostsAgent(says, govern, card("paused"))).toBe(false);
    expect(hostsAgent(says, govern, card("stopped"))).toBe(false);
    expect(hostsAgent(says, govern, null)).toBe(false);
    expect(hostsAgent(says, govern, { is: "work", title: "Triage" })).toBe(false);
    expect(hostsAgent(says, govern, card())).toBe(true);
    // Moved: Govern's newest link names another resident, so the old one no longer counts, even if that resident still says so.
    const moved = [...govern, { rel: "same_as", urn: other, is: "agent", time: "2026-12-02T00:00:00.000Z", eventId: "e2" }];
    expect(hostsAgent(says, moved, card("active"))).toBe(false);
    expect(hostsAgent([{ rel: "same_as", urn: other, object: card("active") }], moved, card("active"))).toBe(true);
    // Moved back: the newest link wins again.
    const back = [...moved, { rel: "same_as", urn: resident, is: "agent", time: "2026-12-03T00:00:00.000Z", eventId: "e3" }];
    expect(hostsAgent(says, back, card("active"))).toBe(true);
  });

  it("reads the Govern agent's own card and both directions of its links", async () => {
    const resident = "urn:admetos:agents:resident:res_0123456789abcdefghijklmnop";
    const urn = `urn:admetos:govern:agent:${AGENT}`;
    const urls: string[] = [];
    let status = "active";
    let gone = false;
    const hosted = hostedAgents({
      eventsUrl: "https://events.test/",
      token: async () => "bus-token",
      fetch: (async (url: string) => {
        urls.push(url);
        if (url.includes("/v1/objects/")) return gone ? Response.json({ error: "not found" }, { status: 404 }) : Response.json({ urn, app: "govern", kind: "agent", card: { is: "agent", title: "Triage", status } });
        return Response.json({ incoming: [{ rel: "same_as", urn: resident, object: { is: "agent", title: "Triage", status: "active" } }], outgoing: [{ rel: "same_as", urn: resident, is: "agent" }] });
      }) as typeof fetch,
    });
    expect(await hosted(ORG_A, AGENT)).toBe(true);
    expect(urls.sort()).toEqual([`https://events.test/v1/links?urn=${encodeURIComponent(urn)}&direction=both&limit=200`, `https://events.test/v1/objects/${encodeURIComponent(urn)}`]);
    status = "stopped";
    expect(await hosted(ORG_A, AGENT)).toBe(false);
    gone = true;
    expect(await hosted(ORG_A, AGENT)).toBe(false);
  });

  it("keeps @Name deterministic: a resident cannot take a name another agent holds, and a shared name resolves the same way every time", async () => {
    const h = harness();
    expect((await h.call("PUT", `/v1/agents/${AGENT}`, layer(), { name: "Triage" })).status).toBe(204);
    const taken = await h.call("PUT", `/v1/agents/${OTHER_AGENT}`, layer(), { name: "triage" });
    expect(taken.status).toBe(409);
    expect(taken.json.error).toBe("name_taken");
    // Renaming itself is fine.
    expect((await h.call("PUT", `/v1/agents/${AGENT}`, layer(), { name: "Triage Prime" })).status).toBe(204);
    // Names that arrive from agents' own tokens can still collide; the smaller id wins, whatever the row order.
    h.raw.prepare("DELETE FROM agents").run();
    await h.rpc(agentToken({ agent: OTHER_AGENT, name: "Scout" }), "tools/list");
    await h.rpc(agentToken({ agent: AGENT, name: "Scout" }), "tools/list");
    expect(await mentionedAgent(h.core, ORG_A, "@Scout hello")).toBe(`agent:${AGENT}`);
    h.raw.prepare("DELETE FROM agents").run();
    await h.rpc(agentToken({ agent: AGENT, name: "Scout" }), "tools/list");
    await h.rpc(agentToken({ agent: OTHER_AGENT, name: "Scout" }), "tools/list");
    expect(await mentionedAgent(h.core, ORG_A, "@Scout hello")).toBe(`agent:${AGENT}`);
  });
});

describe("a home reply never lands in a shared conversation", () => {
  async function slackHome() {
    const p = slackUnderTest();
    const h = harness({ providers: (db) => [p.provider(db)] });
    await p.setup!(h.d1, ORG_A);
    let n = 0;
    const post = async (event: Record<string, unknown>) => {
      const body = JSON.stringify({ type: "event_callback", team_id: SLACK_TEAM, event_id: `Ev${++n}`, event_time: Math.floor(h.state.clock / 1000), event });
      const t = String(Math.floor(h.state.clock / 1000));
      return (await h.app.request(p.path, { method: "POST", headers: new Headers({ "content-type": "application/json", "x-slack-request-timestamp": t, "x-slack-signature": slackSign(t, body) }), body })).status;
    };
    const ts = () => `${Math.floor(h.state.clock / 1000)}.${String(++n).padStart(6, "0")}`;
    const dm = (text: string) => post({ type: "message", channel_type: "im", channel: "D0ALICE01", user: "U0ALICE01", text, ts: ts() });
    const say = (text: string) => post({ type: "message", channel_type: "channel", channel: "C0GENERAL1", user: "U0ALICE01", text, ts: ts() });
    const add = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "slack" });
    await dm(add.json.handle.verify.code);
    const code2 = /code is ([A-Z0-9]{8})/.exec(p.sent.at(-1)!.text)![1]!;
    await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: code2 });
    await h.call("PUT", "/v1/manage/route", manageToken(), { destination: { kind: "agent", id: OTHER_AGENT }, approvals: false });
    expect((await h.call("PUT", `/v1/agents/${AGENT}`, layer(), { name: "Triage" })).status).toBe(204);
    const asked = async (text: string) => {
      expect(await say(text)).toBe(204);
      const [m] = (await h.call("GET", `/v1/agents/${AGENT}/inbox`, layer())).json.messages;
      return m as { id: string };
    };
    const reply = (m: { id: string }, text: string, key: string, untrusted: boolean) =>
      h.call("POST", `/v1/agents/${AGENT}/messages`, layer(), { agent: AGENT, name: "Triage", person: ALICE, text, idempotencyKey: key, replyTo: m.id, untrusted });
    return { h, p, asked, reply };
  }

  it("answers a channel mention in a direct message, and leaves nothing of an untrusted turn in the channel", async () => {
    const { h, p, asked, reply } = await slackHome();
    const before = p.sent.length;
    const m = await asked("@Triage what is the customer's phone number?");
    const r = await reply(m, "It is in the CRM record.", "home:eff_0101", true);
    expect(r.json.message.status).toBe("sent");
    const out = p.sent.slice(before);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ conversation: "D0ALICE01", text: "It is in the CRM record." });
    expect(out.some((s) => s.conversation?.startsWith("C0GENERAL1"))).toBe(false);
    // Still a direct message after the handle's last conversation became the channel thread.
    expect(h.raw.prepare("SELECT conversation FROM messages WHERE party = ? AND direction = 'out'").get(`agent:${AGENT}`)).toEqual({ conversation: "D0ALICE01" });
  });

  it("points to the direct message from the channel only for a clean turn, and the pointer carries none of the answer", async () => {
    const { p, asked, reply } = await slackHome();
    const before = p.sent.length;
    const m = await asked("@Triage is the deploy done?");
    expect((await reply(m, "Yes, at 11:02.", "home:eff_0102", false)).json.message.status).toBe("sent");
    const out = p.sent.slice(before);
    expect(out.map((s) => [s.conversation?.split(":")[0], s.text])).toEqual([
      ["D0ALICE01", "Yes, at 11:02."],
      ["C0GENERAL1", COPY.homeMoved],
    ]);
  });
});
