import { normalizeAddress, type InboundMessage, type MessagingProvider, type ProviderDelivery, type ReplyAction } from "@admetos/contracts";
import { createLogger } from "@admetos/sdk/trace";
import { deleteInstall, installOf, newState, saveInstall, saveState, takeState, type InstallFlow } from "./installs.js";
import { verifySlackRequest } from "./webhooks.js";

const log = createLogger("messaging");

/**
 * The Slack adapter (ADR 0063): the only file, with the composition root,
 * that knows Slack.
 *
 * - One Slack app (the manifest in `slack-app-manifest.yaml`), added to a
 *   Slack workspace by one of its admins through OAuth. Each install belongs
 *   to one Admetos workspace; its bot token is sealed at rest. The bot is the
 *   face of the agent each person chose in that workspace.
 * - A handle is a member of one Slack workspace: `T…:U…`. The person sends
 *   their code to the bot in a direct message, which tells the service who
 *   they are; the second code comes back in the same conversation.
 * - Conversations: a direct message is its channel (`D…`), and a thread in
 *   it is `D…:<thread ts>`. A mention in a channel is answered in a thread
 *   under it (`C…:<ts>`). The line is the Slack workspace (team) id, which
 *   picks the bot token.
 * - Approval prompts carry buttons. Pressing one is the same as typing the
 *   reply it shows, so it arrives as a message from the member who pressed.
 * - Each agent speaks as itself (ADR 0066): its name and face on every
 *   message (`username`, `icon_url`, the `chat:write.customize` scope).
 *   Channel messages the bot can read but was not mentioned in are passed on
 *   as `ambient`: the service keeps only those that name an agent as `@Name`
 *   or answer in a thread one started, and drops the rest unread.
 * - Requests: signed with the app's signing secret (`v0` HMAC-SHA256 of
 *   `v0:<timestamp>:<body>`), within five minutes, compared in constant time.
 *   An Events API delivery dedupes on `event_id`, which Slack keeps across
 *   retries; a button press dedupes on its `action_ts`.
 */
export const SLACK_API = "https://slack.com/api";
export const SLACK_PROVIDER = "slack";
/**
 * What the bot asks for (and nothing more): read and answer direct messages
 * and mentions, open a direct message, speak as each agent, hear the channels
 * it was added to, for `@Name` and replies in agents' threads, take the
 * `/admetos` command, and see and unfurl links to Admetos records (ADR 0070).
 */
export const SLACK_BOT_SCOPES = [
  "app_mentions:read",
  "channels:history",
  "chat:write",
  "chat:write.customize",
  "commands",
  "groups:history",
  "im:history",
  "im:read",
  "im:write",
  "links:read",
  "links:write",
] as const;
/** The action ids of the buttons the adapter draws; anything else pressed is not a reply. */
const ACTION_PREFIX = "admetos_reply_";
const TIMEOUT_MS = 10_000;

export class SlackError extends Error {
  constructor(
    readonly method: string,
    readonly code: string,
  ) {
    super(`slack ${method} -> ${code}`);
  }
}

export interface SlackOptions {
  signingSecret: string;
  /** The bot token for a Slack workspace (team) the app is installed in. */
  token(team: string): Promise<string | undefined>;
  /** Slack says the app was removed from a workspace, or its tokens were revoked. */
  uninstalled?(team: string): Promise<void>;
  /** The app's id, for the link that opens a direct message with the bot. */
  appId?: string;
  /** The bot's own member id in a Slack workspace, so a channel message that mentions it is read once, as a mention. */
  botUser?(team: string): Promise<string | undefined>;
  baseUrl?: string;
  fetch?: typeof fetch;
}

type SlackEvent = {
  type?: unknown;
  subtype?: unknown;
  user?: unknown;
  bot_id?: unknown;
  text?: unknown;
  ts?: unknown;
  thread_ts?: unknown;
  channel?: unknown;
  channel_type?: unknown;
  event_ts?: unknown;
};

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;

