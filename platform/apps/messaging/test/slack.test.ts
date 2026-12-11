import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { checkMessagingProvider } from "@admetos/conformance";
import { installOf } from "../src/installs.js";
import { importSealKey } from "../src/seal.js";
import { SLACK_BOT_SCOPES, isSlackThread, readSlackEvent, readSlackInteraction, slackBlocks, slackInstallFlow, slackProvider, slackSpeaker } from "../src/slack.js";
import { ALICE, ISS, ORG_A, ORG_B, harness, manageToken } from "./harness.js";
import { SEAL_KEY, SLACK_SECRET, fixture, slackSign } from "./providers.js";

const NOW = 1796817600 * 1000;

function signed(body: string, o: { now?: number; secret?: string; contentType?: string } = {}) {
  const ts = String(Math.floor((o.now ?? NOW) / 1000));
  return new Headers({ "content-type": o.contentType ?? "application/json", "x-slack-request-timestamp": ts, "x-slack-signature": slackSign(ts, body, o.secret) });
}

const noToken = async () => undefined;

describe("the Slack adapter", () => {
  it("passes the provider checks", async () => {
    const provider = slackProvider({ signingSecret: SLACK_SECRET, token: noToken });
    const results = await checkMessagingProvider(
      {
        provider,
        sample: { channel: "slack", from: "t0acme001:u0alice01", normalized: "T0ACME001:U0ALICE01" },
        async delivery(m) {
          const [team, user] = m.from.toUpperCase().split(":");
          const body = JSON.stringify({ type: "event_callback", team_id: team, event_id: m.id, event_time: Math.floor(m.at / 1000), event: { type: "message", channel_type: "im", channel: "D0ALICE01", user, text: m.text, ts: "1.1" } });
          const ts = String(m.timestamp ?? Math.floor(m.at / 1000));
          return { headers: new Headers({ "content-type": "application/json", "x-slack-request-timestamp": ts, "x-slack-signature": slackSign(ts, body, m.secret ?? SLACK_SECRET) }), body };
        },
      },
      NOW,
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it("verifies the signature over the exact bytes, within five minutes", async () => {
    const provider = slackProvider({ signingSecret: SLACK_SECRET, token: noToken });
    const body = JSON.stringify(fixture("slack-message-im.json"));
    expect(await provider.accept!({ headers: signed(body), body, now: NOW })).not.toBeNull();
    expect(await provider.accept!({ headers: signed(body), body: body + " ", now: NOW })).toBeNull();
    expect(await provider.accept!({ headers: signed(body, { now: NOW - 6 * 60_000 }), body, now: NOW })).toBeNull();
    expect(await provider.accept!({ headers: signed(body, { secret: "another-secret" }), body, now: NOW })).toBeNull();
    const h = signed(body);
    h.set("x-slack-signature", h.get("x-slack-signature")!.toUpperCase());
    expect(await provider.accept!({ headers: h, body, now: NOW })).toBeNull();
  });

  it("answers Slack's URL check with its challenge", async () => {
    const provider = slackProvider({ signingSecret: SLACK_SECRET, token: noToken });
    const body = readFileSync(new URL("./fixtures/slack-url-verification.json", import.meta.url), "utf8");
    const d = await provider.accept!({ headers: signed(body), body, now: NOW });
    expect(d?.answer).toEqual({ status: 200, contentType: "text/plain", body: (fixture("slack-url-verification.json") as { challenge: string }).challenge });
  });

  it("maps direct messages and mentions to conversations, and threads mentions", () => {
    const im = readSlackEvent(fixture("slack-message-im.json"), NOW).messages[0]!;
    expect(im).toMatchObject({ deliveryId: "Ev0EXAMPLE001", channel: "slack", from: "T0ACME001:U0ALICE01", conversation: "D0ALICE01", line: "T0ACME001", text: "Is the deploy done?", senderKind: "human" });
    const mention = readSlackEvent(fixture("slack-app-mention.json"), NOW).messages[0]!;
    expect(mention).toMatchObject({ conversation: "C0GENERAL1:1796817600.000200", text: "is the deploy done?" });
    // A reply in a direct-message thread stays in that thread.
    const threaded = structuredClone(fixture("slack-message-im.json")) as { event: Record<string, unknown> };
    threaded.event.thread_ts = "1796817000.000001";
    expect(readSlackEvent(threaded, NOW).messages[0]!.conversation).toBe("D0ALICE01:1796817000.000001");
    // The bot's own messages and edits are not a person speaking.
    const bot = structuredClone(fixture("slack-message-im.json")) as { event: Record<string, unknown> };
    bot.event.bot_id = "B0BOT";
    expect(readSlackEvent(bot, NOW).messages[0]!.senderKind).toBe("agent");
    const edit = structuredClone(fixture("slack-message-im.json")) as { event: Record<string, unknown> };
    edit.event.subtype = "message_changed";
    expect(readSlackEvent(edit, NOW).messages).toEqual([]);
    // A message in a channel without a mention of the bot is passed on as ambient, threaded under itself.
    const chatter = structuredClone(fixture("slack-message-im.json")) as { event: Record<string, unknown> };
    chatter.event.channel_type = "channel";
    chatter.event.channel = "C0GENERAL1";
    expect(readSlackEvent(chatter, NOW).messages[0]).toMatchObject({ ambient: true, conversation: "C0GENERAL1:1796817600.000100" });
    // One that mentions the bot is read once, as the app_mention Slack also sends.
    chatter.event.text = "<@U0BOT0001> @Atlas check this";
    expect(readSlackEvent(chatter, NOW, "U0BOT0001").messages).toEqual([]);
    expect(readSlackEvent(chatter, NOW).messages).toEqual([]);
    chatter.event.text = "<@U0BOB0001> @Atlas check this";
    expect(readSlackEvent(chatter, NOW, "U0BOT0001").messages[0]!.text).toBe("@Atlas check this");
    // Direct messages are never ambient.
    expect(readSlackEvent(fixture("slack-message-im.json"), NOW).messages[0]!.ambient).toBeUndefined();
    expect(isSlackThread("C0GENERAL1:1796817600.000100")).toBe(true);
    expect(isSlackThread("D0ALICE01")).toBe(false);
  });

  it("posts as the agent that speaks, and as the app where the install cannot", async () => {
    const bodies: any[] = [];
    let customize = true;
    const f = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      if (!customize && body.username) return Response.json({ ok: false, error: "missing_scope" });
      return Response.json({ ok: true, ts: "1796817700.000100" });
    }) as unknown as typeof fetch;
    const provider = slackProvider({ signingSecret: SLACK_SECRET, token: async () => "xoxb-test", fetch: f });
    const speaker = { name: "Scout <!channel>", iconUrl: "https://messaging.admetos.org/v1/faces/agt_0123456789abcdef.png?color=ember" };
    await provider.send({ channel: "slack", to: "T0ACME001:U0ALICE01", text: "hi", key: "m1", conversation: "D0ALICE01", speaker });
    expect(bodies[0]).toMatchObject({ username: "Scout !channel", icon_url: speaker.iconUrl });
    expect(slackSpeaker({ name: "Scout", iconUrl: "http://example.com/x.png" })).toEqual({ username: "Scout" });
    expect(slackSpeaker({ name: "  " })).toBeUndefined();
    customize = false;
    const r = await provider.send({ channel: "slack", to: "T0ACME001:U0ALICE01", text: "hi", key: "m2", conversation: "D0ALICE01", speaker });
    expect(r.providerMessageId).toBe("D0ALICE01:1796817700.000100");
    expect(bodies.at(-1)!.username).toBeUndefined();
    expect(bodies).toHaveLength(3);
  });

  it("reads a pressed button as the reply it shows, and nothing else", () => {
    expect(readSlackInteraction(fixture("slack-block-actions.json"), NOW)).toEqual([
      { deliveryId: "action:T0ACME001:1796817601.000001", providerMessageId: "1796817600.000300", channel: "slack", from: "T0ACME001:U0ALICE01", conversation: "D0ALICE01", line: "T0ACME001", text: "YES K7Q2XM", senderKind: "human", at: NOW },
    ]);
    const other = structuredClone(fixture("slack-block-actions.json")) as { actions: { action_id: string }[] };
    other.actions[0]!.action_id = "someone_elses_button";
    expect(readSlackInteraction(other, NOW)).toEqual([]);
  });

  it("reads form-encoded interactions through the same signature", async () => {
    const provider = slackProvider({ signingSecret: SLACK_SECRET, token: noToken });
    const body = new URLSearchParams({ payload: JSON.stringify(fixture("slack-block-actions.json")) }).toString();
    const d = await provider.accept!({ headers: signed(body, { contentType: "application/x-www-form-urlencoded" }), body, now: NOW });
    expect(d?.messages.map((m) => m.text)).toEqual(["YES K7Q2XM"]);
  });

  it("forgets a workspace that removed the app", async () => {
    const gone: string[] = [];
    const provider = slackProvider({ signingSecret: SLACK_SECRET, token: noToken, uninstalled: async (t) => void gone.push(t) });
    const body = JSON.stringify({ type: "event_callback", team_id: "T0ACME001", event_id: "Ev9", event: { type: "app_uninstalled" } });
    expect(await provider.accept!({ headers: signed(body), body, now: NOW })).toEqual({ messages: [], receipts: [] });
    expect(gone).toEqual(["T0ACME001"]);
  });

  it("opens a direct message when there is no conversation, posts in threads, and draws buttons as plain text", async () => {
    const calls: { url: string; body: any; auth: string }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, body, auth: (init.headers as Record<string, string>).authorization! });
      if (url.endsWith("conversations.open")) return Response.json({ ok: true, channel: { id: "D0ALICE01" } });
      if (body.channel === "C0LOCKED") return Response.json({ ok: false, error: "not_in_channel" });
      return Response.json({ ok: true, ts: "1796817700.000100" });
    }) as unknown as typeof fetch;
    const provider = slackProvider({ signingSecret: SLACK_SECRET, token: async (t) => (t === "T0ACME001" ? "xoxb-test" : undefined), fetch: f });
    const r = await provider.send({ channel: "slack", to: "T0ACME001:U0ALICE01", text: "<!channel> hi", key: "msg_1" });
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["conversations.open", "chat.postMessage"]);
    expect(calls[0]!.auth).toBe("Bearer xoxb-test");
    expect(r).toEqual({ providerMessageId: "D0ALICE01:1796817700.000100", conversation: "D0ALICE01" });
    // What an agent writes is shown, never read as a mention of everyone.
    expect(calls[1]!.body).toMatchObject({ channel: "D0ALICE01", text: "&lt;!channel&gt; hi", mrkdwn: false });

    await provider.send({ channel: "slack", to: "T0ACME001:U0ALICE01", text: "Approve?", key: "msg_2", conversation: "C0GENERAL1:1796817600.000200", line: "T0ACME001", actions: [{ label: "Approve", reply: "YES K7Q2XM", style: "primary" }] });
    expect(calls.at(-1)!.body).toMatchObject({ channel: "C0GENERAL1", thread_ts: "1796817600.000200", blocks: slackBlocks("Approve?", [{ label: "Approve", reply: "YES K7Q2XM", style: "primary" }]) });
    expect(calls.at(-1)!.body.blocks[0].text.type).toBe("plain_text");

    await expect(provider.send({ channel: "slack", to: "T0OTHER01:U0ALICE01", text: "x", key: "msg_3" })).rejects.toThrow(/not_installed/);
    await expect(provider.send({ channel: "slack", to: "T0ACME001:U0ALICE01", text: "x", key: "msg_4", conversation: "C0LOCKED" })).rejects.toThrow(/not_in_channel/);
  });

  it("asks for the scopes the app manifest declares, and points Slack at the service", () => {
    const yaml = readFileSync(new URL("../slack-app-manifest.yaml", import.meta.url), "utf8");
    const bot = /bot:\n((?:\s+- .+\n)+)/.exec(yaml)![1]!.match(/- (\S+)/g)!.map((s) => s.slice(2));
    expect(bot).toEqual([...SLACK_BOT_SCOPES]);
    expect(yaml).toContain("request_url: https://messaging.admetos.org/v1/inbound/slack");
    expect(yaml).toContain("https://messaging.admetos.org/v1/installs/slack/callback");
    expect(yaml).not.toMatch(/xox[bpa]-/);
  });
});

