import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ACCOUNTS_EVENT_TYPES, MESSAGING_EVENT_TYPES } from "@admetos/contracts";
import { FACE_SIZE, ORB_PALETTE, faceSwatch, facePixels, facePng, faceUrl } from "../src/face.js";
import { mentionedAgent } from "../src/service.js";
import { AGENT, ALICE, ORG_A, ORG_B, OTHER_AGENT, agentToken, harness, lifecycleToken, manageToken } from "./harness.js";
import { SLACK_TEAM, slackSign, slackUnderTest } from "./providers.js";

const PUBLIC = "https://messaging.admetos.org";

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
}

/** Slack, installed for ORG_A, Alice linked through a direct message and routed to Scout. */
async function slack() {
  const p = slackUnderTest();
  const h = harness({ providers: (db) => [p.provider(db)] });
  h.core.publicUrl = PUBLIC;
  await p.setup!(h.d1, ORG_A);
  let n = 0;
  const post = async (event: Record<string, unknown>) => {
    const body = JSON.stringify({ type: "event_callback", team_id: SLACK_TEAM, event_id: `Ev${++n}`, event_time: Math.floor(h.state.clock / 1000), event });
    const t = String(Math.floor(h.state.clock / 1000));
    const headers = new Headers({ "content-type": "application/json", "x-slack-request-timestamp": t, "x-slack-signature": slackSign(t, body) });
    return (await h.app.request(p.path, { method: "POST", headers, body })).status;
  };
  const ts = () => `${Math.floor(h.state.clock / 1000)}.${String(++n).padStart(6, "0")}`;
  /** Alice in a direct message with the bot. */
  const dm = (text: string, thread?: string) => post({ type: "message", channel_type: "im", channel: "D0ALICE01", user: "U0ALICE01", text, ts: ts(), ...(thread ? { thread_ts: thread } : {}) });
  /** Alice in #general, without mentioning the bot. */
  const say = (text: string, thread?: string) => post({ type: "message", channel_type: "channel", channel: "C0GENERAL1", user: "U0ALICE01", text, ts: ts(), ...(thread ? { thread_ts: thread } : {}) });

  const add = await h.call("POST", "/v1/manage/handles", manageToken(), { channel: "slack" });
  await dm(add.json.handle.verify.code);
  const code2 = /code is ([A-Z0-9]{8})/.exec(p.sent.at(-1)!.text)![1]!;
  await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken(), { code: code2 });
  await h.call("PUT", "/v1/manage/route", manageToken(), { destination: { kind: "agent", id: AGENT }, approvals: false });
  // Each agent calls the service once, which is how it learns their names.
  await h.rpc(agentToken({ name: "Scout" }), "tools/list");
  await h.rpc(agentToken({ agent: OTHER_AGENT, name: "Atlas" }), "tools/list");
  const send = (agent: string, name: string, text: string, key: string, replyTo?: string) =>
    h.rpc(agentToken({ agent, name }), "tools/call", { name: "send", arguments: { person: ALICE, text, idempotencyKey: key, ...(replyTo ? { replyTo } : {}) } });
  const received = () =>
    h.raw.prepare("SELECT id, party, conversation, text FROM messages WHERE direction = 'in' ORDER BY created_at, rowid").all() as { id: string; party: string; conversation: string; text: string }[];
  return { h, p, dm, say, send, received };
}

