import { describe, expect, it } from "vitest";
import { CALL_APPROVAL_EVENT_TYPES, MESSAGING_EVENT_TYPES, callApprovalUrn, type ObjectCard } from "@admetos/contracts";
import { importSealKey } from "../src/seal.js";
import { noteAgent, onGovernEvent } from "../src/service.js";
import { readSlackInteraction, slackTokens } from "../src/slack.js";
import { parseAdmetosCommand, slackSurfaces, type GraphReader, type GraphNodeView } from "../src/slack-surfaces.js";
import { AGENT, ALICE, ORG_A, ORG_B, agentToken, harness, manageToken } from "./harness.js";
import { SEAL_KEY, SLACK_SECRET, SLACK_TEAM, slackSign, slackUnderTest } from "./providers.js";

const APR = "apr_01jx0000000000000000000001";
const HOUR = 3_600_000;
const TASK = "urn:admetos:operate:task:k57a";
const SECRET_TASK = "urn:admetos:operate:task:hidden1";
const HOOK = "https://hooks.slack.com/commands/T0ACME001/1/abc";

const taskCard: ObjectCard = { is: "work", title: "Ship the invoice fix", state: "active", due: "2026-12-20T00:00:00Z" };

/** The Graph of two workspaces: ORG_A holds the task and two agents; the hidden task is ORG_B's. */
function fakeGraph() {
  const calls: { org: string; urn?: string }[] = [];
  const nodes: Record<string, Record<string, GraphNodeView>> = {
    [ORG_A]: { [TASK]: { urn: TASK, card: taskCard, claims: ["Refunds drop by half"], lastActivity: "2026-12-07T10:00:00Z" } },
    [ORG_B]: { [SECRET_TASK]: { urn: SECRET_TASK, card: { is: "work", title: "Secret merger", state: "open" }, claims: [] } },
  };
  const graph: GraphReader = {
    async node(org, urn) {
      calls.push({ org, urn });
      return nodes[org]?.[urn] ?? null;
    },
    async agents(org) {
      calls.push({ org });
      return org === ORG_A
        ? [
            { urns: [`urn:admetos:govern:agent:${AGENT}`], card: { is: "agent", title: "Scout", status: "active" } },
            { urns: ["urn:admetos:govern:agent:agt_fedcba9876543210"], card: { is: "agent", title: "Atlas", status: "paused" } },
          ]
        : [];
    },
  };
  return { graph, calls };
}