describe("installing Slack in a workspace", () => {
  function setup() {
    const exchanges: URLSearchParams[] = [];
    let team = "T0ACME001";
    const f = (async (url: string, init: RequestInit) => {
      if (url.endsWith("/oauth.v2.access")) {
        const body = new URLSearchParams(String(init.body));
        exchanges.push(body);
        if (body.get("code") !== "good-code") return Response.json({ ok: false, error: "invalid_code" });
        return Response.json({ ok: true, access_token: "xoxb-installed-token", token_type: "bot", bot_user_id: "U0BOT0001", app_id: "A0EXAMPLE", team: { id: team, name: "Acme" } });
      }
      if (url.endsWith("/auth.revoke")) return Response.json({ ok: true, revoked: true });
      return Response.json({ ok: false });
    }) as unknown as typeof fetch;
    let flowDb: D1Database | undefined;
    let key: CryptoKey | undefined;
    const h = harness({
      installs: (db) => {
        flowDb = db;
        return [
          {
            provider: "slack",
            start: async (r) => (await flow()).start(r),
            finish: async (q) => (await flow()).finish(q),
            remove: async (o, l) => (await flow()).remove(o, l),
          },
        ];
      },
    });
    const flow = async () => {
      key ??= await importSealKey(SEAL_KEY);
      return slackInstallFlow({ db: flowDb!, sealKey: key, clientId: "1234.5678", clientSecret: "slack-test-client-secret", publicUrl: "https://messaging.admetos.org", accountsUrl: ISS, now: () => h.state.clock, fetch: f });
    };
    return { h, exchanges, setTeam: (t: string) => (team = t), key: async () => (key ??= await importSealKey(SEAL_KEY)) };
  }

  it("binds a Slack workspace to the Admetos workspace, with its token sealed", async () => {
    const { h, exchanges, key } = setup();
    const member = await h.call("POST", "/v1/manage/installs/slack", manageToken({ role: "member" }));
    expect(member.status).toBe(403);
    const start = await h.call("POST", "/v1/manage/installs/slack", manageToken({ role: "admin" }));
    expect(start.status).toBe(201);
    const url = new URL(start.json.url);
    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("scope")).toBe(SLACK_BOT_SCOPES.join(","));
    expect(url.searchParams.get("redirect_uri")).toBe("https://messaging.admetos.org/v1/installs/slack/callback");
    const state = url.searchParams.get("state")!;

    const back = await h.app.request(`/v1/installs/slack/callback?code=good-code&state=${state}`);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe(`${ISS}/messaging?slack=installed`);
    expect(exchanges[0]!.get("client_secret")).toBe("slack-test-client-secret");

    // Stored sealed: the row never holds the token in the clear, and it opens with the key.
    const row = h.raw.prepare("SELECT * FROM installs").get() as { secret: string; org_id: string; installed_by: string };
    expect(row).toMatchObject({ org_id: ORG_A, installed_by: ALICE });
    expect(row.secret).not.toContain("xoxb");
    expect((await installOf(h.d1, await key(), "slack", "T0ACME001"))?.secret).toBe("xoxb-installed-token");

    // A state works once.
    const again = await h.app.request(`/v1/installs/slack/callback?code=good-code&state=${state}`);
    expect(again.headers.get("location")).toBe(`${ISS}/messaging?slack=expired`);

    const list = await h.call("GET", "/v1/manage/installs", manageToken());
    expect(list.json).toEqual({ providers: ["slack"], installs: [{ provider: "slack", id: "T0ACME001", name: "Acme", installedAt: h.state.clock }] });
    expect(JSON.stringify(list.json)).not.toContain("xoxb");
  });

  it("keeps a Slack workspace with the Admetos workspace that installed it first", async () => {
    const { h } = setup();
    const a = new URL((await h.call("POST", "/v1/manage/installs/slack", manageToken({ role: "owner" }))).json.url).searchParams.get("state");
    await h.app.request(`/v1/installs/slack/callback?code=good-code&state=${a}`);
    const b = new URL((await h.call("POST", "/v1/manage/installs/slack", manageToken({ role: "owner", orgId: ORG_B }))).json.url).searchParams.get("state");
    const taken = await h.app.request(`/v1/installs/slack/callback?code=good-code&state=${b}`);
    expect(taken.headers.get("location")).toBe(`${ISS}/messaging?slack=taken`);
    // Another workspace cannot remove it either.
    expect((await h.call("DELETE", "/v1/manage/installs/slack/T0ACME001", manageToken({ role: "owner", orgId: ORG_B }))).status).toBe(404);
    expect((await h.call("DELETE", "/v1/manage/installs/slack/T0ACME001", manageToken({ role: "owner" }))).status).toBe(204);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM installs").get()).toEqual({ n: 0 });
  });

  it("refuses an expired, cancelled or failed install", async () => {
    const { h } = setup();
    const state = () => h.call("POST", "/v1/manage/installs/slack", manageToken({ role: "admin" })).then((r) => new URL(r.json.url).searchParams.get("state"));
    const s1 = await state();
    h.state.clock += 11 * 60_000;
    expect((await h.app.request(`/v1/installs/slack/callback?code=good-code&state=${s1}`)).headers.get("location")).toContain("slack=expired");
    const s2 = await state();
    expect((await h.app.request(`/v1/installs/slack/callback?error=access_denied&state=${s2}`)).headers.get("location")).toContain("slack=cancelled");
    const s3 = await state();
    expect((await h.app.request(`/v1/installs/slack/callback?code=bad-code&state=${s3}`)).headers.get("location")).toContain("slack=failed");
    expect((await h.app.request(`/v1/installs/slack/callback?code=good-code&state=not-a-state`)).headers.get("location")).toContain("slack=expired");
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM installs").get()).toEqual({ n: 0 });
  });
});
