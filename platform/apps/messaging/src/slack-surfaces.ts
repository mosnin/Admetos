import { ObjectCard, normalizeAddress, objectUrnFromReference, type InboundMessage } from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { SLACK_PROVIDER, SlackError, slackBlocks, slackWebApi } from "./slack.js";
import { COPY, heldApprovals, mentionedAgent, receive, type Core } from "./service.js";
import type { HandleRow, RouteRow } from "./store.js";
import { verifySlackRequest } from "./webhooks.js";

const log = createLogger("messaging");

/**
 * Slack's own surfaces (ADR 0070), beside the adapter in slack.ts: the
 * `/admetos` command, the App Home tab and link unfurls. Each acts for one
 * Slack member, and only as the Admetos person that member linked (ADR 0037,
 * 0063): an unlinked member is asked to link, a linked one sees only the
 * workspace the Slack workspace is installed for, and only if that workspace
 * routes them (Accounts vouched they are a member; leaving removes the route).
 *
 * Nothing here keeps what Slack sends (ADR 0069): a pasted link and a brief's
 * reference are read and dropped, and a question to an agent goes through the
 * same path, and the same retention, as a mention of the bot.
 */

/** A record as the Graph reads it (ADR 0067): the card any member may see, and what is open about it. */
export interface GraphNodeView {
  urn: string;
  card: ObjectCard;
  /** Titles of open claims about the record, newest first. */
  claims: string[];
  /** When anything last happened to it (ISO). */
  lastActivity?: string;
}

export interface GraphAgent {
  urns: string[];
  card: Extract<ObjectCard, { is: "agent" }>;
}

/** The Graph's reads, bound to one workspace each. A record the workspace has no card for is null. */
export interface GraphReader {
  node(orgId: string, urn: string): Promise<GraphNodeView | null>;
  agents(orgId: string): Promise<GraphAgent[]>;
}