describe("agents speak as themselves on Slack", () => {
  it("posts each agent's message under its name and face", async () => {
    const { h, p, send } = await slack();
    expect((await send(AGENT, "Scout", "Deploy is done", "idem-0001")).json.result.structuredContent.message.status).toBe("sent");
    expect(p.sent.at(-1)).toMatchObject({ text: "Deploy is done", username: "Scout", icon: `${PUBLIC}/v1/faces/${AGENT}.png`, conversation: "D0ALICE01" });

    // An owner or admin picks its colour in Accounts, which tells the service; the picture's address says which.
    const look = (id: string, color: string | null, version: number, org = ORG_A) =>
      h.call("POST", "/v1/lifecycle", lifecycleToken({ orgId: org }), { events: [{ id, type: ACCOUNTS_EVENT_TYPES.agentUpdated, orgid: org, data: { org, agentId: AGENT, color, version, by: ALICE } }] });
    expect((await look("acc_look_0002", "ember", 2)).json.applied).toBe(1);
    await send(AGENT, "Scout", "And the docs", "idem-0002");
    expect(p.sent.at(-1)!.icon).toBe(`${PUBLIC}/v1/faces/${AGENT}.png?color=ember`);
    // An older change delivered late, a repeat, another workspace's, or a name outside the palette changes nothing it should not.
    expect((await look("acc_look_0001", "moss", 1)).json.applied).toBe(1);
    expect((await look("acc_look_0002", "moss", 2)).json.applied).toBe(0);
    expect((await look("acc_look_b001", "moss", 9, ORG_B)).json.applied).toBe(1);
    await send(AGENT, "Scout", "Still ember", "idem-0004");
    expect(p.sent.at(-1)!.icon).toBe(`${PUBLIC}/v1/faces/${AGENT}.png?color=ember`);
    expect((await look("acc_look_0003", "neon", 3)).json.applied).toBe(1);
    await send(AGENT, "Scout", "Its own colour", "idem-0005");
    expect(p.sent.at(-1)!.icon).toBe(`${PUBLIC}/v1/faces/${AGENT}.png`);
    // The service no longer takes a colour of its own: Accounts holds it.
    expect((await h.call("PUT", `/v1/manage/agents/${AGENT}/color`, manageToken({ role: "admin" }), { color: "ember" })).status).toBe(404);
    // A colour never makes an agent that has not called the service reachable by name.
    await h.call("POST", "/v1/lifecycle", lifecycleToken({ orgId: ORG_A }), { events: [{ id: "acc_look_new1", type: ACCOUNTS_EVENT_TYPES.agentUpdated, orgid: ORG_A, data: { org: ORG_A, agentId: "agt_neverseen00000", color: "rose", version: 1, by: ALICE } }] });
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM agents WHERE agent_id = 'agt_neverseen00000'").get()).toEqual({ n: 0 });

    // A renamed agent is shown by its new name the next time it speaks.
    await send(AGENT, "Scout Prime", "Renamed", "idem-0003");
    expect(p.sent.at(-1)!.username).toBe("Scout Prime");

    // The service's own lines (codes, help) stay the app's.
    expect(p.sent.find((s) => /code is/.test(s.text))!.username).toBeUndefined();
  });
});

describe("threads and mentions", () => {
  it("routes a thread reply to the agent that started the thread, not to the person's chosen agent", async () => {
    const { h, p, dm, send, received } = await slack();
    await h.call("PUT", "/v1/manage/grants/agent%3A" + OTHER_AGENT, manageToken(), {});
    // Atlas writes first; Alice's chosen agent stays Scout.
    expect((await send(OTHER_AGENT, "Atlas", "The build failed twice", "idem-0010")).json.result.structuredContent.message.status).toBe("sent");
    const rootTs = p.lastId().split(":")[1]!;
    expect(await dm("what broke?", rootTs)).toBe(204);
    expect(received().at(-1)).toMatchObject({ party: `agent:${OTHER_AGENT}`, conversation: `D0ALICE01:${rootTs}`, text: "what broke?" });
    // A message outside the thread still goes to Scout.
    expect(await dm("unrelated")).toBe(204);
    expect(received().at(-1)).toMatchObject({ party: `agent:${AGENT}` });

    // Atlas answers in its thread; Scout, writing on its own, does not land there.
    const inbox = await h.rpc(agentToken({ agent: OTHER_AGENT, name: "Atlas" }), "tools/call", { name: "inbox", arguments: {} });
    const question = inbox.json.result.structuredContent.messages[0];
    await send(OTHER_AGENT, "Atlas", "A flaky test", "idem-0011", question.id);
    expect(p.sent.at(-1)).toMatchObject({ conversation: `D0ALICE01:${rootTs}`, username: "Atlas" });
    await send(AGENT, "Scout", "Lunch at noon", "idem-0012");
    expect(p.sent.at(-1)).toMatchObject({ conversation: "D0ALICE01", username: "Scout" });
  });

  it("routes @AgentName to that agent, in a channel or a direct message, and lets it answer there", async () => {
    const { h, p, dm, say, send, received } = await slack();
    expect(await say("@Atlas can you check the deploy?")).toBe(204);
    const asked = received().at(-1)!;
    expect(asked).toMatchObject({ party: `agent:${OTHER_AGENT}`, text: "@Atlas can you check the deploy?" });
    expect(asked.conversation).toMatch(/^C0GENERAL1:\d+\.\d+$/);
    expect(h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received).map((e) => JSON.parse(e.data).destination).at(-1)).toBe(`agent:${OTHER_AGENT}`);

    // Atlas was named, so it may answer, in the channel thread, under its own name; nobody granted it anything else.
    const r = await send(OTHER_AGENT, "Atlas", "On it", "idem-0020", asked.id);
    expect(r.json.result.structuredContent.message.status).toBe("sent");
    expect(p.sent.at(-1)).toMatchObject({ conversation: asked.conversation, username: "Atlas" });

    // A reply in that thread, without a name, still reaches Atlas.
    expect(await say("thanks", asked.conversation.split(":")[1])).toBe(204);
    expect(received().at(-1)).toMatchObject({ party: `agent:${OTHER_AGENT}`, text: "thanks" });

    // In a direct message too.
    expect(await dm("@atlas and the docs?")).toBe(204);
    expect(received().at(-1)).toMatchObject({ party: `agent:${OTHER_AGENT}` });
  });

  it("drops channel chatter that names no agent and answers no thread, unread and unanswered", async () => {
    const { h, p, say, received } = await slack();
    const before = { sent: p.sent.length, received: received().length, events: h.outbox().length };
    expect(await say("lunch anyone?")).toBe(204);
    expect(await say("STOP")).toBe(204);
    expect(await say("email me at ada@example.com")).toBe(204);
    expect(await say("@Nobody hello")).toBe(204);
    expect(received()).toHaveLength(before.received);
    expect(p.sent).toHaveLength(before.sent);
    expect(h.outbox()).toHaveLength(before.events);
    // STOP said in a channel is not Alice opting out.
    expect(h.raw.prepare("SELECT stopped_at FROM handles").get()).toEqual({ stopped_at: null });
  });

  it("does not let an agent write to someone who never wrote to it", async () => {
    const { send } = await slack();
    const r = await send(OTHER_AGENT, "Atlas", "hello", "idem-0030");
    expect(r.json.result.structuredContent.message).toMatchObject({ status: "refused", reason: "not_permitted" });
  });

  it("matches whole names, earliest first, longest at a tie", async () => {
    const { h } = await slack();
    await h.rpc(agentToken({ agent: "agt_aaaaaaaaaaaaaaaa", name: "Atlas Prime" }), "tools/list");
    expect(await mentionedAgent(h.core, ORG_A, "hey @Atlas Prime")).toBe("agent:agt_aaaaaaaaaaaaaaaa");
    expect(await mentionedAgent(h.core, ORG_A, "hey @Atlas, then @Scout")).toBe(`agent:${OTHER_AGENT}`);
    expect(await mentionedAgent(h.core, ORG_A, "@Scout then @Atlas")).toBe(`agent:${AGENT}`);
    expect(await mentionedAgent(h.core, ORG_A, "@Atlasian")).toBeUndefined();
    expect(await mentionedAgent(h.core, ORG_A, "mail scout@example.com")).toBeUndefined();
    expect(await mentionedAgent(h.core, "org_bbbbbbbb", "@Atlas")).toBeUndefined();
  });
});

