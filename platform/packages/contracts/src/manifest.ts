import { z } from "zod";
import { Slug } from "./ids.js";
import { PERSON_SCOPES, Scope } from "./scopes.js";
import { EVENT_TYPE_PATTERN, TypeFilter, matchesFilter } from "./events.js";
import { QUIET_TYPE, QuietWatch } from "./quiet.js";
import { McpDestination, MCP_GATEWAY_APP, MCP_STATELESS_VERSION } from "./mcp.js";
import { mcpReadRow } from "./mcp-read-list.js";
import { BILLING_APP } from "./billing.js";
import { CARDS_APP } from "./cards.js";
import { AGENT_LAYER_APP } from "./agents.js";
import { CONNECTIONS_APP } from "./connections.js";
import { MESSAGING_APP } from "./messaging.js";
import { RESEARCH_APP } from "./research.js";
import { DRIVE_APP } from "./drive.js";
import { ObjectDeclaration } from "./objects.js";
import { ToolPolicyDeclaration, toolDeclarationProblems } from "./policy.js";

/**
 * Every web URL a manifest declares is https: redirects, logout, webhook
 * endpoints, MCP. A local build signs in through `auth.native` loopback
 * redirects instead, and an http event endpoint would ask the bus to deliver
 * to whatever answers on its own loopback.
 */
