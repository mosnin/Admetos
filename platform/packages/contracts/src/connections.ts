import { z } from "zod";
import { AgentId, Slug, UserId } from "./ids.js";
import type { Scope } from "./scopes.js";
import { ACCOUNTS_EVENT_TYPES, type AccountsEventType } from "./events.js";
import type { PolicyEffect, PolicyEnvironment, SensitiveArea, ToolCompensation, ToolObserve, ToolOutput, ToolPolicyDeclaration } from "./policy.js";
import { DEVELOPER_TOOLKITS } from "./devplatforms.js";

/**
 * Account-level connections (ADR 0035). A person or an org connects Gmail,
 * Slack, GitHub and the like once, in Admetos; every product and agent on
 * that account may then use the connection, as far as its grants allow and
 * under Govern's policy at the gateway. The provider (Composio first) is an
 * adapter behind the connections service; nothing here names it.
 */

/** The connections service's manifest id: its MCP tools federate as `connections_<tool>`, its events are `com.admetos.connections.*`. */
export const CONNECTIONS_APP = "connections";

/**
 * The connections service's product audience (RFC 8707 resource). A product
 * asks for it alone, with client credentials, like the billing audience; the
 * token carries only `CONNECTIONS_SCOPES`.
 */
export const CONNECTIONS_AUDIENCE = "urn:admetos:connections";

/** The scopes a product's token at `CONNECTIONS_AUDIENCE` may carry. */
export const CONNECTIONS_SCOPES = ["connections:read", "connections:use"] as const satisfies readonly Scope[];

/** Whether scopes an app requests need the connections audience. */
export function needsConnectionsAudience(scopes: readonly string[]): boolean {
  return scopes.some((s) => s === "connections:read" || s === "connections:use");
}

/**
 * Scopes only Accounts signs, on server-only tokens of its own (`app` =
 * `accounts`). They are not in `SCOPES`, so no manifest can request them and
 * no installation can grant them: `manage` is a person managing connections
 * in Accounts, `lifecycle` is Accounts telling the service who lost access.
 */
export const CONNECTIONS_MANAGE_SCOPE = "connections:manage";
export const CONNECTIONS_LIFECYCLE_SCOPE = "connections:lifecycle";
export const CONNECTIONS_INTERNAL_TOKEN_TTL_SECONDS = 300;

/** A connection's id: `con_` and 26 lowercase base32 characters. */
export const ConnectionId = z.string().regex(/^con_[0-9a-z]{26}$/);
export type ConnectionId = z.infer<typeof ConnectionId>;

export const CONNECTION_STATUSES = ["pending", "active", "failed", "revoked"] as const;
export const ConnectionStatus = z.enum(CONNECTION_STATUSES);
export type ConnectionStatus = z.infer<typeof ConnectionStatus>;

/** Who a connection belongs to: one person in the org, or the org itself. */
export const ConnectionOwner = z.discriminatedUnion("kind", [z.object({ kind: z.literal("person"), id: UserId }), z.object({ kind: z.literal("org") })]);
export type ConnectionOwner = z.infer<typeof ConnectionOwner>;

/**
 * Who else may use a connection. An org's connection may be granted to every
 * member, to one person, to one agent, or to one installed product. A
 * person's own connection may be granted only to a product or an agent: it
 * is never shared with other people.
 */
export const Grantee = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("members") }),
  z.object({ kind: z.literal("person"), id: UserId }),
  z.object({ kind: z.literal("agent"), id: AgentId }),
  z.object({ kind: z.literal("app"), id: Slug }),
]);
export type Grantee = z.infer<typeof Grantee>;

/**
 * The most grants one connection holds. The service refuses a grant past it
 * (409 too_many_grants), and every list of a connection's grants or granted
 * products, in a view or an event, is bounded by this same number.
 */
export const CONNECTION_GRANT_CAP = 100;

export function granteeKey(g: Grantee): string {
  return g.kind === "members" ? "members" : `${g.kind}:${g.id}`;
}

export function parseGranteeKey(key: string): Grantee | undefined {
  if (key === "members") return { kind: "members" };
  const i = key.indexOf(":");
  if (i < 0) return undefined;
  const parsed = Grantee.safeParse({ kind: key.slice(0, i), id: key.slice(i + 1) });
  return parsed.success ? parsed.data : undefined;
}

