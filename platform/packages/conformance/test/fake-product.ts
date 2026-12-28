import { ACCOUNTS_EVENT_DATA, ACCOUNTS_EVENT_TYPES, EVENTS_AUDIENCE, EventEnvelope, QUIET_TYPE, QuietNotice, membershipChangeApplies, parseUrn, type AccountsEventType } from "@admetos/contracts";
import { appToken, createEvent, eventsClient, verifyWebhook } from "@admetos/sdk";
import { matchesFilter } from "@admetos/contracts";
import { deliveryKey, deriveEvent, memoryDedupeStore, processOnce } from "@admetos/sdk/safety";
import { inTrace, tracedFetch } from "@admetos/sdk/trace";
import { MODERN_UNSUPPORTED_VERSION_CODE, recordingBus, TEST_ORG, type AppUnderTest, type FakePlatform, type McpEndpoint, type MemberRole } from "../src/index.js";

/**
 * A small product built the way the kit asks, for the kit's own tests: it
 * mirrors Operate tasks as tickets, keeps members (names split as sign-in
 * leaves them) and their sessions, ends a workspace's sessions when it or the
 * desk's installation in it ends, records every signed delivery in a receipt ledger, reacts to
 * a task by opening a ticket on the bus, publishes and subscribes on its own,
 * and lists four MCP tools. Each flaw breaks exactly one rule, so a test can
 * say which rule must fail.
 */
export interface Flaws {
  /** Accepts any header that looks like a signature. */
  anySignature?: boolean;
  /** Accepts signatures two hours either side of now. */
  wideWindow?: boolean;
  /** Applies a redelivered event again. */
  noDedupe?: boolean;
  /** Keeps no dedupe record, relying on a ticket event being idempotent anyway. */
  ledgerless?: boolean;
  /** The last delivery wins, whatever its subjectseq. */
  arrivalOrder?: boolean;
  /** Ignores member.removed. */
  keepsRemoved?: boolean;
  /** A role change for an unknown person adds them. */
  roleChangeAdds?: boolean;
  /** Applies membership changes in arrival order, whatever their membershipVersion. */
  membershipArrivalOrder?: boolean;
  /** Adds a footing's teams to those held instead of replacing them (ADR 0042). */
  mergesTeams?: boolean;
  /** Erasure deletes the person's work. */
  eraseDeletesWork?: boolean;
  /** Erasure leaves the person's name on their work. */
  eraseKeepsName?: boolean;
  /** Erasure replaces the given name on their work but keeps the family name. */
  eraseKeepsFamilyName?: boolean;
  /** Trusts data.org over the envelope's org. */
  trustsDataOrg?: boolean;
  /** A fresh idempotency key on every attempt. */
  randomKey?: boolean;
  /** Drops causationid and correlationid from its reaction. */
  dropsCause?: boolean;
  /** Publishes its reaction at hop 0. */
  resetsHop?: boolean;
  /** Calls out without traceparent. */
  untraced?: boolean;
  /** Starts a new trace instead of continuing the delivery's. */
  newTrace?: boolean;
  /**
   * Continues the trace of the first delivery it ever received, whatever
   * delivery it handles: a trace context cached once. Kit 0.3.0 gave every
   * delivery one trace id, so this passed there by luck.
   */
  staleTrace?: boolean;
  /** Publishes, subscribes and mints its token on its own without traceparent. */
  untracedPublish?: boolean;
  /** Lists a tool its manifest does not declare. */
  undeclaredTool?: boolean;
  /** Declares its destructive delete as a reversible write. */
  deleteAsWrite?: boolean;
  /** Declares its credit purchase as a write outside billing. */
  spendAsWrite?: boolean;
  /** Declares its web search, which it annotates openWorldHint, as a read. */
  openWorldAsRead?: boolean;
  /** Declares its ticket migration, which acts on a deployed runtime, with no environment. */
  undeclaredEnvironment?: boolean;
  /** Declares a fact read from an argument its close tool does not take. */
  factOnMissingArgument?: boolean;
  /** Maps its close's inverse to a parameter the reopen tool does not take. */
  inverseWrongParameter?: boolean;
  /** Reopens a ticket without clearing why it was closed, so taking a close back does not restore it. */
  inverseRestoresNothing?: boolean;
  /** Counts the tickets a migration touches from a string argument. */
  countFromString?: boolean;
  /** Declares a count fact read from an array argument. */
  factWrongType?: boolean;
  /** Declares its web search, which it annotates openWorldHint, as returning trusted output. */
  openWorldTrusted?: boolean;
  /** Lists a read tool whose federated name is longer than Claude and ChatGPT take (ADR 0058). */
  longToolName?: boolean;
  /** Gives its reopen tool a top-level oneOf, which tool-calling APIs refuse. */
  topLevelOneOf?: boolean;
  /** Lists its close tool with no annotations, so no client can tell it writes. */
  unannotatedWrite?: boolean;
  /** Its MCP endpoint answers browsers with no CORS headers. */
  noCors?: boolean;
  /** Its MCP endpoint's 401 names no protected resource metadata. */
  noChallenge?: boolean;
  /** Its MCP endpoint answers an unknown protocol version with the modern revision's own error, so a modern client never falls back. */
  modernError?: boolean;
  /** Its MCP endpoint only speaks the newest protocol version, which older clients do not ask for. */
  newestOnly?: boolean;
  /** With a secret per subscription: verifies every delivery with the first secret it was given. */
  oneSecret?: boolean;
  /** Republishes, alongside its reaction, a ticket left in its outbox by earlier work, still carrying that work's trace. */
  outboxBacklog?: boolean;
  /** Answers a quiet notice 400, as an app that takes only the types it publishes about. */
  quietRefused?: boolean;
  /** Counts quiet notices as they arrive, before its dedupe record. */
  quietCounted?: boolean;
}