/** The bus's Graph over HTTP, with the installation's machine token (`events:read`) for each workspace. */
export function httpGraphReader(opts: { eventsUrl: string; token: (orgId: string, scopes: string[]) => Promise<string>; fetch: typeof fetch }): GraphReader {
  const base = opts.eventsUrl.replace(/\/+$/, "");
  const get = async (orgId: string, path: string): Promise<Record<string, unknown> | null> => {
    const res = await opts.fetch(`${base}${path}`, {
      headers: { authorization: `Bearer ${await opts.token(orgId, ["events:read"])}`, accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`graph HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  };
  return {
    async node(orgId, urn) {
      const n = await get(orgId, `/v1/graph/nodes/${encodeURIComponent(urn)}`);
      const card = ObjectCard.safeParse(n?.card);
      if (!n || !card.success) return null;
      const claims = (Array.isArray(n.claims) ? n.claims : [])
        .map((c) => ObjectCard.safeParse((c as { card?: unknown })?.card))
        .flatMap((c) => (c.success ? [c.data.title] : []));
      const time = Array.isArray(n.recent) ? (n.recent[0] as { time?: unknown } | undefined)?.time : undefined;
      return { urn, card: card.data, claims, ...(typeof time === "string" ? { lastActivity: time } : {}) };
    },
    async agents(orgId) {
      const r = await get(orgId, "/v1/graph/search?is=agent&limit=20");
      const out: GraphAgent[] = [];
      for (const n of Array.isArray(r?.nodes) ? (r.nodes as { urns?: unknown; card?: unknown }[]) : []) {
        const card = ObjectCard.safeParse(n.card);
        if (card.success && card.data.is === "agent" && Array.isArray(n.urns)) out.push({ urns: n.urns.filter((u): u is string => typeof u === "string"), card: card.data });
      }
      return out;
    },
  };
}

// ---- what the command says -----------------------------------------------------------

export type AdmetosCommand = { kind: "help" } | { kind: "approvals" } | { kind: "brief"; ref: string } | { kind: "ask"; text: string };

/**
 * `/admetos` and what follows it: `ask <agent> <question>` (or `@Agent
 * question`), `brief <link or urn>`, `approvals`, `help`. Anything else is help.
 */
export function parseAdmetosCommand(input: string): AdmetosCommand {
  const text = input.trim();
  const [first = "", ...rest] = text.split(/\s+/);
  const tail = rest.join(" ").trim();
  switch (first.toLowerCase()) {
    case "approvals":
      return { kind: "approvals" };
    case "brief":
      return tail ? { kind: "brief", ref: tail } : { kind: "help" };
    case "ask":
      return tail ? { kind: "ask", text: tail.startsWith("@") ? tail : `@${tail}` } : { kind: "help" };
  }
  return text.startsWith("@") && text.length > 1 ? { kind: "ask", text } : { kind: "help" };
}

export const SURFACE_COPY = {
  help: "/admetos ask <agent> <question> asks one of your agents.\n/admetos brief <link> shows a record.\n/admetos approvals lists what waits on you.",
  noAgent: "No agent here goes by that name.",
  asked: (name: string) => `Sent to ${name}. The answer comes in your direct messages with Admetos.`,
  nothingWaiting: "Nothing waits on you.",
  noRecord: "Nothing to show for that.",
  briefsOff: "Briefs are not set up here yet.",
  notInstalled: "Admetos is not set up in this Slack workspace.",
  waiting: "Waiting on you",
  agents: "Agents",
  noAgents: "No agents yet.",
  linkButton: "Link your account",
  open: "Open",
} as const;

const KIND_LABEL: Record<ObjectCard["is"], string> = {
  person: "Person",
  organization: "Organization",
  agent: "Agent",
  work: "Work",
  document: "Document",
  thread: "Thread",
  message: "Message",
  meeting: "Meeting",
  run: "Run",
  file: "File",
  claim: "Claim",
};
const word = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
const day = (iso: string) => iso.slice(0, 10);

/** The facts a card says about itself, as short plain words. */
function cardFacts(card: ObjectCard): string[] {
  const facts: string[] = [KIND_LABEL[card.is]];
  switch (card.is) {
    case "work":
      facts.push(word(card.state));
      if (card.due) facts.push(`Due ${day(card.due)}`);
      break;
    case "agent":
      if (card.status) facts.push(word(card.status));
      if (card.health && card.health !== "unknown") facts.push(`Health ${card.health}`);
      break;
    case "run":
      facts.push(word(card.state));
      break;
    case "claim":
      facts.push(card.outcome ? word(card.outcome) : word(card.state));
      if (card.due) facts.push(`Due ${day(card.due)}`);
      break;
    case "person":
      if (card.org) facts.push(card.org);
      break;
    case "organization":
      if (card.domain) facts.push(card.domain);
      break;
    case "meeting":
      if (card.starts) facts.push(day(card.starts));
      break;
    case "file":
      if (card.mediaType) facts.push(card.mediaType);
      break;
  }
  return facts;
}

const plain = (text: string) => ({ type: "plain_text", text: text.slice(0, 3000), emoji: false });
export const objectLink = (accountsUrl: string, urn: string) => `${accountsUrl.replace(/\/+$/, "")}/l/${encodeURIComponent(urn)}`;

/** A record drawn from its card, plain text only, with a button that opens it through the link resolver. */
export function cardBlocks(accountsUrl: string, node: GraphNodeView, opts: { brief?: boolean } = {}): unknown[] {
  const c = node.card;
  const blocks: unknown[] = [
    { type: "section", text: plain(c.title || KIND_LABEL[c.is]) },
    { type: "context", elements: [plain(cardFacts(c).join(", "))] },
  ];
  if (c.is === "document" && c.excerpt) blocks.push({ type: "section", text: plain(c.excerpt) });
  if (opts.brief) {
    for (const t of node.claims.slice(0, 3)) blocks.push({ type: "context", elements: [plain(`Open claim: ${t}`)] });
    if (node.lastActivity) blocks.push({ type: "context", elements: [plain(`Last activity ${day(node.lastActivity)}`)] });
  }
  blocks.push({ type: "actions", elements: [{ type: "button", action_id: "admetos_open", text: plain(SURFACE_COPY.open), url: objectLink(accountsUrl, node.urn) }] });
  return blocks;
}

const linkPrompt = (accountsUrl: string, text: string) => [
  { type: "section", text: plain(text) },
  { type: "actions", elements: [{ type: "button", action_id: "admetos_open", text: plain(SURFACE_COPY.linkButton), url: `${accountsUrl.replace(/\/+$/, "")}/messaging` }] },
];

// ---- who is asking ------------------------------------------------------------------

export interface SlackMember {
  /** The Admetos workspace the Slack workspace is installed for; null when it is not installed. */
  org: string | null;
  /** The member's verified handle; null when the member never linked their account. */
  handle: HandleRow | null;
  /** Their route in that workspace: null when it does not route them (not a member, or never chose). */
  route: RouteRow | null;
}

export async function slackMember(core: Core, team: string, user: string): Promise<SlackMember> {
  const install = await core.db.prepare("SELECT org_id FROM installs WHERE provider = ? AND line = ?").bind(SLACK_PROVIDER, team).first<{ org_id: string }>();
  const address = normalizeAddress("slack", `${team}:${user}`);
  const handle = address ? await core.db.prepare("SELECT * FROM handles WHERE channel = 'slack' AND address = ? AND status = 'verified'").bind(address).first<HandleRow>() : null;
  const route = install && handle ? await core.db.prepare("SELECT * FROM routes WHERE person_id = ? AND org_id = ?").bind(handle.person_id, install.org_id).first<RouteRow>() : null;
  return { org: install?.org_id ?? null, handle, route };
}

// ---- the surfaces -------------------------------------------------------------------

export interface SlackSurfacesOptions {
  core: Core;
  signingSecret: string;
  /** The bot token for a Slack workspace the app is installed in. */
  token(team: string): Promise<string | undefined>;
  /** Absent: briefs and unfurls are off, and the Home tab lists agents by name only. */
  graph?: GraphReader | undefined;
  baseUrl?: string | undefined;
  fetch?: typeof fetch | undefined;
}

export interface SurfaceAnswer {
  answer: { status: 200; contentType: string; body: string };
  /** Work that may take longer than Slack waits for an answer (three seconds): run after answering. */
  later?: () => Promise<void>;
}

const ephemeral = (text: string, blocks?: unknown[]): SurfaceAnswer["answer"] => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ response_type: "ephemeral", text, ...(blocks ? { blocks } : {}) }),
});
const ack: SurfaceAnswer["answer"] = { status: 200, contentType: "text/plain", body: "" };
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;

export function slackSurfaces(o: SlackSurfacesOptions) {
  const { core } = o;
  const api = slackWebApi(o);
  const doFetch = o.fetch ?? fetch;
  const accounts = core.accountsUrl;

  /** Each Events API delivery once, whatever Slack retries (`X-Slack-Retry-Num` carries the same `event_id`). */
  const firstTime = async (eventId: string) => !!(await core.db.prepare("INSERT OR IGNORE INTO deliveries (id, at) VALUES (?, ?)").bind(`surface:${eventId}`, core.now()).run()).meta.changes;

  /** A follow-up to a command, through the response URL Slack gave it (only Slack's own). */
  async function respond(url: string, text: string, blocks?: unknown[]): Promise<void> {
    if (!/^https:\/\/hooks\.slack\.com\//.test(url)) return;
    const res = await doFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ response_type: "ephemeral", replace_original: true, text, ...(blocks ? { blocks } : {}) }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) log.warn("slack refused a command follow-up", { status: res.status });
  }

  async function command(form: URLSearchParams): Promise<SurfaceAnswer> {
    const team = form.get("team_id");
    const user = form.get("user_id");
    if (!str(team) || !str(user)) return { answer: ack };
    const cmd = parseAdmetosCommand(form.get("text") ?? "");
    if (cmd.kind === "help") return { answer: ephemeral(SURFACE_COPY.help) };
    const who = await slackMember(core, team, user);
    if (!who.org) return { answer: ephemeral(SURFACE_COPY.notInstalled) };
    if (!who.handle) return { answer: ephemeral(COPY.linkFirst(accounts), linkPrompt(accounts, COPY.linkFirst(accounts))) };
    if (!who.route) return { answer: ephemeral(COPY.unrouted(accounts)) };
    const { org, handle } = who;

    if (cmd.kind === "approvals") {
      const held = await heldApprovals(core, handle.person_id, org, handle);
      if (!held.length) return { answer: ephemeral(SURFACE_COPY.nothingWaiting) };
      return { answer: ephemeral(held.map((a) => a.title).join("\n"), held.flatMap((a) => slackBlocks(a.text, a.actions))) };
    }

    if (cmd.kind === "ask") {
      const party = await mentionedAgent(core, org, cmd.text);
      if (!party) return { answer: ephemeral(SURFACE_COPY.noAgent) };
      const name = (await core.db.prepare("SELECT name FROM agents WHERE org_id = ? AND agent_id = ?").bind(org, party.slice("agent:".length)).first<{ name: string }>())?.name ?? "your agent";
      // The same message a mention of the bot makes, through the same path; the answer comes in the
      // member's direct message (an empty conversation), since a command has no message to thread under.
      const trigger = form.get("trigger_id");
      const m: InboundMessage = {
        deliveryId: `command:${team}:${str(trigger) ? trigger : crypto.randomUUID()}`,
        providerMessageId: str(trigger) ? trigger : `command:${core.now()}`,
        channel: "slack",
        from: handle.address!,
        conversation: "",
        line: team,
        text: cmd.text.slice(0, 4000),
        senderKind: "human",
        at: core.now(),
      };
      await receive(core, [m], SLACK_PROVIDER);
      return { answer: ephemeral(SURFACE_COPY.asked(name)) };
    }

    // brief: the Graph can take longer than Slack waits, so answer now and follow up.
    const graph = o.graph;
    if (!graph) return { answer: ephemeral(SURFACE_COPY.briefsOff) };
    const urn = objectUrnFromReference(cmd.ref);
    if (!urn) return { answer: ephemeral(SURFACE_COPY.noRecord) };
    const url = form.get("response_url") ?? "";
    return {
      answer: ack,
      later: async () => {
        // Forbidden, missing and unreadable answer alike: whether a record exists elsewhere is not said.
        const node = await graph.node(org, urn).catch((err: unknown) => {
          log.warn("a brief could not be read", errorFields(err));
          return null;
        });
        await respond(url, node ? node.card.title || SURFACE_COPY.open : SURFACE_COPY.noRecord, node ? cardBlocks(accounts, node, { brief: true }) : undefined);
      },
    };
  }

  /** The member's App Home: what waits on them, and the workspace's agents. Drawn fresh each time they open it. */
  async function home(team: string, user: string): Promise<void> {
    const token = await o.token(team);
    const who = await slackMember(core, team, user);
    if (!token || !who.org) return;
    let blocks: unknown[];
    if (!who.handle) blocks = linkPrompt(accounts, COPY.linkFirst(accounts));
    else if (!who.route) blocks = linkPrompt(accounts, COPY.unrouted(accounts));
    else {
      const held = await heldApprovals(core, who.handle.person_id, who.org, who.handle);
      blocks = [{ type: "header", text: plain(SURFACE_COPY.waiting) }];
      if (held.length) for (const a of held) blocks.push(...slackBlocks(a.text, a.actions));
      else blocks.push({ type: "context", elements: [plain(SURFACE_COPY.nothingWaiting)] });
      blocks.push({ type: "divider" }, { type: "header", text: plain(SURFACE_COPY.agents) });
      const mine = who.route.destination.startsWith("agent:") ? who.route.destination.slice("agent:".length) : null;
      const agents = await agentRows(who.org, mine);
      if (agents.length) for (const a of agents) blocks.push({ type: "section", fields: [plain(a.name), plain(a.status)] });
      else blocks.push({ type: "context", elements: [plain(SURFACE_COPY.noAgents)] });
    }
    await api(token, "views.publish", { user_id: user, view: { type: "home", blocks } });
  }

  /** The workspace's agents as the Graph knows them, else by the names the service holds. */
  async function agentRows(org: string, mine: string | null): Promise<{ name: string; status: string }[]> {
    const yours = (name: string, isMine: boolean) => (isMine ? `${name} (your agent)` : name);
    const graphAgents = o.graph ? await o.graph.agents(org).catch(() => null) : null;
    if (graphAgents?.length) {
      return graphAgents.map((a) => ({
        name: yours(a.card.title || "Agent", !!mine && a.urns.some((u) => u.endsWith(`:${mine}`))),
        status: a.card.status ? word(a.card.status) : "Status unknown",
      }));
    }
    const { results } = await core.db.prepare("SELECT agent_id, name FROM agents WHERE org_id = ? ORDER BY name LIMIT 20").bind(org).all<{ agent_id: string; name: string }>();
    return results.map((a) => ({ name: yours(a.name, a.agent_id === mine), status: "Status unknown" }));
  }

  /**
   * Links to records pasted in Slack, unfurled only for a member who linked
   * their account, in the workspace the install belongs to, and only for
   * records that workspace's Graph has a card for. Anything else gets no
   * unfurl at all, so a link never says whether its record exists.
   */
  async function unfurl(e: { team: string; user: string; channel?: string; ts?: string; unfurlId?: string; source?: string; links: string[] }): Promise<void> {
    if (!o.graph) return;
    const who = await slackMember(core, e.team, e.user);
    if (!who.org || !who.handle || !who.route) return;
    const token = await o.token(e.team);
    if (!token) return;
    const unfurls: Record<string, { blocks: unknown[] }> = {};
    for (const link of [...new Set(e.links)].slice(0, 5)) {
      const urn = objectUrnFromReference(link);
      if (!urn) continue;
      const node = await o.graph.node(who.org, urn).catch(() => null);
      if (node) unfurls[link] = { blocks: cardBlocks(accounts, node) };
    }
    if (!Object.keys(unfurls).length) return;
    const where = e.channel && e.ts ? { channel: e.channel, ts: e.ts } : e.unfurlId && e.source ? { unfurl_id: e.unfurlId, source: e.source } : null;
    if (!where) return;
    await api(token, "chat.unfurl", { ...where, unfurls });
  }

  return {
    /**
     * A verified request for one of the surfaces, or null for anything else
     * (messages and button presses stay with the adapter, which verifies again).
     */
    async accept(req: { headers: Headers; body: string; now: number }): Promise<SurfaceAnswer | null> {
      if (!(await verifySlackRequest(o.signingSecret, req.headers, req.body, Math.floor(req.now / 1000)))) return null;
      if ((req.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
        const form = new URLSearchParams(req.body);
        if (form.has("payload") || form.get("command") !== "/admetos") return null;
        return command(form);
      }
      let raw: { type?: unknown; event_id?: unknown; team_id?: unknown; event?: Record<string, unknown> };
      try {
        raw = JSON.parse(req.body);
      } catch {
        return null;
      }
      const ev = raw?.event;
      if (raw?.type !== "event_callback" || !str(raw.event_id) || !str(raw.team_id) || !ev) return null;
      const team = raw.team_id;
      if (ev.type === "app_home_opened") {
        if (ev.tab !== "home" || !str(ev.user) || !(await firstTime(raw.event_id))) return { answer: ack };
        const user = ev.user;
        return { answer: ack, later: () => home(team, user).catch(logged("a home tab could not be drawn")) };
      }
      if (ev.type === "link_shared") {
        if (!str(ev.user) || !Array.isArray(ev.links) || !(await firstTime(raw.event_id))) return { answer: ack };
        const links = (ev.links as { url?: unknown }[]).flatMap((l) => (typeof l?.url === "string" && l.url.length <= 2048 ? [l.url] : []));
        const e = {
          team,
          user: ev.user,
          links,
          ...(str(ev.channel) ? { channel: ev.channel } : {}),
          ...(str(ev.message_ts) ? { ts: ev.message_ts } : {}),
          ...(str(ev.unfurl_id) ? { unfurlId: ev.unfurl_id } : {}),
          ...(str(ev.source) ? { source: ev.source } : {}),
        };
        return { answer: ack, later: () => unfurl(e).catch(logged("a link could not be unfurled")) };
      }
      return null;
    },
  };
}

export type SlackSurfaces = ReturnType<typeof slackSurfaces>;

const logged = (what: string) => (err: unknown) => {
  log.warn(what, err instanceof SlackError ? { method: err.method, code: err.code } : errorFields(err));
};