/**
 * A connection as the Connections page in Accounts shows it to the person at it, as JSON for the Admetos
 * app's Worker (`GET /v1/orgs/:org/connections`, accounts audience; ADR 0035, 0051). The same rows,
 * names included: `owner` is the viewer's own, the workspace's, or (seen by an owner or admin) a member's.
 */
export const PersonConnection = z.object({
  id: ConnectionId,
  toolkit: z.string(),
  name: z.string(),
  account: z.string().optional(),
  owner: z.enum(["me", "workspace", "member"]),
  ownerName: z.string(),
  /** Linked directly with the platform (GitHub, Vercel, Cloudflare), not through the provider. */
  direct: z.boolean(),
  status: ConnectionStatus,
  createdAt: z.number(),
  /** The viewer may disconnect it and change who uses it. */
  manageable: z.boolean(),
  grants: z.array(z.object({ grantee: Grantee, name: z.string() })).max(CONNECTION_GRANT_CAP),
});
export type PersonConnection = z.infer<typeof PersonConnection>;
export const PersonConnections = z.object({ connections: z.array(PersonConnection) });
export type PersonConnections = z.infer<typeof PersonConnections>;

/** Whether a grantee may be given a connection with this owner. */
export function grantAllowed(owner: ConnectionOwner, g: Grantee): boolean {
  return owner.kind === "org" || g.kind === "app" || g.kind === "agent";
}

/** The actor a product names when it calls on someone's behalf. */
export const ConnectionActor = z.discriminatedUnion("kind", [z.object({ kind: z.literal("person"), id: UserId }), z.object({ kind: z.literal("agent"), id: AgentId })]);
export type ConnectionActor = z.infer<typeof ConnectionActor>;

/**
 * Who is asking to use a connection: a person or an agent through the MCP
 * gateway (their own token), or an installed product with its machine token,
 * optionally naming the person or agent it acts for.
 */
export type ConnectionPrincipal =
  | { kind: "person"; id: string }
  | { kind: "agent"; id: string }
  | { kind: "app"; id: string; actor?: ConnectionActor };

export interface UsableConnection {
  owner: ConnectionOwner;
  status: ConnectionStatus;
  grants: readonly Grantee[];
}

/**
 * The one usage rule. Only an active connection is usable.
 * - A person uses their own connection, and an org connection granted to every member or to them.
 * - An agent uses only a connection granted to it by id.
 * - A product uses a connection granted to it. A person's connection is used
 *   only on that person's behalf: the product must name them as the actor.
 */
export function mayUse(c: UsableConnection, p: ConnectionPrincipal): boolean {
  if (c.status !== "active") return false;
  const granted = (g: Grantee) => c.grants.some((x) => granteeKey(x) === granteeKey(g));
  switch (p.kind) {
    case "person":
      if (c.owner.kind === "person") return c.owner.id === p.id;
      return granted({ kind: "members" }) || c.grants.some((g) => g.kind === "person" && g.id === p.id);
    case "agent":
      return c.grants.some((g) => g.kind === "agent" && g.id === p.id);
    case "app":
      if (!c.grants.some((g) => g.kind === "app" && g.id === p.id)) return false;
      if (c.owner.kind === "org") return true;
      return p.actor?.kind === "person" && p.actor.id === c.owner.id;
  }
}

// ---- the catalog -------------------------------------------------------------

/** A toolkit is connected by a person or an org (`connect`), or run on the provider's own account and paid from the wallet (`instant`). */
export const TOOLKIT_KINDS = ["connect", "instant"] as const;
export type ToolkitKind = (typeof TOOLKIT_KINDS)[number];

export interface CatalogTool {
  /** The tool's name at the gateway, under `connections_`: the provider's slug in lowercase. */
  name: string;
  description: string;
  effect: PolicyEffect;
  irreversible?: boolean;
  output: ToolOutput;
  compensation?: ToolCompensation;
  /** How the record a call wrote is read back before it is taken back (ADR 0032 decision 5). */
  observe?: ToolObserve;
  /** Instant only: the most a call may cost, in credits (1 credit = $0.001). The wallet holds this much before the call. */
  maxCredits?: number;
  /** Direct toolkits: the input schema is ours, so the declaration can read its arguments (ADR 0045). */
  inputSchema?: Record<string, unknown>;
  /** The deployed runtime the tool acts on, fixed or read from an argument. Only developer platforms have one. */
  environment?: PolicyEnvironment | { argument: string };
  areas?: SensitiveArea[];
}