export const SECRET = "whsec_conformance_desk";

/** A tool name that fits MCP but, as `<app>_<tool>`, is past the 64 characters Claude and ChatGPT take. */
const LONG_TOOL = "list_tickets_by_every_label_status_assignee_and_priority_xyz";

/** The desk's MCP token, as the desk's own sign-in would hand it to a client. */
export const DESK_MCP_TOKEN = "desk-mcp-token";
const DESK_MCP = "https://desk.example/mcp";
const DESK_PRM = "https://desk.example/.well-known/oauth-protected-resource/mcp";
const DESK_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

/**
 * The desk's MCP endpoint as people connect to it (ADR 0058): the smallest
 * one every client profile passes. Bearer-only, CORS for any web origin
 * without credentials, a 401 that names its resource metadata, a 400 a
 * modern client falls back from, and JSON answers.
 */
export function deskMcpEndpoint(flaws: Flaws, tools: () => Promise<unknown>): McpEndpoint {
  const corsHeaders = (origin: string | null): Record<string, string> =>
    origin && !flaws.noCors ? { "access-control-allow-origin": origin, "access-control-expose-headers": "www-authenticate, mcp-session-id", vary: "Origin" } : {};
  const json = (body: unknown, status: number, origin: string | null, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...corsHeaders(origin), ...extra } });
  return {
    url: DESK_MCP,
    token: async (profile) => (profile.pastedHeader === "authorization" ? `Bearer ${DESK_MCP_TOKEN}` : DESK_MCP_TOKEN),
    async fetch(req) {
      const origin = req.headers.get("origin");
      if (req.url === DESK_PRM) return json({ resource: DESK_MCP, authorization_servers: ["https://accounts.admetos.org"], bearer_methods_supported: ["header"] }, 200, origin);
      if (req.url !== DESK_MCP) return json({ error: "not_found" }, 404, origin);
      if (req.method === "OPTIONS") {
        const allow = flaws.noCors ? {} : { ...corsHeaders(origin), "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id" };
        return new Response(null, { status: 204, headers: allow });
      }
      if (req.headers.get("authorization") !== `Bearer ${DESK_MCP_TOKEN}`) {
        const challenge = flaws.noChallenge ? "Bearer" : `Bearer resource_metadata="${DESK_PRM}"`;
        return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "sign in" } }, 401, origin, { "www-authenticate": challenge });
      }
      const versions = flaws.newestOnly ? DESK_VERSIONS.slice(0, 1) : DESK_VERSIONS;
      const asked = req.headers.get("mcp-protocol-version");
      if (asked && !versions.includes(asked)) {
        return json({ jsonrpc: "2.0", id: null, error: { code: flaws.modernError ? MODERN_UNSUPPORTED_VERSION_CODE : -32600, message: "unsupported version" } }, 400, origin);
      }
      const msg = (await req.json()) as { id?: number; method: string; params?: { protocolVersion?: string; name?: string } };
      if (msg.id === undefined) return new Response(null, { status: 202, headers: corsHeaders(origin) });
      const ok = (result: unknown) => json({ jsonrpc: "2.0", id: msg.id, result }, 200, origin);
      if (msg.method === "initialize") {
        const v = msg.params?.protocolVersion;
        return ok({ protocolVersion: v && versions.includes(v) ? v : versions[0], capabilities: { tools: {} }, serverInfo: { name: "desk", version: "1" } });
      }
      if (msg.method === "tools/list") return ok(await tools());
      if (msg.method === "tools/call") return ok({ content: [{ type: "text", text: `ran ${msg.params?.name}` }] });
      return json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } }, 200, origin);
    },
  };
}