describe("an agent's face", () => {
  it("uses the same palette and seed rule as the web orb", () => {
    const web = readFileSync(new URL("../../web/src/components/orb/palette.ts", import.meta.url), "utf8");
    const entries = [...web.matchAll(/\{ name: "(\w+)", a: "(#\w+)", b: "(#\w+)", c: "(#\w+)" \}/g)].map((m) => ({ name: m[1], a: m[2], b: m[3], c: m[4] }));
    expect(entries).toEqual([...ORB_PALETTE]);
    expect(faceSwatch(AGENT, "ember").name).toBe("ember");
    expect(faceSwatch(AGENT, "neon")).toEqual(faceSwatch(AGENT));
    expect(faceUrl(PUBLIC, AGENT, "neon")).toBe(`${PUBLIC}/v1/faces/${AGENT}.png`);
  });

  it("is a PNG, the same every time, transparent outside the body, with dark eyes", async () => {
    const a = await facePng(faceSwatch(AGENT, "ember"));
    const again = await facePng(faceSwatch(AGENT, "ember"));
    expect(same(a, again)).toBe(true);
    expect([...a.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(a.buffer, a.byteOffset);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([FACE_SIZE, FACE_SIZE]);
    // Decode and read the pixels back.
    const idatLen = view.getUint32(33);
    const raw = await inflate(a.slice(41, 41 + idatLen));
    const px = (x: number, y: number) => {
      const i = y * (FACE_SIZE * 4 + 1) + 1 + x * 4;
      return [...raw.subarray(i, i + 4)];
    };
    expect(px(0, 0)[3]).toBe(0);
    // The centre of the left eye is the face's ink; the lower body is the swatch's colour.
    expect(px(Math.round(0.34 * FACE_SIZE), Math.round(0.57 * FACE_SIZE))).toEqual([0x1c, 0x1e, 0x2d, 255]);
    expect(px(Math.round(0.9 * FACE_SIZE), Math.round(0.7 * FACE_SIZE))).toEqual([0xff, 0x6b, 0x3d, 255]);
    expect(same(facePixels(faceSwatch(AGENT, "mint")), facePixels(faceSwatch(AGENT, "ember")))).toBe(false);
  });

  it("is served publicly, cacheable, for an agent id only", async () => {
    const h = harness();
    const png = await h.app.request(`/v1/faces/${AGENT}.png?color=ember`);
    expect(png.status).toBe(200);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("cache-control")).toContain("immutable");
    expect(same(new Uint8Array(await png.arrayBuffer()), await facePng(faceSwatch(AGENT, "ember")))).toBe(true);
    const svg = await h.app.request(`/v1/faces/${AGENT}.svg`);
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(await svg.text()).toContain(faceSwatch(AGENT).a);
    expect((await h.app.request(`/v1/faces/usr_alice0001.png`)).status).toBe(404);
    expect((await h.app.request(`/v1/faces/${AGENT}.gif`)).status).toBe(404);
  });
});