export interface CatalogToolkit {
  /** The provider's toolkit slug, lowercase. A tool's provider slug starts with it in capitals and an underscore. */
  slug: string;
  name: string;
  kind: ToolkitKind;
  /** `direct`: a first-party connector, not the provider adapter (ADR 0045). New connections go there; old ones keep their provider. */
  via?: "direct";
  tools: readonly CatalogTool[];
}

const read = (name: string, description: string, output: ToolOutput = "untrusted"): CatalogTool => ({ name, description, effect: "read", output });
const write = (name: string, description: string, compensation: ToolCompensation = "manual"): CatalogTool => ({ name, description, effect: "write", output: "untrusted", compensation });
const external = (name: string, description: string): CatalogTool => ({ name, description, effect: "external", output: "untrusted", compensation: "none" });
const destructive = (name: string, description: string): CatalogTool => ({ name, description, effect: "destructive", output: "untrusted", compensation: "none" });
const paid = (name: string, description: string, maxCredits: number): CatalogTool => ({ name, description, effect: "external", areas: ["billing"], compensation: "none", output: "untrusted", maxCredits });

/**
 * How a Gmail trash or untrash is read back before it is taken back (ADR 0032
 * decision 5): the message, by id. Both calls answer the message as it was
 * left and change nothing but its labels, so its labels are the field they
 * wrote. Any later change to them (read, archived, labelled, trashed or
 * untrashed again) counts as changed, which refuses the undo rather than risk
 * undoing someone's later work. A message that is gone, or a result without
 * labels, also refuses it.
 */
const GMAIL_LABELS_LEFT: ToolObserve = {
  tool: "gmail_fetch_message_by_message_id",
  arguments: { message_id: "/arguments/message_id" },
  fields: { "/result/data/labelIds": "/result/data/labelIds" },
};

/**
 * The curated catalog: the toolkits Admetos offers and the tools the gateway
 * exposes for each, with their policy facts. A product may call any tool of a
 * catalog toolkit through the product API (its own policy governs it, ADR
 * 0025); agents and MCP clients get exactly these, declared in the
 * connections manifest. Only the developer platforms (ADR 0045) act on a
 * deployed runtime, so only their declarations name an environment.
 */