export function deskManifest(flaws: Flaws = {}) {
  return {
    manifestVersion: 1,
    id: "desk",
    name: "Desk",
    description: "Tickets for the work other apps hand over.",
    homepage: "https://desk.example",
    publisher: { name: "Desk Co", url: "https://desk.example" },
    auth: { redirectUris: ["https://desk.example/cb"], scopes: ["openid", "events:subscribe", "events:publish"] },
    events: {
      publishes: [{ type: "com.admetos.desk.ticket.opened" }],
      subscribes: [
        // A task stream that goes quiet for a day is flagged stale (ADR 0039).
        { filter: "com.admetos.operate.task.*", endpoint: "https://desk.example/hooks", quiet: { after_seconds: 86_400 } },
        { filter: "com.admetos.accounts.*", endpoint: "https://desk.example/hooks" },
        { filter: QUIET_TYPE, endpoint: "https://desk.example/hooks" },
      ],
    },
    mcp: {
      url: "https://desk.example/mcp",
      tools: [
        { name: "list_tickets", effect: "read", output: "trusted" },
        {
          name: "close_ticket",
          effect: "write",
          target: { argument: "ticket" },
          facts: [{ name: "reason", argument: flaws.factOnMissingArgument ? "why" : "reason", type: "enum", values: ["done", "duplicate"] }],
          compensation: { tool: "reopen_ticket", arguments: { [flaws.inverseWrongParameter ? "id" : "ticket"]: "/arguments/ticket" } },
          observe: { tool: "list_tickets", arguments: { ticket: "/arguments/ticket" } },
        },
        { name: "reopen_ticket", effect: "write", target: { argument: "ticket" }, compensation: "manual" },
        {
          name: "migrate_tickets",
          effect: "write",
          ...(flaws.undeclaredEnvironment ? {} : { environment: { argument: "env" } }),
          cardinality: { records: { argument: flaws.countFromString ? "label" : "tickets", max: 500 } },
          ...(flaws.factWrongType ? { facts: [{ name: "batch", argument: "tickets", type: "count" as const }] } : {}),
        },
        flaws.deleteAsWrite ? { name: "delete_ticket", effect: "write" } : { name: "delete_ticket", effect: "destructive" },
        flaws.spendAsWrite ? { name: "buy_credits", effect: "write" } : { name: "buy_credits", effect: "external", areas: ["billing"] },
        flaws.openWorldAsRead ? { name: "search_web", effect: "read" } : { name: "search_web", effect: "external", ...(flaws.openWorldTrusted ? { output: "trusted" as const } : {}) },
        ...(flaws.longToolName ? [{ name: LONG_TOOL, effect: "read" as const, output: "trusted" as const }] : []),
      ],
    },
  };
}

interface Ticket {
  title: string;
  state: string;
  seq: number;
}
interface Member {
  role: MemberRole;
  givenName: string;
  familyName: string;
  email: string;
  /** Team ids from the newest footing (ADR 0042). */
  teams?: string[];
}
interface Work {
  title: string;
  authorId: string;
  author: { givenName: string; familyName: string };
}

let counter = 0;
const taskEvent = (subject: string, verb: string, state: string, title: string) =>
  createEvent({ source: "adm://operate", type: `com.admetos.operate.task.${verb}`, subject, orgid: TEST_ORG.id, actortype: "user", actorid: "usr_operate01", data: { object: { is: "work", title, state } } });

/** The outbox row earlier work left: a ticket about another record, on that work's trace. */
const BACKLOG_TRACEPARENT = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

