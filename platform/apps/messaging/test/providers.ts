import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { normalizeAddress, type MessagingChannel, type MessagingProvider, type ReplyAction } from "@admetos/contracts";
import { birdProvider } from "../src/bird.js";
import { installOf, saveInstall } from "../src/installs.js";
import { PHOTON_VERSION, photonProvider } from "../src/photon.js";
import { importSealKey } from "../src/seal.js";
import { SLACK_PROVIDER, slackProvider, slackTokens } from "../src/slack.js";

/**
 * The real adapters, each over a fake of its provider's HTTP API, and signed
 * deliveries made the way each provider makes them. Signatures here are
 * computed with node:crypto, independently of the adapters' WebCrypto code,
 * so a test that passes means both agree. Every secret is a test value.
 */

export const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

export const PHOTON_SECRET = "whsec_" + btoa("photon-test-secret-photon-test!!");
export const SLACK_SECRET = "slack-test-signing-secret";
export const BIRD_KEY = "bird-test-signing-key";
export const BIRD_URL = "https://messaging.admetos.org/v1/inbound/bird";
export const SEAL_KEY = btoa("0123456789abcdef0123456789abcdef");
export const SLACK_TEAM = "T0ACME001";
export const BIRD_SMS = "0f9e8d7c-0000-4000-8000-0000000000aa";
export const BIRD_WHATSAPP = "0f9e8d7c-0000-4000-8000-0000000000bb";

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function photonSign(id: string, ts: string, body: string, secret = PHOTON_SECRET): string {
  const key = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0));
  return `v1,${createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64")}`;
}