export const CONNECTIONS_CATALOG: readonly CatalogToolkit[] = [
  {
    slug: "gmail",
    name: "Gmail",
    kind: "connect",
    tools: [
      read("gmail_fetch_emails", "List and read messages in the mailbox."),
      read("gmail_list_threads", "List threads in the mailbox."),
      read("gmail_fetch_message_by_message_id", "Read one message by its id."),
      write("gmail_create_email_draft", "Create a draft without sending it."),
      external("gmail_send_email", "Send an email."),
      external("gmail_reply_to_thread", "Reply to a thread."),
      {
        ...write("gmail_move_to_trash", "Move a message to the trash."),
        compensation: { tool: "gmail_untrash_message", arguments: { message_id: "/arguments/message_id" } },
        observe: GMAIL_LABELS_LEFT,
      },
      {
        ...write("gmail_untrash_message", "Take a message out of the trash."),
        compensation: { tool: "gmail_move_to_trash", arguments: { message_id: "/arguments/message_id" } },
        observe: GMAIL_LABELS_LEFT,
      },
    ],
  },
  {
    slug: "googlecalendar",
    name: "Google Calendar",
    kind: "connect",
    tools: [
      read("googlecalendar_events_list", "List events on a calendar."),
      read("googlecalendar_find_free_slots", "Find free time across calendars.", "trusted"),
      external("googlecalendar_create_event", "Create an event and invite its attendees."),
      destructive("googlecalendar_delete_event", "Delete an event."),
    ],
  },
  {
    slug: "googledrive",
    name: "Google Drive",
    kind: "connect",
    tools: [read("googledrive_find_file", "Find files by name or query."), write("googledrive_create_folder", "Create a folder.")],
  },
  {
    slug: "googledocs",
    name: "Google Docs",
    kind: "connect",
    tools: [read("googledocs_get_document_by_id", "Read a document."), write("googledocs_create_document", "Create a document.")],
  },
  {
    slug: "googlesheets",
    name: "Google Sheets",
    kind: "connect",
    tools: [read("googlesheets_batch_get", "Read ranges of a spreadsheet."), write("googlesheets_batch_update", "Write values into a spreadsheet.")],
  },
  {
    slug: "notion",
    name: "Notion",
    kind: "connect",
    tools: [read("notion_search_notion_page", "Search pages."), write("notion_create_notion_page", "Create a page.")],
  },
  {
    slug: "linear",
    name: "Linear",
    kind: "connect",
    tools: [read("linear_list_linear_issues", "List issues."), write("linear_create_linear_issue", "Create an issue.")],
  },
  {
    slug: "jira",
    name: "Jira",
    kind: "connect",
    tools: [read("jira_search_for_issues_using_jql_get", "Search issues with JQL."), write("jira_create_issue", "Create an issue.")],
  },
  {
    slug: "slack",
    name: "Slack",
    kind: "connect",
    tools: [read("slack_fetch_conversation_history", "Read a channel's messages."), external("slack_send_message", "Post a message to a channel or person.")],
  },
  {
    slug: "hubspot",
    name: "HubSpot",
    kind: "connect",
    tools: [read("hubspot_list_contacts", "List contacts."), write("hubspot_create_contact", "Create a contact.")],
  },
  {
    slug: "salesforce",
    name: "Salesforce",
    kind: "connect",
    tools: [read("salesforce_run_soql_query", "Run a SOQL query."), write("salesforce_create_lead", "Create a lead.")],
  },
  // Ad accounts: products drive these through the product API under their own approvals; the gateway exposes reads only.
  { slug: "googleads", name: "Google Ads", kind: "connect", tools: [read("googleads_get_campaign_by_name", "Read a campaign.", "trusted")] },
  { slug: "metaads", name: "Meta Ads", kind: "connect", tools: [read("metaads_get_insights", "Read ad insights.", "trusted")] },
  // Developer platforms, connected directly (ADR 0045).
  ...DEVELOPER_TOOLKITS,
  // Instant: run on the provider's account, paid from the workspace wallet, public data only.
  { slug: "exa", name: "Exa", kind: "instant", tools: [paid("exa_search", "Search the web.", 50)] },
  { slug: "firecrawl", name: "Firecrawl", kind: "instant", tools: [paid("firecrawl_scrape", "Fetch a web page as text.", 50), paid("firecrawl_search", "Search the web and fetch results.", 100)] },
  { slug: "tavily", name: "Tavily", kind: "instant", tools: [paid("tavily_search", "Search the web.", 50)] },
];

/** The catalog toolkit a tool belongs to, by its provider slug or its gateway name (the longest toolkit prefix wins). */
export function toolkitOf(tool: string): CatalogToolkit | undefined {
  const lower = tool.toLowerCase();
  let best: CatalogToolkit | undefined;
  for (const t of CONNECTIONS_CATALOG) {
    if (lower.startsWith(`${t.slug}_`) && (!best || t.slug.length > best.slug.length)) best = t;
  }
  return best;
}

export function catalogToolkit(slug: string): CatalogToolkit | undefined {
  return CONNECTIONS_CATALOG.find((t) => t.slug === slug);
}

/** A gateway tool and its toolkit, by gateway name. */
export function catalogTool(name: string): { toolkit: CatalogToolkit; tool: CatalogTool } | undefined {
  const toolkit = toolkitOf(name);
  const tool = toolkit?.tools.find((t) => t.name === name);
  return toolkit && tool ? { toolkit, tool } : undefined;
}

/** The provider's slug for a tool: its name in capitals. */
export function providerToolSlug(name: string): string {
  return name.toUpperCase();
}