export interface DeskOptions {
  /**
   * Publish through an outbox: every task.created delivery, to the webhook or
   * to react, queues a ticket on its own trace, and react drains the queue
   * oldest first, each row under its own trace with a token minted there.
   * Rows queued by earlier deliveries go out before the reaction's.
   * `reactions`: only reactions queue rows, so the reaction's is the oldest.
   */
  outbox?: boolean | "reactions";
  /**
   * Verify each delivery with the secret of the subscription its type falls
   * under, as handed out by `/v1/subscriptions`, instead of one secret.
   */
  secrets?: Map<string, string>;
  /**
   * Drain the outbox with one bus token, minted on the trace of the oldest
   * due row, then publish each row under its own trace.
   */
  oneToken?: boolean;
  /**
   * The outbox also holds a ticket a person opened through MCP, on a trace of
   * its own and caused by no event: `first`, queued before any delivery, so
   * it is the oldest due row; `last`, queued right after the reaction's row.
   */
  personRow?: "first" | "last";
}

export function deskApp(flaws: Flaws = {}, opts: DeskOptions = {}): AppUnderTest & { manifest: ReturnType<typeof deskManifest>; drained: string[] } {
  const tickets = new Map<string, Ticket>();
  /** Tickets behind the desk's MCP tools, for the compensation round trip. */
  const mcpTickets = new Map<string, { state: "open" | "closed"; reason?: string }>();
  const members = new Map<string, Map<string, Member>>();
  /** Live sessions, `<org>:<userId>`: sign-in starts one, the end of the person's access or of the workspace's ends it. */
  const sessions = new Set<string>();
  /** Workspaces whose access ended: deleted, or the desk removed from them. */
  const ended = new Set<string>();
  const work = new Map<string, Work[]>();
  const log: string[] = [];
  /** Watches gone quiet: subscription id to the end of the quiet window. */
  const stale = new Map<string, string>();
  let quietCount = 0;
  /** Receipts: every signed delivery's (org, event id), acted on or not. Bookkeeping, not state. */
  const received = new Set<string>();
  const seen = memoryDedupeStore();
  const reacted = memoryDedupeStore();
  /** The outbox: tickets queued and not yet published, oldest first. */
  const outbox: EventEnvelope[] = [];
  /** The subjects the outbox published, in order. */
  const drained: string[] = [];
  /** A ticket a person opened through MCP: a trace of its own, no cause. */
  const personTicket = () => inTrace("desk", () => createEvent({ source: "adm://desk", type: "com.admetos.desk.ticket.opened", subject: "urn:admetos:desk:ticket:person-1", orgid: TEST_ORG.id, actortype: "user", actorid: "usr_desk01" }));
  if (opts.personRow === "first") outbox.push(personTicket());
  /** The first delivery's traceparent, for the staleTrace flaw. */
  let firstTrace: string | undefined;
  const membersOf = (org: string) => members.get(org) ?? members.set(org, new Map()).get(org)!;
  // The newest membershipVersion applied per workspace and person; deleting the member keeps it.
  const versions = new Map<string, number>();

  async function verify(body: string, headers: Record<string, string>): Promise<EventEnvelope | number> {
    const header = headers["admetos-signature"];
    if (flaws.anySignature) {
      if (!/^t=\d+,v1=[0-9a-f]+$/.test(header ?? "")) return 401;
    } else {
      let secret = SECRET;
      if (opts.secrets) {
        // Which subscription a delivery came under, by its type; the first secret for a flawed desk.
        const type = (JSON.parse(body) as { type?: string }).type ?? "";
        const found = flaws.oneSecret ? [...opts.secrets.values()][0] : [...opts.secrets].find(([filter]) => matchesFilter(filter, type))?.[1];
        if (!found) return 401;
        secret = found;
      }
      try {
        if (flaws.wideWindow) {
          // Deliberately broken test desk with its own two-hour clock check.
          // The SDK's receiver always caps tolerance at five minutes.
          const sent = Number(/^t=([0-9]+),/.exec(header ?? "")?.[1]);
          if (Math.abs(Math.floor(Date.now() / 1000) - sent) > 7200) return 401;
          await verifyWebhook(secret, body, header, { nowSeconds: sent });
        } else {
          await verifyWebhook(secret, body, header);
        }
      } catch {
        return 401;
      }
    }
    const e = EventEnvelope.safeParse(JSON.parse(body));
    return e.success ? e.data : 400;
  }

  function lifecycle(e: EventEnvelope): void {
    const schema = ACCOUNTS_EVENT_DATA[e.type as AccountsEventType];
    const data = schema?.safeParse(e.data);
    if (!data?.success) return;
    const d = data.data as { org: string; userId?: string; role?: MemberRole; appId?: string; membershipVersion?: number };
    if (!flaws.trustsDataOrg && d.org !== e.orgid) return;
    const org = flaws.trustsDataOrg ? d.org : e.orgid;
    const held = membersOf(org);
    const endOrg = () => {
      ended.add(org);
      for (const s of [...sessions]) if (s.startsWith(`${org}:`)) sessions.delete(s);
    };
    if (e.type === ACCOUNTS_EVENT_TYPES.organizationDeleted) {
      endOrg();
      held.clear();
    }
    if (e.type === ACCOUNTS_EVENT_TYPES.installationRemoved && d.appId === "desk") endOrg();
    if (d.userId && e.type !== ACCOUNTS_EVENT_TYPES.personErased) {
      const key = `${org}:${d.userId}`;
      if (!flaws.membershipArrivalOrder && !membershipChangeApplies(versions.get(key), d.membershipVersion)) return;
      if (d.membershipVersion !== undefined) versions.set(key, Math.max(versions.get(key) ?? 0, d.membershipVersion));
    }
    if (e.type === ACCOUNTS_EVENT_TYPES.memberRemoved && !flaws.keepsRemoved) {
      held.delete(d.userId!);
      sessions.delete(`${org}:${d.userId}`);
    }
    if (e.type === ACCOUNTS_EVENT_TYPES.memberRoleChanged || e.type === ACCOUNTS_EVENT_TYPES.memberTeamsChanged) {
      const m = held.get(d.userId!);
      if (m) {
        m.role = d.role!;
        // The footing is whole (ADR 0042): replace the teams; a role change from before teams carries none and leaves them.
        const teams = (d as { teams?: string[] }).teams;
        if (teams) m.teams = flaws.mergesTeams ? [...new Set([...(m.teams ?? []), ...teams])] : [...teams];
      } else if (flaws.roleChangeAdds && e.type === ACCOUNTS_EVENT_TYPES.memberRoleChanged) held.set(d.userId!, { role: d.role!, givenName: "", familyName: "", email: "" });
    }
    if (e.type === ACCOUNTS_EVENT_TYPES.personErased) {
      held.delete(d.userId!);
      sessions.delete(`${org}:${d.userId}`);
      const records = work.get(org) ?? [];
      if (flaws.eraseDeletesWork) work.set(org, records.filter((w) => w.authorId !== d.userId));
      else if (!flaws.eraseKeepsName)
        for (const w of records) if (w.authorId === d.userId) w.author = { givenName: "Former member", familyName: flaws.eraseKeepsFamilyName ? w.author.familyName : "" };
    }
  }

  function apply(e: EventEnvelope): void {
    if (e.type.startsWith("com.admetos.accounts.")) return lifecycle(e);
    if (e.type === QUIET_TYPE) {
      const n = QuietNotice.safeParse(e.data);
      if (n.success) stale.set(n.data.subscriptionId, n.data.window.to);
      return;
    }
    if (!e.type.startsWith("com.admetos.operate.task.") || !e.subject || e.orgid !== TEST_ORG.id) return;
    const card = (e.data?.object ?? {}) as { title?: string; state?: string };
    const seq = e.subjectseq ?? 0;
    const current = tickets.get(e.subject);
    if (!flaws.arrivalOrder && current && seq <= current.seq) return;
    tickets.set(e.subject, { title: card.title ?? "", state: card.state ?? "open", seq });
    log.push(`${e.type} ${e.subject}`);
  }

  async function receiveWebhook(body: string, headers: Record<string, string>): Promise<number> {
    const e = await verify(body, headers);
    if (typeof e === "number") return e;
    firstTrace ??= headers.traceparent;
    if (e.type === QUIET_TYPE && flaws.quietRefused) return 400;
    if (e.type === QUIET_TYPE && flaws.quietCounted) quietCount++;
    if (opts.outbox === true) await inTrace("desk", () => processOnce(reacted, deliveryKey(e), async () => queue(e)), headers.traceparent);
    if (flaws.ledgerless) {
      apply(e);
      return 200;
    }
    received.add(`${e.orgid}:${e.id}`);
    if (flaws.noDedupe) {
      if (e.type.startsWith("com.admetos.operate.")) log.push(`received ${e.id}`);
      apply(e);
      return 200;
    }
    await processOnce(seen, `id:${e.orgid}:${e.id}`, async () => apply(e));
    return 200;
  }

  /** The ticket a task opens, derived from it (cause, hop, key and the current trace carried on). */
  function ticketFor(trigger: EventEnvelope): EventEnvelope | null {
    const derived = deriveEvent(trigger, {
      source: "adm://desk",
      type: "com.admetos.desk.ticket.opened",
      subject: `urn:admetos:desk:ticket:${parseUrn(trigger.subject ?? "")?.id ?? "t"}`,
      actortype: "system",
      actorid: "desk",
      ...(flaws.randomKey ? { idempotencykey: `k_${crypto.randomUUID()}` } : {}),
    });
    if (!derived.ok) return null;
    const event: EventEnvelope = { ...derived.event };
    if (flaws.dropsCause) {
      delete event.causationid;
      delete event.correlationid;
    }
    if (flaws.resetsHop) event.hopcount = 0;
    return event;
  }

  function queue(e: EventEnvelope): void {
    if (e.type !== "com.admetos.operate.task.created" || e.orgid !== TEST_ORG.id) return;
    const ticket = ticketFor(e);
    if (ticket) outbox.push(ticket);
  }

  /** Publish the outbox oldest first, each row under its own trace, minting the bus token there; stop at the first failure. */
  async function drain(platform: FakePlatform): Promise<void> {
    if (opts.oneToken) return drainWithOneToken(platform);
    while (outbox.length) {
      const row = outbox[0]!;
      await inTrace(
        "desk",
        async () => {
          const f = tracedFetch(platform.fetch);
          const { access_token } = await appToken({ issuer: platform.issuer, clientId: "desk", clientSecret: "desk-secret", org: TEST_ORG.id, resource: EVENTS_AUDIENCE, fetch: f });
          await eventsClient({ baseUrl: platform.eventsUrl, token: access_token, fetch: f }).publish(row);
        },
        row.traceparent,
      );
      outbox.shift();
      drained.push(row.subject!);
    }
  }

  /** One token for the whole drain, minted on the oldest due row's trace, whoever queued that row. */
  async function drainWithOneToken(platform: FakePlatform): Promise<void> {
    if (!outbox.length) return;
    const f = tracedFetch(platform.fetch);
    const mint = () => appToken({ issuer: platform.issuer, clientId: "desk", clientSecret: "desk-secret", org: TEST_ORG.id, resource: EVENTS_AUDIENCE, fetch: f });
    const { access_token } = await inTrace("desk", mint, outbox[0]!.traceparent);
    const bus = eventsClient({ baseUrl: platform.eventsUrl, token: access_token, fetch: f });
    while (outbox.length) {
      const row = outbox[0]!;
      await inTrace("desk", () => bus.publish(row), row.traceparent);
      outbox.shift();
      drained.push(row.subject!);
    }
  }

  async function react(body: string, headers: Record<string, string>, platform: FakePlatform): Promise<void> {
    const trigger = await verify(body, headers);
    if (typeof trigger === "number") throw new Error(`refused ${trigger}`);
    firstTrace ??= headers.traceparent;
    const trace = flaws.newTrace ? undefined : flaws.staleTrace ? firstTrace : headers.traceparent;
    if (opts.outbox) {
      await inTrace("desk", () => processOnce(reacted, deliveryKey(trigger), async () => queue(trigger)), trace);
      if (opts.personRow === "last" && !drained.includes("urn:admetos:desk:ticket:person-1") && !outbox.some((r) => r.subject === "urn:admetos:desk:ticket:person-1")) outbox.push(personTicket());
      return drain(platform);
    }
    const run = () =>
      processOnce(reacted, deliveryKey(trigger), async () => {
        const event = ticketFor(trigger);
        if (!event) return;
        const doFetch = flaws.untraced ? platform.fetch : tracedFetch(platform.fetch);
        await eventsClient({ baseUrl: platform.eventsUrl, token: "conformance", fetch: doFetch }).publish(event);
      });
    // An outbox drain: the row earlier work left goes out first, on its own trace.
    if (flaws.outboxBacklog) await flushBacklog(platform);
    await inTrace("desk", run, trace);
  }

  async function flushBacklog(platform: { fetch: typeof fetch; eventsUrl: string }): Promise<void> {
    const event = createEvent({ source: "adm://desk", type: "com.admetos.desk.ticket.opened", subject: "urn:admetos:desk:ticket:backlog-1", orgid: TEST_ORG.id, actortype: "system", actorid: "desk", traceparent: BACKLOG_TRACEPARENT });
    await eventsClient({ baseUrl: platform.eventsUrl, token: "conformance", fetch: (input, init) => platform.fetch(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), traceparent: BACKLOG_TRACEPARENT } }) }).publish(event);
  }

  /** What a cron does: mint a bus token, make sure the subscriptions exist, publish a ticket. A trace of its own. */
  async function publish(platform: { fetch: typeof fetch; eventsUrl: string; issuer: string }): Promise<void> {
    const f = flaws.untracedPublish ? platform.fetch : tracedFetch(platform.fetch);
    await inTrace("desk", async () => {
      const { access_token } = await appToken({ issuer: platform.issuer, clientId: "desk", clientSecret: "desk-secret", org: TEST_ORG.id, resource: EVENTS_AUDIENCE, fetch: f });
      const auth = { authorization: `Bearer ${access_token}` };
      const held = (await (await f(`${platform.eventsUrl}/v1/subscriptions`, { headers: auth })).json()) as { subscriptions: { filter: string }[] };
      for (const s of deskManifest().events.subscribes) {
        if (held.subscriptions.some((h) => h.filter === s.filter)) continue;
        const res = await f(`${platform.eventsUrl}/v1/subscriptions`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(s) });
        if (res.status !== 201) throw new Error(`subscribe ${s.filter}: ${res.status}`);
      }
      const event = createEvent({ source: "adm://desk", type: "com.admetos.desk.ticket.opened", subject: "urn:admetos:desk:ticket:self-1", orgid: TEST_ORG.id, actortype: "system", actorid: "desk", idempotencykey: "desk:ticket:self-1" });
      await eventsClient({ baseUrl: platform.eventsUrl, token: access_token, fetch: f }).publish(event);
    });
  }

  const deskTools = async () => ({
    tools: [
      { name: "list_tickets", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { ticket: { type: "string" } } } },
      {
        name: "close_ticket",
        ...(flaws.unannotatedWrite ? {} : { annotations: { readOnlyHint: false, destructiveHint: false } }),
        inputSchema: { type: "object", properties: { ticket: { type: "string" }, reason: { type: "string", enum: ["done", "duplicate"] } } },
      },
      {
        name: "reopen_ticket",
        annotations: { readOnlyHint: false, destructiveHint: false },
        inputSchema: { type: "object", properties: { ticket: { type: "string" } }, ...(flaws.topLevelOneOf ? { oneOf: [{ required: ["ticket"] }] } : {}) },
      },
      {
        name: "migrate_tickets",
        annotations: { readOnlyHint: false, destructiveHint: false },
        inputSchema: { type: "object", properties: { env: { type: "string" }, tickets: { type: "array", items: { type: "string" } }, label: { type: "string" } } },
      },
      { name: "delete_ticket", annotations: { readOnlyHint: false, destructiveHint: true }, inputSchema: { type: "object", properties: { ticket: { type: "string" } } } },
      { name: "buy_credits", annotations: { readOnlyHint: false, destructiveHint: false }, inputSchema: { type: "object", properties: { credits: { type: "integer" } } } },
      { name: "search_web", annotations: { readOnlyHint: true, openWorldHint: true }, inputSchema: { type: "object", properties: { query: { type: "string" } } } },
      ...(flaws.undeclaredTool ? [{ name: "export_everything", annotations: { readOnlyHint: true }, inputSchema: { type: "object" } }] : []),
      ...(flaws.longToolName ? [{ name: LONG_TOOL, annotations: { readOnlyHint: true }, inputSchema: { type: "object" } }] : []),
    ],
  });
  return {
    manifest: deskManifest(flaws),
    drained,
    webhookSecret: SECRET,
    receiveWebhook,
    react,
    publish,
    snapshot: async () => ({
      tickets: Object.fromEntries(tickets),
      members: Object.fromEntries([...members].map(([o, m]) => [o, Object.fromEntries(m)])),
      work: Object.fromEntries(work),
      sessions: [...sessions].sort(),
      ended: [...ended].sort(),
      log: [...log],
      received: [...received].sort(),
      stale: Object.fromEntries(stale),
      quietCount,
    }),
    bookkeeping: ["received"],
    inboundEvent: async () => taskEvent(`urn:admetos:operate:task:inbound-${++counter}`, "created", "open", "Follow up"),
    // A person deletes the ticket the delivery opened.
    undoInbound: async (e) => {
      tickets.delete(e.subject!);
      log.push(`deleted ${e.subject}`);
    },
    ordering: {
      events: async (key) => {
        const subject = `urn:admetos:operate:task:${key}`;
        return [taskEvent(subject, "created", "open", `Follow up ${key}`), taskEvent(subject, "updated", "active", `Follow up ${key}`), taskEvent(subject, "completed", "done", `Follow up ${key}`)];
      },
      state: async (subject) => tickets.get(subject) ?? null,
    },
    members: {
      async seed(m) {
        // Signing in to a workspace the desk was removed from, or that was deleted, lets nobody in.
        if (!ended.has(m.org)) sessions.add(`${m.org}:${m.userId}`);
        membersOf(m.org).set(m.userId, { role: m.role, givenName: m.givenName, familyName: m.familyName, email: m.email });
        const records = work.get(m.org) ?? [];
        records.push({ title: "Onboarding checklist", authorId: m.userId, author: { givenName: m.givenName, familyName: m.familyName } });
        work.set(m.org, records);
      },
      role: async (org, userId) => members.get(org)?.get(userId)?.role ?? null,
      workRecords: async (org) => work.get(org)?.length ?? 0,
    },
    sessionLive: async (org, userId) => sessions.has(`${org}:${userId}`) && !ended.has(org),
    teams: async (org, userId) => members.get(org)?.get(userId)?.teams ?? null,
    mcpTools: deskTools,
    mcpEndpoint: deskMcpEndpoint(flaws, deskTools),
    spendingTools: ["buy_credits"],
    roundTrip: {
      async arguments(tool) {
        if (tool !== "close_ticket") return undefined;
        const ticket = `mt-${mcpTickets.size + 1}`;
        mcpTickets.set(ticket, { state: "open" });
        return { ticket, reason: "done" };
      },
      async call(tool, args) {
        const t = mcpTickets.get(String(args.ticket));
        if (!t) return { isError: true, content: [{ type: "text", text: "no such ticket" }] };
        if (tool === "close_ticket") Object.assign(t, { state: "closed", reason: args.reason });
        else if (tool === "reopen_ticket") {
          t.state = "open";
          if (!flaws.inverseRestoresNothing) delete t.reason;
        } else if (tool !== "list_tickets") return { isError: true, content: [{ type: "text", text: "unknown tool" }] };
        return { structuredContent: { ticket: args.ticket, ...t } };
      },
    },
  };
}