function setup(o: { graph?: boolean } = {}) {
  const p = slackUnderTest();
  const api: { method: string; body: any }[] = [];
  const hooks: { url: string; body: any }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (url.startsWith("https://hooks.slack.com/")) {
      hooks.push({ url, body });
      return Response.json({ ok: true });
    }
    if ((init.headers as Record<string, string>).authorization !== "Bearer xoxb-test-bot-token") return Response.json({ ok: false, error: "invalid_auth" });
    api.push({ method: url.split("/").pop()!, body });
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  const { graph, calls } = fakeGraph();
  let key: CryptoKey | undefined;
  const h = harness({
    providers: (db) => [p.provider(db)],
    slack: (core) =>
      slackSurfaces({ core, signingSecret: SLACK_SECRET, token: async (team) => (key ? slackTokens(core.db, key)(team) : undefined), ...(o.graph === false ? {} : { graph }), fetch: f }),
  });

  const sign = (body: string, contentType: string, extra: Record<string, string> = {}, at = h.state.clock) => {
    const t = String(Math.floor(at / 1000));
    return new Headers({ "content-type": contentType, "x-slack-request-timestamp": t, "x-slack-signature": slackSign(t, body), ...extra });
  };
  const post = async (body: string, headers: Headers) => {
    const res = await h.app.request("/v1/inbound/slack", { method: "POST", headers, body });
    const text = await res.text();
    return { status: res.status, text, json: text.startsWith("{") ? JSON.parse(text) : null };
  };
  let n = 0;
  const command = (text: string, o: { user?: string; team?: string; headers?: (body: string) => Headers } = {}) => {
    const body = new URLSearchParams({ team_id: o.team ?? SLACK_TEAM, user_id: o.user ?? "U0ALICE01", command: "/admetos", text, response_url: HOOK, trigger_id: `trig.${++n}`, channel_id: "C0GENERAL1" }).toString();
    return post(body, o.headers ? o.headers(body) : sign(body, "application/x-www-form-urlencoded"));
  };
  const event = (ev: Record<string, unknown>, id: string, extra: Record<string, string> = {}) => {
    const body = JSON.stringify({ type: "event_callback", team_id: SLACK_TEAM, event_id: id, event_time: Math.floor(h.state.clock / 1000), event: ev });
    return post(body, sign(body, "application/json", extra));
  };
  /** A direct message from a member to the bot. */
  const dm = (user: string, text: string, id: string) =>
    event({ type: "message", channel_type: "im", channel: `D${user.slice(1)}`, user, text, ts: `${Math.floor(h.state.clock / 1000)}.${id.length}` }, `Ev${id}`);
  const press = (user: string, reply: string, id: string, container: Record<string, unknown> = { type: "message", is_ephemeral: true }) => {
    const payload = JSON.stringify({ type: "block_actions", user: { id: user, team_id: SLACK_TEAM }, team: { id: SLACK_TEAM }, channel: { id: "C0GENERAL1" }, container, actions: [{ action_id: "admetos_reply_0", value: reply, action_ts: `${id}.1` }] });
    const body = new URLSearchParams({ payload }).toString();
    return post(body, sign(body, "application/x-www-form-urlencoded"));
  };

  /** Link a Slack member's account for a person, both legs, through the bot's direct messages. */
  async function link(user = "U0ALICE01", person = ALICE) {
    const add = await h.call("POST", "/v1/manage/handles", manageToken({ user: person }), { channel: "slack" });
    await dm(user, add.json.handle.verify.code, `link-${user}`);
    const code2 = /code is ([A-Z0-9]{8})/.exec(p.sent.at(-1)!.text)![1]!;
    const done = await h.call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken({ user: person }), { code: code2 });
    expect(done.status).toBe(200);
  }
  const route = (person = ALICE, approvals = true, orgId = ORG_A) => h.call("PUT", "/v1/manage/route", manageToken({ user: person, orgId }), { destination: { kind: "agent", id: AGENT }, approvals });

  async function install(org = ORG_A) {
    await p.setup!(h.d1, org);
    key = await importSealKey(SEAL_KEY);
  }
  return { h, p, api, hooks, calls, command, event, press, link, route, install, sign, post, dm };
}

const requested = (h: ReturnType<typeof harness>, data: Record<string, unknown> = {}) =>
  onGovernEvent(h.core, ORG_A, {
    type: CALL_APPROVAL_EVENT_TYPES.requested,
    subject: callApprovalUrn(APR),
    data: { object: { title: "Approve refund in Stripe", due: new Date(h.state.clock + 2 * HOUR).toISOString() }, requester: { kind: "agent", id: AGENT }, ...data },
  });

const texts = (blocks: any[]): string => JSON.stringify(blocks);