/** The policy declarations of every gateway tool, for the connections manifest's `mcp.tools`. */
export function connectionsToolDeclarations(): ToolPolicyDeclaration[] {
  return CONNECTIONS_CATALOG.flatMap((k) =>
    k.tools.map((t): ToolPolicyDeclaration => ({
      name: t.name,
      access: { scopes: ["connections:use"], principals: ["agent", "person"] },
      effect: t.effect,
      ...(t.irreversible ? { irreversible: true } : {}),
      ...(t.areas?.length ? { areas: [...t.areas] } : {}),
      ...(t.environment !== undefined ? { environment: t.environment } : {}),
      ...(t.compensation !== undefined ? { compensation: t.compensation } : {}),
      ...(t.observe !== undefined ? { observe: t.observe } : {}),
      output: t.output,
    })),
  );
}

// ---- the product API -----------------------------------------------------------

/** A tool slug as a product names it: the provider's slug or the gateway name. */
export const ToolSlug = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{1,127}$/);

export const ExecuteRequest = z.object({
  tool: ToolSlug,
  arguments: z.record(z.string(), z.unknown()).default({}),
  /** Who the product acts for. Required to use a person's own connection; recorded on the receipt either way. */
  actor: ConnectionActor.optional(),
  /** A specific connection; otherwise the service picks one the caller may use. */
  connection: ConnectionId.optional(),
});
export type ExecuteRequest = z.infer<typeof ExecuteRequest>;

/** Why a call did not run, or failed. A closed set a product can branch on; provider text never reaches a client. */
export const EXECUTE_ERRORS = [
  "unknown_tool",
  "not_connected",
  "not_permitted",
  "instant_off",
  "wallet_unavailable",
  "payment_required",
  "invalid_arguments",
  "provider_error",
  "provider_unavailable",
  /** The record no longer had the version tag the call was conditional on; nothing ran (ADR 0032). */
  "precondition_failed",
] as const;
export type ExecuteErrorCode = (typeof EXECUTE_ERRORS)[number];

export interface ExecuteResult {
  ok: boolean;
  data?: unknown;
  error?: { code: ExecuteErrorCode; message: string };
  /** The receipt's id: one row per call, arguments never kept. */
  receipt: string;
  source?: "connection" | "instant";
  connection?: string;
  /** Instant only: credits charged to the wallet. */
  credits?: number;
  traceId?: string;
  /** A direct connector's read: the record's strong version tag, when the platform answered one. */
  etag?: string;
}

/** A toolkit as a caller sees it: whether it can use it now. */
export interface ToolkitStatus {
  slug: string;
  name: string;
  kind: ToolkitKind;
  /** A connection the caller may use exists (connect), or Instant is on for the org (instant). */
  usable: boolean;
}