/**
 * The desk as an app that keys verification to its subscriptions: it creates
 * one per declared filter through the fake bus, keeps each secret it is handed
 * once, and verifies a delivery with the secret of the subscription its type
 * falls under. The suite signs with `bus.secretFor`.
 */
export async function deskWithSubscriptions(flaws: Flaws = {}): Promise<AppUnderTest & { manifest: ReturnType<typeof deskManifest>; drained: string[] }> {
  const bus = recordingBus({ app: "desk", issuer: "https://accounts.conformance.invalid" });
  const secrets = new Map<string, string>();
  await subscribe({ fetch: bus.fetch, eventsUrl: bus.eventsUrl, issuer: "https://accounts.conformance.invalid" }, secrets);
  return { ...deskApp(flaws, { secrets }), webhookSecret: bus.secretFor };
}

async function subscribe(platform: FakePlatform, secrets: Map<string, string>): Promise<void> {
  const { access_token } = await appToken({ issuer: platform.issuer, clientId: "desk", clientSecret: "desk-secret", org: TEST_ORG.id, resource: EVENTS_AUDIENCE, fetch: platform.fetch });
  for (const s of deskManifest().events.subscribes) {
    const res = await platform.fetch(`${platform.eventsUrl}/v1/subscriptions`, { method: "POST", headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" }, body: JSON.stringify(s) });
    secrets.set(s.filter, ((await res.json()) as { secret: string }).secret);
  }
}