describe("the /admetos command", () => {
  it("reads its subcommands", () => {
    expect(parseAdmetosCommand("")).toEqual({ kind: "help" });
    expect(parseAdmetosCommand("help")).toEqual({ kind: "help" });
    expect(parseAdmetosCommand("dance")).toEqual({ kind: "help" });
    expect(parseAdmetosCommand("APPROVALS")).toEqual({ kind: "approvals" });
    expect(parseAdmetosCommand("brief")).toEqual({ kind: "help" });
    expect(parseAdmetosCommand(`brief  ${TASK}`)).toEqual({ kind: "brief", ref: TASK });
    expect(parseAdmetosCommand("ask Deploy Bot is it out?")).toEqual({ kind: "ask", text: "@Deploy Bot is it out?" });
    expect(parseAdmetosCommand("ask @Scout hi")).toEqual({ kind: "ask", text: "@Scout hi" });
    expect(parseAdmetosCommand("@Scout hi")).toEqual({ kind: "ask", text: "@Scout hi" });
    expect(parseAdmetosCommand("@")).toEqual({ kind: "help" });
  });

  it("refuses anything Slack did not sign, the way the other Slack routes do", async () => {
    const s = setup();
    await s.install();
    const bad = (mutate: (h: Headers) => void) => (body: string) => {
      const h = s.sign(body, "application/x-www-form-urlencoded");
      mutate(h);
      return h;
    };
    expect((await s.command("help", { headers: bad((h) => h.delete("x-slack-signature")) })).status).toBe(401);
    expect((await s.command("help", { headers: bad((h) => h.set("x-slack-signature", "v0=" + "0".repeat(64))) })).status).toBe(401);
    expect((await s.command("help", { headers: (body) => s.sign(body, "application/x-www-form-urlencoded", {}, s.h.state.clock - 6 * 60_000) })).status).toBe(401);
    expect((await s.command("help")).status).toBe(200);
  });

  it("answers help to anyone, and asks an unlinked member to link first", async () => {
    const s = setup();
    await s.install();
    const help = await s.command("");
    expect(help.json).toMatchObject({ response_type: "ephemeral" });
    expect(help.json.text).toContain("/admetos ask");
    for (const sub of ["approvals", `brief ${TASK}`, "ask Scout hi"]) {
      const r = await s.command(sub, { user: "U0STRANGER" });
      expect(r.json.text).toBe(`Link your Slack account to Admetos first: ${s.h.core.accountsUrl}/messaging`);
    }
    // Nothing was read for a stranger, and nothing kept.
    expect(s.calls).toEqual([]);
    expect(s.h.raw.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
  });

  it("speaks only for the workspace the Slack workspace is installed for", async () => {
    const s = setup();
    await s.install(ORG_B);
    await s.link();
    await s.route(ALICE, true, ORG_A);
    // Alice is routed in ORG_A, but this Slack workspace belongs to ORG_B.
    const r = await s.command("approvals");
    expect(r.json.text).toContain("/messaging");
    expect(r.json.text).toMatch(/^Choose where your messages go/);
  });

  it("asks an agent the way a mention does, and the answer comes in the direct message", async () => {
    const s = setup();
    await s.install();
    await s.link();
    await s.route();
    await noteAgent(s.h.core, ORG_A, { id: AGENT, name: "Scout" });
    expect((await s.command("ask Nobody where is it")).json.text).toBe("No agent here goes by that name.");
    const r = await s.command("ask Scout is the deploy done?");
    expect(r.json.text).toBe("Sent to Scout. The answer comes in your direct messages with Admetos.");
    expect(s.h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received)).toHaveLength(1);
    const inbox = await s.h.rpc(agentToken(), "tools/call", { name: "inbox", arguments: {} });
    const msg = inbox.json.result.structuredContent.messages[0];
    expect(msg.text).toBe("@Scout is the deploy done?");
    const sent = await s.h.rpc(agentToken(), "tools/call", { name: "send", arguments: { person: ALICE, text: "Yes, at noon.", idempotencyKey: "ask-0001", replyTo: msg.id } });
    expect(sent.json.result.structuredContent.message.status).toBe("sent");
    // Never into the channel the command was typed in: the bot opens the member's direct message.
    expect(s.p.sent.at(-1)).toMatchObject({ text: "Yes, at noon.", conversation: "D0ALICE01", username: "Scout" });
  });

  it("briefs a record the member's workspace can read, and says nothing about one it cannot", async () => {
    const s = setup();
    await s.install();
    await s.link();
    await s.route();
    const ok = await s.command(`brief https://accounts.admetos.org/l/${encodeURIComponent(TASK)}`);
    expect(ok.status).toBe(200);
    expect(ok.text).toBe("");
    const follow = s.hooks.at(-1)!;
    expect(follow.url).toBe(HOOK);
    expect(follow.body).toMatchObject({ response_type: "ephemeral", text: "Ship the invoice fix" });
    const drawn = texts(follow.body.blocks);
    expect(drawn).toContain("Work, Active, Due 2026-12-20");
    expect(drawn).toContain("Open claim: Refunds drop by half");
    expect(drawn).toContain(`/l/${encodeURIComponent(TASK)}`);
    expect(drawn).not.toContain("mrkdwn");

    // Another workspace's record and a record nobody has read the same: no leak of existence.
    await s.command(`brief ${SECRET_TASK}`);
    const other = s.hooks.at(-1)!.body;
    await s.command("brief urn:admetos:operate:task:nothere");
    const missing = s.hooks.at(-1)!.body;
    expect(other).toEqual(missing);
    expect(other.text).toBe("Nothing to show for that.");
    expect(JSON.stringify(other)).not.toContain("merger");
    // Reads are bound to the install's workspace only.
    expect(new Set(s.calls.map((c) => c.org))).toEqual(new Set([ORG_A]));
    expect((await s.command("brief https://evil.example/l/x")).json.text).toBe("Nothing to show for that.");
  });

  it("says briefs are off when the Graph is not configured", async () => {
    const s = setup({ graph: false });
    await s.install();
    await s.link();
    await s.route();
    expect((await s.command(`brief ${TASK}`)).json.text).toBe("Briefs are not set up here yet.");
  });

  it("lists what waits on the member with buttons that answer it once, and only for them", async () => {
    const s = setup();
    await s.install();
    await s.link();
    await s.route();
    expect((await s.command("approvals")).json.text).toBe("Nothing waits on you.");
    await requested(s.h, { sensitive: false });
    const list = await s.command("approvals");
    expect(list.json.text).toBe("Approve refund in Stripe");
    const actions = list.json.blocks[1].elements;
    expect(actions.map((a: { text: { text: string } }) => a.text.text)).toEqual(["Approve", "Refuse"]);
    const yes = actions[0].value as string;
    expect(yes).toMatch(/^YES [A-Z0-9]{6}$/);

    // Bob, another linked member, pressing Alice's button gets nothing out of it.
    await s.link("U0BOB0001", "usr_bob00001");
    await s.press("U0BOB0001", yes, "p1");
    expect(s.h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered)).toHaveLength(0);

    // Alice's press counts once; the answer goes to her direct message, never the channel.
    await s.press("U0ALICE01", yes, "p2");
    const answered = s.h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered);
    expect(answered).toHaveLength(1);
    expect(JSON.parse(answered[0]!.data)).toMatchObject({ person: ALICE, decision: "approve", channel: "slack" });
    expect(s.p.sent.at(-1)).toMatchObject({ text: "Approved.", conversation: "D0ALICE01" });
    // Slack retrying the same press changes nothing; a second press is already decided.
    await s.press("U0ALICE01", yes, "p2");
    await s.press("U0ALICE01", yes, "p3");
    expect(s.p.sent.at(-1)!.text).toBe("That request is already decided.");
    expect(s.h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.approvalAnswered)).toHaveLength(1);
    expect((await s.command("approvals")).json.text).toBe("Nothing waits on you.");
  });

  it("never offers approve by button for a sensitive request", async () => {
    const s = setup();
    await s.install();
    await s.link();
    await s.route();
    await requested(s.h);
    const list = await s.command("approvals");
    const actions = list.json.blocks[1].elements;
    expect(actions.map((a: { text: { text: string } }) => a.text.text)).toEqual(["Refuse"]);
    // A typed YES with that list's nonce is sent to the browser instead.
    const nonce = (actions[0].value as string).split(" ")[1];
    await s.press("U0ALICE01", `YES ${nonce}`, "p4");
    expect(s.p.sent.at(-1)!.text).toContain("Approve this one in your browser");
    await s.press("U0ALICE01", `NO ${nonce}`, "p5");
    expect(s.p.sent.at(-1)!.text).toBe("Refused.");
  });
});