/** A member's mention of the bot (`<@U123>` and the like) is not part of what they said. */
function plainText(text: string): string {
  return text.replace(/<@[UW][A-Z0-9]+(\|[^>]*)?>/g, " ").replace(/\s+/g, " ").trim();
}

/** A conversation with a thread in it (`C…:<ts>`) is a thread; a direct message on its own is not. */
export const isSlackThread = (conversation: string): boolean => conversation.includes(":");

/** A direct message with the bot (`D…`, with or without a thread in it): only the member and the app are in it. */
export const isSlackDirect = (conversation: string): boolean => conversation.startsWith("D");

/**
 * Read one Events API delivery. `botUser`: the bot's member id in that
 * workspace; a channel message mentioning it also arrives as `app_mention`,
 * which is the one read. Unknown: a channel message mentioning any member is
 * left to `app_mention`.
 */
export function readSlackEvent(raw: unknown, now: number, botUser?: string): { messages: InboundMessage[]; uninstalled?: string } {
  const e = raw as { type?: unknown; event_id?: unknown; team_id?: unknown; event_time?: unknown; event?: SlackEvent };
  if (e?.type !== "event_callback" || !str(e.event_id) || !str(e.team_id) || !e.event) return { messages: [] };
  const team = e.team_id;
  const ev = e.event;
  if (ev.type === "app_uninstalled" || ev.type === "tokens_revoked") return { messages: [], uninstalled: team };
  const mention = ev.type === "app_mention";
  const direct = ev.type === "message" && ev.channel_type === "im";
  const ambient = ev.type === "message" && (ev.channel_type === "channel" || ev.channel_type === "group");
  if (!mention && !direct && !ambient) return { messages: [] };
  if (ambient && typeof ev.text === "string" && (botUser ? ev.text.includes(`<@${botUser}`) : /<@[UW][A-Z0-9]+/.test(ev.text))) return { messages: [] };
  // Edits, joins, files and the bot's own messages are not a person speaking.
  if (ev.subtype !== undefined && ev.subtype !== "bot_message") return { messages: [] };
  if (!str(ev.channel) || !str(ev.ts) || typeof ev.text !== "string") return { messages: [] };
  const fromBot = ev.subtype === "bot_message" || ev.bot_id !== undefined;
  const from = str(ev.user) ? normalizeAddress("slack", `${team}:${ev.user}`) : undefined;
  if (!from) return { messages: [] };
  const thread = str(ev.thread_ts) ? ev.thread_ts : mention || ambient ? ev.ts : undefined;
  const at = typeof e.event_time === "number" ? e.event_time * 1000 : now;
  return {
    messages: [
      {
        deliveryId: e.event_id,
        providerMessageId: ev.ts,
        channel: "slack",
        from,
        conversation: thread ? `${ev.channel}:${thread}` : ev.channel,
        line: team,
        text: plainText(ev.text).slice(0, 4000),
        senderKind: fromBot ? "agent" : "human",
        at,
        ...(ambient ? { ambient: true } : {}),
      },
    ],
  };
}