/** A provider tool's description, as products list them for their own agents. */
export interface ToolSchema {
  slug: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

// ---- events -------------------------------------------------------------------

/** What the service publishes. Payloads are ids, toolkit and tool names, never arguments or results. */
export const CONNECTIONS_EVENT_TYPES = {
  connected: "com.admetos.connections.connection.connected",
  disconnected: "com.admetos.connections.connection.disconnected",
  called: "com.admetos.connections.tool.called",
  /** A person's Slack link changed which channels may become knowledge, or which of them its owner can read (ADR 0069). Ids only. */
  channelsChanged: "com.admetos.connections.connection.channels_changed",
} as const;

/** The URN of a connections record, the `subject` of its events. */
export function connectionsUrn(kind: "connection" | "call", id: string): string {
  return `urn:admetos:${CONNECTIONS_APP}:${kind}:${id}`;
}

// ---- lifecycle ------------------------------------------------------------------

/** The Accounts events the service acts on (ADR 0020). */
export const CONNECTIONS_LIFECYCLE_TYPES = [
  ACCOUNTS_EVENT_TYPES.memberRemoved,
  ACCOUNTS_EVENT_TYPES.personErased,
  ACCOUNTS_EVENT_TYPES.organizationDeleted,
  ACCOUNTS_EVENT_TYPES.installationRemoved,
  ACCOUNTS_EVENT_TYPES.agentRevoked,
] as const satisfies readonly AccountsEventType[];

export type LifecycleEffect =
  /** Revoke the person's own connections in the org and drop every grant to them; `erase` also forgets who made the org's. */
  | { kind: "person"; org: string; userId: string; erase: boolean }
  /** Revoke every connection in the org and turn Instant off. */
  | { kind: "org"; org: string }
  /** Drop every grant to the agent in the org. */
  | { kind: "agent"; org: string; agentId: string }
  /** Drop every grant to the product in the org. */
  | { kind: "app"; org: string; appId: string };

/** What an Accounts lifecycle event means here. Undefined: nothing to do. */
export function lifecycleEffect(type: string, data: Record<string, unknown>): LifecycleEffect | undefined {
  const org = typeof data.org === "string" ? data.org : undefined;
  if (!org) return undefined;
  const str = (k: string) => (typeof data[k] === "string" ? (data[k] as string) : undefined);
  switch (type) {
    case ACCOUNTS_EVENT_TYPES.memberRemoved:
    case ACCOUNTS_EVENT_TYPES.personErased: {
      const userId = str("userId");
      return userId ? { kind: "person", org, userId, erase: type === ACCOUNTS_EVENT_TYPES.personErased } : undefined;
    }
    case ACCOUNTS_EVENT_TYPES.organizationDeleted:
      return { kind: "org", org };
    case ACCOUNTS_EVENT_TYPES.installationRemoved: {
      const appId = str("appId");
      if (!appId) return undefined;
      return appId === CONNECTIONS_APP ? { kind: "org", org } : { kind: "app", org, appId };
    }
    case ACCOUNTS_EVENT_TYPES.agentRevoked: {
      const agentId = str("agentId");
      return agentId ? { kind: "agent", org, agentId } : undefined;
    }
  }
  return undefined;
}

/** A lifecycle delivery from Accounts: the envelopes its outbox published, as they were published. */
export const LifecycleDelivery = z.object({
  events: z
    .array(z.object({ id: z.string().min(8).max(128), type: z.string().max(200), orgid: z.string().min(1).max(128), data: z.record(z.string(), z.unknown()).optional() }))
    .min(1)
    .max(100),
});
export type LifecycleDelivery = z.infer<typeof LifecycleDelivery>;

// ---- the provider port ------------------------------------------------------------

/**
 * What a provider adapter does, and all the service asks of it. Composio is
 * the first adapter (apps/connections/src/composio.ts); the conformance suite
 * (`@admetos/conformance`) holds any adapter to the same behaviour offline.
 */
export interface ConnectionsProvider {
  /** Short and stable, stored on each connection: `composio`, `fake`. */
  readonly name: string;
  /** Start connecting a toolkit for a provider user: where to send the person, and the account it creates. */
  startLink(input: { userId: string; toolkit: string; callbackUrl: string }, signal?: AbortSignal): Promise<ProviderLink>;
  /** An account's state, without any credential material. Undefined: the provider has no such account. */
  account(accountId: string, signal?: AbortSignal): Promise<ProviderAccount | undefined>;
  /** Revoke and delete an account at the provider. Idempotent: an account already gone is not an error. */
  remove(accountId: string, signal?: AbortSignal): Promise<void>;
  /** Run one tool. Never throws for a tool failure: it answers with a closed error code. */
  execute(input: ProviderExecuteInput, signal?: AbortSignal): Promise<ProviderExecution>;
  /** The tools of a toolkit, with input schemas. */
  listTools(toolkit: string, signal?: AbortSignal): Promise<ToolSchema[]>;
}

export interface ProviderLink {
  /** An https URL at the provider where the person signs in to the app. */
  redirectUrl: string;
  accountId: string;
}

export interface ProviderAccount {
  id: string;
  toolkit: string;
  status: ConnectionStatus;
}

export interface ProviderExecuteInput {
  /** The provider's tool slug (capitals). */
  tool: string;
  arguments: Record<string, unknown>;
  /** The provider user the account belongs to (`adm:<org>:<user>` or `adm:<org>:org`). */
  userId: string;
  /** A connected account by id, or the provider's own Instant account for a toolkit. */
  account: { kind: "connected"; id: string } | { kind: "instant"; toolkit: string };
}

export interface ProviderExecution {
  ok: boolean;
  data?: unknown;
  error?: "invalid_arguments" | "not_connected" | "payment_required" | "provider_error" | "provider_unavailable" | "precondition_failed";
  /** A direct connector's read: the record's strong version tag (`ETag`), when the platform answered one. */
  etag?: string;
  /** Instant only: what the provider charged, in micro-dollars, when it says. */
  chargeMicros?: number;
}