describe("the App Home tab", () => {
  const opened = (user: string) => ({ type: "app_home_opened", user, channel: "D0ALICE01", tab: "home" });

  it("shows a linked member what waits on them and the workspace's agents, once per delivery", async () => {
    const s = setup();
    await s.install();
    await s.link();
    await s.route();
    await requested(s.h, { sensitive: false });
    expect((await s.event(opened("U0ALICE01"), "EvH1")).status).toBe(200);
    expect((await s.event(opened("U0ALICE01"), "EvH1", { "x-slack-retry-num": "1", "x-slack-retry-reason": "http_timeout" })).status).toBe(200);
    const published = s.api.filter((a) => a.method === "views.publish");
    expect(published).toHaveLength(1);
    expect(published[0]!.body.user_id).toBe("U0ALICE01");
    const drawn = texts(published[0]!.body.view.blocks);
    expect(published[0]!.body.view.type).toBe("home");
    for (const t of ["Waiting on you", "Approve refund in Stripe", "Agents", "Scout (your agent)", "Active", "Atlas", "Paused"]) expect(drawn).toContain(t);

    // A press in the Home tab answers through the same nonce flow, in the direct message.
    const home = published[0]!.body.view.blocks.find((b: { type: string }) => b.type === "actions");
    await s.press("U0ALICE01", home.elements[1].value, "h1", { type: "view", view_id: "V1" });
    expect(s.p.sent.at(-1)).toMatchObject({ text: "Refused.", conversation: "D0ALICE01" });
  });

  it("asks an unlinked member to link, and ignores the messages tab", async () => {
    const s = setup();
    await s.install();
    await s.event({ ...opened("U0STRANGER"), tab: "messages" }, "EvH2");
    expect(s.api).toEqual([]);
    await s.event(opened("U0STRANGER"), "EvH3");
    const view = s.api.find((a) => a.method === "views.publish")!.body.view;
    expect(texts(view.blocks)).toContain("Link your Slack account to Admetos first");
    expect(texts(view.blocks)).not.toContain("Scout");
    expect(s.calls).toEqual([]);
  });
});