/** Read one interaction (a button pressed): each of the adapter's buttons is the reply it shows. */
export function readSlackInteraction(raw: unknown, now: number): InboundMessage[] {
  const p = raw as {
    type?: unknown;
    user?: { id?: unknown; team_id?: unknown };
    team?: { id?: unknown };
    channel?: { id?: unknown };
    container?: { type?: unknown; is_ephemeral?: unknown };
    view?: { type?: unknown };
    message?: { ts?: unknown; thread_ts?: unknown };
    actions?: { action_id?: unknown; value?: unknown; action_ts?: unknown }[];
  };
  if (p?.type !== "block_actions" || !Array.isArray(p.actions)) return [];
  const team = str(p.team?.id) ? p.team.id : str(p.user?.team_id) ? p.user.team_id : undefined;
  const user = p.user?.id;
  const channel = p.channel?.id;
  // A press in the App Home tab, or on an answer only the member saw (ADR 0070), has no conversation of
  // its own to answer in: the answer goes to the member's direct message with the bot (an empty conversation).
  const own = p.container?.type === "view" || p.view?.type === "home" || p.container?.is_ephemeral === true;
  if (!team || !str(user) || (!own && !str(channel))) return [];
  const from = normalizeAddress("slack", `${team}:${user}`);
  if (!from) return [];
  const thread = !own && str(p.message?.thread_ts) ? p.message.thread_ts : undefined;
  const out: InboundMessage[] = [];
  for (const a of p.actions) {
    if (!str(a.action_id) || !a.action_id.startsWith(ACTION_PREFIX) || !str(a.value) || !str(a.action_ts)) continue;
    out.push({
      deliveryId: `action:${team}:${a.action_ts}`,
      providerMessageId: str(p.message?.ts) ? p.message.ts : a.action_ts,
      channel: "slack",
      from,
      conversation: own ? "" : thread ? `${channel}:${thread}` : (channel as string),
      line: team,
      text: a.value.slice(0, 100),
      senderKind: "human",
      at: now,
    });
  }
  return out;
}

/**
 * Slack reads `<`, `>` and `&` in text as markup: `<!channel>` notifies a
 * whole channel and `<@U…>` pings someone. Whatever an agent writes is shown
 * as written, never as a notification.
 */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Who a message shows as: the agent's name (Slack allows 80 characters, and
 * the name is plain text, never markup) and its face, only from an https URL.
 */