export function slackSign(ts: string, body: string, secret = SLACK_SECRET): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`;
}

export function birdSign(ts: string, url: string, body: string, key = BIRD_KEY): string {
  const hash = createHash("sha256").update(body).digest();
  return createHmac("sha256", key).update(Buffer.concat([new TextEncoder().encode(`${ts}\n${url}\n`), hash])).digest("base64");
}

/** What a fake provider was asked to send. */
export interface Sent {
  to: string;
  text: string;
  actions?: readonly ReplyAction[] | undefined;
  conversation?: string | undefined;
  /** Who it was shown as, where the channel shows a sender (Slack). */
  username?: string | undefined;
  icon?: string | undefined;
}

export interface ProviderUnderTest {
  name: string;
  channel: MessagingChannel;
  /** The address typed on the Messaging page, or undefined where the first message tells. */
  typed: string | undefined;
  /** The sender as the provider names them, normalized. */
  member: string;
  provider(db: D1Database): MessagingProvider;
  /** Set up anything the provider needs before the person writes (a Slack install). */
  setup?(db: D1Database, org: string): Promise<void>;
  path: string;
  /** A signed delivery of a message from the member. */
  message(text: string, o: { id: string; now: number }): Promise<{ headers: Headers; body: string }>;
  /** A signed receipt for a message the service sent, where the provider sends them. */
  receipt?(providerMessageId: string, o: { id: string; now: number }): Promise<{ headers: Headers; body: string }>;
  /** Pressing a button, where the channel draws them. */
  press?(reply: string, o: { id: string; now: number }): Promise<{ headers: Headers; body: string }>;
  sent: Sent[];
  /** The provider's id for the last message it sent. */
  lastId(): string;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function photonUnderTest(channel: "imessage" | "sms" = "imessage"): ProviderUnderTest {
  const member = "+15550100101";
  const sent: Sent[] = [];
  let n = 0;
  const spaces = new Map<string, string>([["pho_spc_alice", member]]);
  const f = (async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/assignments")) return json({ id: "pho_asg_0001", assignedPhoneNumber: "+15550100900" }, 201);
    if (url.endsWith("/users")) return json({ id: "pho_usr_alice" }, 201);
    if (url.endsWith("/spaces")) return json({ id: "pho_spc_alice" }, 201);
    if (url.endsWith("/messages")) {
      sent.push({ to: spaces.get(body.spaceId) ?? "?", text: body.content.text, conversation: body.spaceId });
      return json({ id: `pho_msg_out${++n}`, status: "accepted" }, 201);
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  const deliver = async (event: unknown, id: string, now: number) => {
    const body = JSON.stringify(event);
    const ts = String(Math.floor(now / 1000));
    return { headers: new Headers({ "content-type": "application/json", "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": photonSign(id, ts, body) }), body };
  };
  return {
    name: "photon",
    channel,
    typed: member,
    member,
    path: "/v1/inbound/photon",
    sent,
    lastId: () => `pho_msg_out${n}`,
    provider: () =>
      photonProvider({ apiKey: "pho_sk_test", projectId: "pho_prj_test", webhookSecret: PHOTON_SECRET, imessage: true, lines: { sms: { user: "pho_usr_sms0001", address: "+15550100901" } }, fetch: f }),
    message: (text, o) =>
      deliver(
        {
          id: o.id,
          type: "message.received",
          apiVersion: PHOTON_VERSION,
          data: {
            projectId: "pho_prj_test",
            object: {
              id: `pho_msg_in_${o.id}`,
              platform: channel,
              content: { type: "text", format: "plain", text },
              sentBy: { id: "pho_usr_alice", kind: "human", handle: member },
              space: { id: "pho_spc_alice", kind: "direct", participantIds: ["pho_usr_alice", "pho_usr_line0001"] },
              createdAt: new Date(o.now).toISOString(),
            },
          },
        },
        o.id,
        o.now,
      ),
    receipt: (providerMessageId, o) => deliver({ id: o.id, type: "message.delivered", apiVersion: PHOTON_VERSION, data: { projectId: "pho_prj_test", object: { id: providerMessageId } } }, o.id, o.now),
  };
}

export function slackUnderTest(): ProviderUnderTest {
  const user = "U0ALICE01";
  const member = normalizeAddress("slack", `${SLACK_TEAM}:${user}`)!;
  const sent: Sent[] = [];
  let ts = 1796817600;
  const f = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    if (headers.authorization !== "Bearer xoxb-test-bot-token") return json({ ok: false, error: "invalid_auth" });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/conversations.open")) return json({ ok: true, channel: { id: `D${body.users.slice(1)}` } });
    if (url.endsWith("/chat.postMessage")) {
      const actions = body.blocks?.[1]?.elements?.map((e: { text: { text: string }; value: string }) => ({ label: e.text.text, reply: e.value }));
      sent.push({ to: member, text: body.text, actions, conversation: body.thread_ts ? `${body.channel}:${body.thread_ts}` : body.channel, username: body.username, icon: body.icon_url });
      return json({ ok: true, channel: body.channel, ts: `${++ts}.000100` });
    }
    return json({ ok: false, error: "unknown_method" });
  }) as unknown as typeof fetch;
  const sign = (body: string, now: number, contentType = "application/json") => {
    const t = String(Math.floor(now / 1000));
    return { headers: new Headers({ "content-type": contentType, "x-slack-request-timestamp": t, "x-slack-signature": slackSign(t, body) }), body };
  };
  let key: CryptoKey | undefined;
  return {
    name: SLACK_PROVIDER,
    channel: "slack",
    typed: undefined,
    member,
    path: "/v1/inbound/slack",
    sent,
    lastId: () => `D0ALICE01:${ts}.000100`,
    provider: (db) => slackProvider({ signingSecret: SLACK_SECRET, appId: "A0EXAMPLE", fetch: f, token: async (team) => (key ? slackTokens(db, key)(team) : undefined) }),
    async setup(db, org) {
      key = await importSealKey(SEAL_KEY);
      await saveInstall(db, key, { provider: SLACK_PROVIDER, line: SLACK_TEAM, org, name: "Acme", secret: "xoxb-test-bot-token", meta: { botUser: "U0BOT0001" }, by: "usr_alice0001" }, 0);
      if (!(await installOf(db, key, SLACK_PROVIDER, SLACK_TEAM))) throw new Error("install not readable");
    },
    message: async (text, o) =>
      sign(JSON.stringify({ type: "event_callback", team_id: SLACK_TEAM, event_id: `Ev${o.id}`, event_time: Math.floor(o.now / 1000), event: { type: "message", channel_type: "im", channel: "D0ALICE01", user, text, ts: `${Math.floor(o.now / 1000)}.000001` } }), o.now),
    press: async (reply, o) => {
      const payload = JSON.stringify({ type: "block_actions", user: { id: user, team_id: SLACK_TEAM }, team: { id: SLACK_TEAM }, channel: { id: "D0ALICE01" }, message: { ts: "1.0" }, actions: [{ action_id: "admetos_reply_0", value: reply, action_ts: `${o.id}.1` }] });
      return sign(new URLSearchParams({ payload }).toString(), o.now, "application/x-www-form-urlencoded");
    },
  };
}

export function birdUnderTest(channel: "sms" | "whatsapp" = "sms", scheme: "bird" | "standard" = "bird"): ProviderUnderTest {
  const member = "+15550100101";
  const sent: Sent[] = [];
  let n = 0;
  const channelId = channel === "sms" ? BIRD_SMS : BIRD_WHATSAPP;
  const f = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    if (headers.authorization !== "AccessKey bird-test-access-key") return json({ code: "unauthorized" }, 401);
    const body = JSON.parse(String(init.body));
    if (url.endsWith(`/channels/${channelId}/messages`)) {
      sent.push({ to: body.receiver.contacts[0].identifierValue, text: body.body.text.text });
      return json({ id: `bird_out_${++n}`, status: "accepted" }, 202);
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  const deliver = async (event: unknown, id: string, now: number) => {
    const body = JSON.stringify(event);
    const ts = String(Math.floor(now / 1000));
    if (scheme === "standard") {
      const secret = "whsec_" + btoa(BIRD_KEY.padEnd(32, "!"));
      return { headers: new Headers({ "content-type": "application/json", "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": photonSign(id, ts, body, secret) }), body };
    }
    return { headers: new Headers({ "content-type": "application/json", "messagebird-request-timestamp": ts, "messagebird-signature": birdSign(ts, BIRD_URL, body) }), body };
  };
  return {
    name: "bird",
    channel,
    typed: member,
    member,
    path: "/v1/inbound/bird",
    sent,
    lastId: () => `bird_out_${n}`,
    provider: () =>
      birdProvider({
        accessKey: "bird-test-access-key",
        workspaceId: "ws-test",
        signingKey: scheme === "standard" ? "whsec_" + btoa(BIRD_KEY.padEnd(32, "!")) : BIRD_KEY,
        webhookUrl: BIRD_URL,
        lines: { sms: { channelId: BIRD_SMS, address: "+15550100901" }, whatsapp: { channelId: BIRD_WHATSAPP, address: "+15550100902" } },
        fetch: f,
      }),
    message: (text, o) =>
      deliver(
        { service: "channels", event: `${channel}.inbound`, payload: { id: `in_${o.id}`, channelId, direction: "incoming", sender: { contact: { identifierKey: "phonenumber", identifierValue: member } }, body: { type: "text", text: { text } }, createdAt: new Date(o.now).toISOString() } },
        o.id,
        o.now,
      ),
    receipt: (providerMessageId, o) => deliver({ service: "channels", event: `${channel}.outbound`, payload: { id: providerMessageId, channelId, direction: "outgoing", status: "delivered" } }, o.id, o.now),
  };
}