/** A media type, or a family of them as `type/*`. */
const MediaTypePattern = z.string().regex(/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/(\*|[a-z0-9][a-z0-9!#$&^_.+-]{0,126})$/);

/** Whether an `opens` entry takes a file of this media type. */
export function opensMediaType(types: readonly string[], mediaType: string): boolean {
  const t = mediaType.split(";")[0]!.trim().toLowerCase();
  return types.some((p) => (p.endsWith("/*") ? t.startsWith(p.slice(0, -1)) : p === t));
}

/** The page that opens a file: the template with the file's URN put in. */
export function openerUrl(template: string, urn: string): string {
  return template.replace("{urn}", encodeURIComponent(urn));
}

const HttpsUrl = z
  .string()
  .url()
  .refine((u) => new URL(u).protocol === "https:", "must be https");

/**
 * RFC 8252 loopback redirect for a native app or CLI: http on an IP literal,
 * registered without a port. Any port the app binds at runtime then matches.
 */
const LoopbackRedirectUri = z
  .string()
  .url()
  .refine((u) => {
    const url = new URL(u);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "[::1]") && !url.port && !url.hash && !url.username;
  }, "must be http://127.0.0.1/<path> or http://[::1]/<path>, without a port");

/**
 * admetos.app.json — the one file an app ships to join the ecosystem.
 * Served at /.well-known/admetos-app.json and submitted to the store.
 * It declares; Admetos grants. Nothing here is authority until an org admin
 * installs the app and approves the scopes.
 */
export const AppManifest = z.object({
  $schema: z.string().optional(),
  manifestVersion: z.literal(1),
  id: Slug,
  name: z.string().min(1).max(60),
  description: z.string().min(1).max(280),
  homepage: HttpsUrl,
  publisher: z.object({
    name: z.string().min(1).max(100),
    url: HttpsUrl,
    /** first-party apps are published by Admetos itself */
    firstParty: z.boolean().default(false),
  }),
  auth: z.object({
    redirectUris: z.array(HttpsUrl).min(1).max(10),
    postLogoutRedirectUris: z.array(HttpsUrl).max(10).default([]),
    backchannelLogoutUri: HttpsUrl.optional(),
    scopes: z.array(Scope).min(1).refine((s) => s.includes("openid"), "openid is required"),
    /**
     * A public client for the app's CLI, desktop app or agents: PKCE with
     * loopback redirects, and the device authorization grant (RFC 8628) for
     * anything that cannot receive a redirect. Same scopes and audience.
     */
    native: z.object({ redirectUris: z.array(LoopbackRedirectUri).min(1).max(10) }).optional(),
    /**
     * Agent tokens this app accepts (ADR 0011): the scopes an agent Govern
     * verified may hold here, from `scopes` and never a person's. Absent: the
     * app accepts no agent tokens, and Accounts mints none for it.
     */
    agents: z.object({ scopes: z.array(Scope).min(1) }).optional(),
  }),
  events: z
    .object({
      publishes: z
        .array(z.object({ type: z.string().regex(EVENT_TYPE_PATTERN), description: z.string().max(200).optional(), schema: HttpsUrl.optional() }))
        .max(200)
        .default([]),
      /** `quiet` (ADR 0039): the bus publishes `com.admetos.events.subscription.quiet` when nothing this subscription receives arrives for `after_seconds`. */
      subscribes: z.array(z.object({ filter: TypeFilter, endpoint: HttpsUrl, quiet: QuietWatch.optional() })).max(50).default([]),
    })
    .default({ publishes: [], subscribes: [] }),
  /**
   * The app's Streamable HTTP MCP endpoint. The org's gateway (ADR 0012)
   * federates its tools under `<id>_<tool>`, calling it with an Admetos access
   * token for this app's audience: a person's, or an agent's when the app
   * declares `auth.agents`.
   */
  mcp: z
    .object({
      url: McpDestination,
      /** Omit for initialize-based products. A pinned stateless product
       * receives a single self-contained POST per page or call. */
      protocolVersion: z.literal(MCP_STATELESS_VERSION).optional(),
      /**
       * What each tool does, for the policy plane (ADR 0025): its effect, the
       * areas it touches, the environment and record it acts on. The gateway
       * trusts this and never the caller. A tool left out is treated as
       * destructive and irreversible, so an agent cannot call it without sign-off.
       */
      tools: z.array(ToolPolicyDeclaration).max(500).default([]),
    })
    .optional(),
  /**
   * The app's nouns in the shared model (objects.ts): each kind it owns, the
   * universal kind it is, and where a person opens one. Declaring a kind is
   * what lets every other app link to, show and open this app's records.
   */
  objects: z
    .array(ObjectDeclaration)
    .max(50)
    .default([])
    .refine((o) => new Set(o.map((d) => d.kind)).size === o.length, "each kind once"),
  /**
   * Files this app can open (ADR 0053 decision 25): "Open with" in Drive. `types` are media types, or a
   * family as `text/*`; `url` holds `{urn}` once, where the Drive file's URN goes, on one of the app's own
   * hosts. Opening one tells the app only the URN: it reads the file through Drive, as the person.
   */
  opens: z
    .array(
      z.object({
        label: z.string().min(1).max(40),
        types: z.array(MediaTypePattern).min(1).max(20),
        url: HttpsUrl.refine((u) => u.split("{urn}").length === 2, "must hold {urn} once"),
      }),
    )
    .max(10)
    .default([]),
  /** Universal links: URLs this app can open in place, ecosystem-wide. */
  links: z.array(z.object({ pattern: z.string().max(200), description: z.string().max(200).optional() })).max(50).default([]),
  onboarding: z.object({ intentUrl: HttpsUrl }).optional(),
  categories: z.array(z.string().max(40)).max(5).default([]),
});
export type AppManifest = z.infer<typeof AppManifest>;

export const MANIFEST_WELL_KNOWN_PATH = "/.well-known/admetos-app.json";

/**
 * App ids that name a platform service. An app id becomes an audience
 * (`urn:admetos:app:<id>`), an event namespace (`com.admetos.<id>.*`) and a
 * tool prefix at the gateway, so none of these may belong to an app.
 *
 * This is the one list: the manifest check, the operator's review page and
 * registration all read it through `isReservedAppId`. A new platform service
 * adds its id here, and to `FIRST_PARTY_SERVICE_IDS` too when it registers a
 * first-party client of its own.
 */
export const RESERVED_APP_IDS = ["accounts", "admetos", "agents", "billing", "console", "edge", "events", "mcp", "research", "connections", "cards", "messaging", "drive", "collab"] as const;

/**
 * Reserved ids that a first-party manifest may still register, because the
 * service holds a client of its own: the gateway (`MCP_GATEWAY_APP`), billing
 * (`BILLING_APP`), the agent layer (`AGENT_LAYER_APP`, ADR 0027), research
 * (`RESEARCH_APP`, ADR 0033), connections (`CONNECTIONS_APP`, ADR 0035), the
 * card vault (`CARDS_APP`, ADR 0036), messaging (`MESSAGING_APP`, ADR 0037), Drive (`DRIVE_APP`,
 * ADR 0053), Collab (`COLLAB_APP`, ADR 0082) and the Admetos app (`WEB_APP`, ADR 0050).
 * Collab's product exchange audience remains separate from its REST audience.
 * Every one of them is also in `RESERVED_APP_IDS`.
 */
/** The Admetos app (ADR 0050): the platform's own web client, first-party, never a third party's id. */
export const WEB_APP = "admetos";
export const COLLAB_APP = "collab";

export const FIRST_PARTY_SERVICE_IDS: readonly (typeof RESERVED_APP_IDS)[number][] = [MCP_GATEWAY_APP, BILLING_APP, AGENT_LAYER_APP, RESEARCH_APP, CONNECTIONS_APP, CARDS_APP, MESSAGING_APP, DRIVE_APP, COLLAB_APP, WEB_APP] as const;

export function isReservedAppId(id: string, firstParty: boolean): boolean {
  if (firstParty && (FIRST_PARTY_SERVICE_IDS as readonly string[]).includes(id)) return false;
  return (RESERVED_APP_IDS as readonly string[]).includes(id);
}

/** Validation beyond the schema. Event types a manifest publishes must sit in the app's own namespace. */
export function manifestProblems(m: AppManifest): string[] {
  const problems: string[] = [];
  if (isReservedAppId(m.id, m.publisher.firstParty)) problems.push(`id: ${m.id} is reserved for the platform`);
  for (const p of m.events.publishes) {
    if (!p.type.startsWith(`com.admetos.${m.id}.`)) problems.push(`publishes ${p.type} outside com.admetos.${m.id}.*`);
  }
  if (m.events.publishes.length && !m.auth.scopes.includes("events:publish")) problems.push("publishes events without events:publish scope");
  if (m.events.subscribes.length && !m.auth.scopes.includes("events:subscribe")) problems.push("subscribes to events without events:subscribe scope");
  // A quiet notice is an ordinary event in the org (ADR 0039): it reaches the app only through a subscription that receives it.
  if (m.events.subscribes.some((s) => s.quiet) && !m.events.subscribes.some((s) => matchesFilter(s.filter, QUIET_TYPE))) {
    problems.push(`events.subscribes: a quiet watch needs a subscription that receives ${QUIET_TYPE}`);
  }
  for (const s of m.auth.agents?.scopes ?? []) {
    if ((PERSON_SCOPES as readonly string[]).includes(s)) problems.push(`agents.scopes: ${s} belongs to a person`);
    else if (!m.auth.scopes.includes(s)) problems.push(`agents.scopes: ${s} is not in auth.scopes`);
  }
  // The gateway's downstream token carries only scopes an installation granted, so it needs at least one.
  if (m.mcp && !m.auth.scopes.some((s) => !(PERSON_SCOPES as readonly string[]).includes(s))) {
    problems.push("mcp needs a scope an installation can grant; the gateway's token would carry none");
  }
  const toolNames = (m.mcp?.tools ?? []).map((t) => t.name);
  if (new Set(toolNames).size !== toolNames.length) problems.push("mcp.tools: each tool once");
  problems.push(...toolDeclarationProblems(m.mcp?.tools ?? []));
  if (m.mcp?.tools.some(t => t.readTicket) &&
      (m.mcp.protocolVersion !== MCP_STATELESS_VERSION || m.mcp.tools.some(t => !t.access))) {
    problems.push("mcp.tools: read tickets require a stateless product with access on every tool");
  }
  for (const t of m.mcp?.tools ?? []) {
    if (!t.access) continue;
    if (t.readTicket && t.access.principals.some(p => !mcpReadRow(m.id, t, p))) {
      problems.push(`mcp.tools.${t.name}.readTicket: use a name and scopes eligible for selected reads`);
    }
    if (!t.access.principals.length) problems.push(`mcp.tools.${t.name}: provide a principal`);
    for (const scope of t.access.scopes) {
      if ((PERSON_SCOPES as readonly string[]).includes(scope) || !m.auth.scopes.includes(scope)) {
        problems.push(`mcp.tools.${t.name}: ${scope} must be an installation scope`);
      }
      if (t.access.principals.includes("agent") && !m.auth.agents?.scopes.includes(scope)) {
        problems.push(`mcp.tools.${t.name}: agents need ${scope} in auth.agents.scopes`);
      }
    }
  }
  // A claim's URN is urn:admetos:<app>:claim:<id> (ADR 0030), so the claim kind is the noun claim and nothing else is.
  for (const o of m.objects) {
    if ((o.is === "claim") !== (o.kind === "claim")) problems.push(`objects.${o.kind}: the noun claim is a claim, and only it`);
  }
  const claims = m.events.publishes.filter((p) => /\.claim\.(made|graded)$/.test(p.type));
  if (claims.length && !m.objects.some((o) => o.kind === "claim")) problems.push(`publishes ${claims.map((p) => p.type).join(", ")} without declaring the object kind claim`);
  // An object URL opens under this app's name, so it must be on a host the app already answers on.
  const hosts = new Set([m.homepage, ...m.auth.redirectUris].map((u) => new URL(u).host));
  for (const o of m.objects) {
    if (!hosts.has(new URL(o.url.replace("{id}", "x")).host)) problems.push(`objects.${o.kind}: url host is not the homepage or a redirect host`);
  }
  if (m.auth.backchannelLogoutUri) {
    const host = new URL(m.auth.backchannelLogoutUri).host;
    if (!m.auth.redirectUris.some((u) => new URL(u).host === host)) problems.push("backchannelLogoutUri host matches no redirect URI host");
  }
  return problems;
}