export function slackSpeaker(speaker: { name: string; iconUrl?: string } | undefined): { username: string; icon_url?: string } | undefined {
  const name = speaker?.name.replace(/[<>&\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) return undefined;
  const icon = speaker?.iconUrl && /^https:\/\//.test(speaker.iconUrl) ? speaker.iconUrl : undefined;
  return { username: name, ...(icon ? { icon_url: icon } : {}) };
}

/** Slack's Block Kit for a message with buttons. Plain text only: nothing a sender wrote is read as markup. */
export function slackBlocks(text: string, actions: readonly ReplyAction[]) {
  return [
    { type: "section", text: { type: "plain_text", text: text.slice(0, 3000), emoji: false } },
    {
      type: "actions",
      elements: actions.slice(0, 5).map((a, i) => ({
        type: "button",
        action_id: `${ACTION_PREFIX}${i}`,
        text: { type: "plain_text", text: a.label.slice(0, 75), emoji: false },
        value: a.reply.slice(0, 100),
        ...(a.style ? { style: a.style } : {}),
      })),
    },
  ];
}

/** One Slack Web API call with a bot token. Slack answers 200 with `ok: false` for a refusal; both throw `SlackError`. */
export function slackWebApi(o: { baseUrl?: string | undefined; fetch?: typeof fetch | undefined } = {}) {
  const base = (o.baseUrl ?? SLACK_API).replace(/\/+$/, "");
  const doFetch = o.fetch ?? fetch;
  return async function api<T extends { ok?: boolean; error?: string }>(token: string, method: string, body: Record<string, unknown>): Promise<T> {
    const res = await doFetch(`${base}/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8", accept: "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      log.warn("slack refused", { method, status: res.status });
      throw new SlackError(method, `http_${res.status}`);
    }
    const out = (await res.json()) as T;
    // Slack answers 200 with ok: false; never log what else it says.
    if (!out.ok) {
      log.warn("slack refused", { method, error: String(out.error ?? "unknown").slice(0, 60) });
      throw new SlackError(method, String(out.error ?? "unknown").slice(0, 60));
    }
    return out;
  };
}

export function slackProvider(opts: SlackOptions): MessagingProvider {
  const api = slackWebApi(opts);

  async function accept({ headers, body, now }: { headers: Headers; body: string; now: number }): Promise<ProviderDelivery | null> {
    if (!(await verifySlackRequest(opts.signingSecret, headers, body, Math.floor(now / 1000)))) return null;
    const none: ProviderDelivery = { messages: [], receipts: [] };
    let raw: unknown;
    try {
      // Interactions arrive form-encoded, as one `payload` field of JSON; events as JSON.
      const form = (headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded") ? new URLSearchParams(body).get("payload") : null;
      raw = JSON.parse(form ?? body);
    } catch {
      return none;
    }
    const kind = (raw as { type?: unknown })?.type;
    if (kind === "url_verification") {
      const challenge = (raw as { challenge?: unknown }).challenge;
      return typeof challenge === "string" && challenge.length <= 200 ? { ...none, answer: { status: 200, contentType: "text/plain", body: challenge } } : none;
    }
    if (kind === "block_actions") return { ...none, messages: readSlackInteraction(raw, now) };
    const team = (raw as { team_id?: unknown }).team_id;
    const channelMessage = ["channel", "group"].includes(String((raw as { event?: { channel_type?: unknown } }).event?.channel_type));
    const botUser = channelMessage && str(team) && opts.botUser ? await opts.botUser(team) : undefined;
    const read = readSlackEvent(raw, now, botUser);
    if (read.uninstalled && opts.uninstalled) await opts.uninstalled(read.uninstalled);
    return { ...none, messages: read.messages };
  }

  return {
    name: SLACK_PROVIDER,
    channels: () => ["slack"],
    async prepare() {
      return { to: opts.appId ? `https://slack.com/app_redirect?app=${encodeURIComponent(opts.appId)}` : "Admetos in Slack" };
    },
    async release() {},
    isThread: isSlackThread,
    isDirect: isSlackDirect,
    async send({ to, text, conversation, line, actions, speaker }) {
      const [team, user] = to.split(":");
      const workspace = line ?? team;
      if (!workspace || !user) throw new SlackError("send", "invalid_address");
      const token = await opts.token(workspace);
      if (!token) throw new SlackError("send", "not_installed");
      let [channel, thread] = (conversation ?? "").split(":");
      if (!channel) {
        // The bot starts a direct message with the member.
        const opened = await api<{ ok: boolean; channel?: { id?: string } }>(token, "conversations.open", { users: user });
        channel = opened.channel?.id;
        if (!channel) throw new SlackError("conversations.open", "no_channel");
        thread = undefined;
      }
      const message = {
        channel,
        text: escapeSlack(text),
        mrkdwn: false,
        ...(thread ? { thread_ts: thread } : {}),
        ...(actions?.length ? { blocks: slackBlocks(text, actions) } : {}),
        unfurl_links: false,
        unfurl_media: false,
      };
      const as = slackSpeaker(speaker);
      const post = (body: Record<string, unknown>) => api<{ ok: boolean; ts?: string; channel?: string }>(token, "chat.postMessage", body);
      // An install from before chat:write.customize cannot speak as anyone: it posts as the app until reinstalled.
      const posted = as
        ? await post({ ...message, ...as }).catch((err: unknown) => {
            if (err instanceof SlackError && err.code === "missing_scope") return post(message);
            throw err;
          })
        : await post(message);
      if (!posted.ts) throw new SlackError("chat.postMessage", "no_ts");
      return { providerMessageId: `${channel}:${posted.ts}`, conversation: thread ? `${channel}:${thread}` : channel };
    },
    accept,
    async receive(req) {
      return (await accept(req))?.messages ?? null;
    },
  };
}

// ---- installing the app in a Slack workspace -------------------------------------------

export interface SlackInstallOptions {
  db: D1Database;
  sealKey: CryptoKey;
  clientId: string;
  clientSecret: string;
  /** The service's own origin: the OAuth redirect is `<publicUrl>/v1/installs/slack/callback`. */
  publicUrl: string;
  /** Where the admin lands afterwards: Accounts' Messaging page. */
  accountsUrl: string;
  now: () => number;
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** The bot token of a Slack workspace the app is installed in, opened from its seal. */
export function slackTokens(db: D1Database, sealKey: CryptoKey): (team: string) => Promise<string | undefined> {
  return async (team) => (await installOf(db, sealKey, SLACK_PROVIDER, team))?.secret;
}

/** The bot's own member id in a Slack workspace, as the install recorded it. */
export function slackBotUsers(db: D1Database, sealKey: CryptoKey): (team: string) => Promise<string | undefined> {
  return async (team) => (await installOf(db, sealKey, SLACK_PROVIDER, team))?.meta.botUser;
}

/**
 * Slack's OAuth v2 install, for a workspace admin. One Slack workspace serves
 * one Admetos workspace: a Slack workspace installed for another stays there
 * (`taken`). Enterprise Grid org-wide installs are refused: a grid spans
 * workspaces that may belong to different Admetos workspaces.
 */
export function slackInstallFlow(o: SlackInstallOptions): InstallFlow {
  const api = (o.baseUrl ?? SLACK_API).replace(/\/+$/, "");
  const doFetch = o.fetch ?? fetch;
  const redirectUri = `${o.publicUrl.replace(/\/+$/, "")}/v1/installs/slack/callback`;
  const back = (outcome: string) => ({ redirect: `${o.accountsUrl.replace(/\/+$/, "")}/messaging?slack=${outcome}` });

  return {
    provider: SLACK_PROVIDER,
    async start({ org, person }) {
      const state = newState();
      await saveState(o.db, { state, provider: SLACK_PROVIDER, org, person }, o.now());
      const q = new URLSearchParams({ client_id: o.clientId, scope: SLACK_BOT_SCOPES.join(","), redirect_uri: redirectUri, state });
      return { url: `https://slack.com/oauth/v2/authorize?${q}` };
    },
    async finish(query) {
      const state = query.get("state") ?? "";
      const who = await takeState(o.db, SLACK_PROVIDER, state, o.now());
      if (!who) return back("expired");
      if (query.get("error") || !query.get("code")) return back("cancelled");
      const res = await doFetch(`${api}/oauth.v2.access`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ client_id: o.clientId, client_secret: o.clientSecret, code: query.get("code")!, redirect_uri: redirectUri }).toString(),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).catch(() => null);
      const out = res?.ok ? ((await res.json().catch(() => null)) as { ok?: boolean; access_token?: string; token_type?: string; bot_user_id?: string; app_id?: string; team?: { id?: string; name?: string }; is_enterprise_install?: boolean } | null) : null;
      if (!out?.ok || out.token_type !== "bot" || !str(out.access_token) || !str(out.team?.id)) {
        log.warn("slack install failed", { status: res?.status ?? 0 });
        return back("failed");
      }
      if (out.is_enterprise_install) return back("unsupported");
      const saved = await saveInstall(
        o.db,
        o.sealKey,
        { provider: SLACK_PROVIDER, line: out.team.id, org: who.org, name: out.team.name ?? out.team.id, secret: out.access_token, meta: { ...(out.bot_user_id ? { botUser: out.bot_user_id } : {}), ...(out.app_id ? { app: out.app_id } : {}) }, by: who.person },
        o.now(),
      );
      return back(saved === "saved" ? "installed" : "taken");
    },
    async remove(org, team) {
      const install = await installOf(o.db, o.sealKey, SLACK_PROVIDER, team);
      if (!install || install.org !== org) return false;
      // Revoke the token at Slack too; the row goes whatever Slack answers.
      await doFetch(`${api}/auth.revoke`, { method: "POST", headers: { authorization: `Bearer ${install.secret}` }, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => undefined);
      return deleteInstall(o.db, SLACK_PROVIDER, team, org);
    },
  };
}