describe("link unfurls", () => {
  const shared = (user: string, urls: string[]) => ({ type: "link_shared", channel: "C0GENERAL1", user, message_ts: "1796817600.000500", links: urls.map((url) => ({ url, domain: new URL(url).hostname })) });
  const link = (urn: string) => `https://accounts.admetos.org/l/${encodeURIComponent(urn)}`;

  it("unfurls a record the pasting member can read, once, and keeps nothing of the message", async () => {
    const s = setup();
    await s.install();
    await s.link();
    await s.route();
    const before = s.h.raw.prepare("SELECT COUNT(*) AS n FROM messages").get();
    await s.event(shared("U0ALICE01", [link(TASK), link(SECRET_TASK), "https://accounts.admetos.org/messaging"]), "EvL1");
    await s.event(shared("U0ALICE01", [link(TASK)]), "EvL1", { "x-slack-retry-num": "1" });
    const calls = s.api.filter((a) => a.method === "chat.unfurl");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toMatchObject({ channel: "C0GENERAL1", ts: "1796817600.000500" });
    expect(Object.keys(calls[0]!.body.unfurls)).toEqual([link(TASK)]);
    expect(texts(calls[0]!.body.unfurls[link(TASK)].blocks)).toContain("Ship the invoice fix");
    // ADR 0069: what was said in Slack is not kept.
    expect(s.h.raw.prepare("SELECT COUNT(*) AS n FROM messages").get()).toEqual(before);
    expect(s.h.outbox().filter((e) => e.type === MESSAGING_EVENT_TYPES.received)).toHaveLength(0);
  });

  it("never unfurls for an unlinked or unrouted member, or a record their workspace cannot read", async () => {
    const s = setup();
    await s.install();
    await s.event(shared("U0STRANGER", [link(TASK)]), "EvL2");
    await s.link();
    await s.event(shared("U0ALICE01", [link(TASK)]), "EvL3");
    await s.route();
    await s.event(shared("U0ALICE01", [link(SECRET_TASK), link("urn:admetos:operate:task:nothere")]), "EvL4");
    expect(s.api.filter((a) => a.method === "chat.unfurl")).toEqual([]);
    // The stranger's and the unrouted member's links were never even looked up.
    expect(s.calls.map((c) => c.urn)).toEqual([SECRET_TASK, "urn:admetos:operate:task:nothere"]);
  });
});

describe("button presses outside a conversation", () => {
  it("answer in the member's direct message", () => {
    const base = { type: "block_actions", user: { id: "U0ALICE01", team_id: SLACK_TEAM }, team: { id: SLACK_TEAM }, actions: [{ action_id: "admetos_reply_0", value: "NO K7Q2XM", action_ts: "1.1" }] };
    expect(readSlackInteraction({ ...base, container: { type: "view" }, view: { type: "home" } }, 0)[0]!.conversation).toBe("");
    expect(readSlackInteraction({ ...base, channel: { id: "C0GENERAL1" }, container: { type: "message", is_ephemeral: true } }, 0)[0]!.conversation).toBe("");
    expect(readSlackInteraction(base, 0)).toEqual([]);
  });
});
