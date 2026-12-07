import { decodeJwt, type JWTVerifyGetKey } from "jose";
import {
  MCP_AUDIENCE,
  MCP_CLIENT_SCOPES,
  MCP_TOOL_SCOPES_META,
  MemberRole,
  Slug,
  federatedToolName,
  isAgentToken,
  splitFederatedToolName,
  type OrgClaim,
} from "@admetos/contracts";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { DownstreamError, RpcError, openSession } from "./downstream.js";

/**
 * The org gateway (ADR 0012, specs/mcp-gateway.md): one Streamable HTTP MCP
 * address per org, `<origin>/<org slug>`, protected by Accounts, federating
 * the tools of the org's installed apps under `<app>_<tool>`.
 *
 * Stateless JSON-RPC: initialize, ping, tools/list, tools/call. Each request
 * is authorized from its bearer token alone. The caller's token goes to
 * Accounts (its issuer) and nowhere else; each app gets a token exchanged for
 * its own audience.
 */

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const SERVER_INFO = { name: "admetos", title: "Admetos", version: "0.1.0" };
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const MAX_TOOL_PAGES = 10;

/** Who called, from a verified gateway token. */
export interface Caller {
  kind: "person" | "agent";
  sub: string;
  org: OrgClaim;
  scope: string;
}

/** An installed app the caller may reach (Accounts' `GET /mcp/apps`). */
export interface CatalogApp {
  id: string;
  name: string;
  mcp: string;
  scopes: string[];
}

/** Accounts, as the gateway uses it. Both calls present the caller's token to its issuer only. */
export interface Accounts {
  catalog(callerToken: string, signal: AbortSignal): Promise<CatalogApp[]>;
  exchange(callerToken: string, appId: string, signal: AbortSignal): Promise<{ access_token: string; scope: string }>;
}

export interface GatewayDeps {
  /** Public origin, e.g. https://mcp.admetos.com. */
  origin: string;
  issuer: string;
  /** Verify a gateway token; throw if it is not one. */
  verify(token: string): Promise<Caller>;
  accounts: Accounts;
  /** For the apps' MCP endpoints. */
  fetch: typeof fetch;
  /** Deadlines in ms. */
  timeouts?: { accounts?: number; list?: number; call?: number };
  /** How long a tool list is reused, per org, caller, app and scopes. Tool results are never cached. */
  listCacheMs?: number;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
}

/** Verify a gateway token: a person's (role owner, admin or member) or an agent's, with `MCP_AUDIENCE`. */
export function gatewayTokenVerifier(opts: { issuer: string; jwks?: JWTVerifyGetKey }): (token: string) => Promise<Caller> {
  const people = admetosVerifier({ issuer: opts.issuer, audience: MCP_AUDIENCE, ...(opts.jwks ? { jwks: opts.jwks } : {}) });
  return async (token) => {
    let unverified: Record<string, unknown>;
    try {
      unverified = decodeJwt(token) as Record<string, unknown>;
    } catch {
      throw new Error("not a JWT");
    }
    if (isAgentToken(unverified as { sub?: unknown; org?: { role?: unknown } })) {
      const c = await verifyAgentToken(token, { issuer: opts.issuer, audience: MCP_AUDIENCE, ...(opts.jwks ? { jwks: opts.jwks } : {}) });
      return { kind: "agent", sub: c.sub, org: c.org, scope: c.scope };
    }
    const c = await people.verifyAccessToken(token);
    // Positively a person: an app's machine token never speaks through the gateway.
    if (!MemberRole.safeParse(c.org.role).success) throw new Error("not a person's or an agent's token");
    return { kind: "person", sub: c.sub, org: c.org, scope: c.scope };
  };
}

interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type Tool = Record<string, unknown> & { name: string };

export function createGateway(deps: GatewayDeps) {
  const origin = new URL(deps.origin).origin;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));
  const t = { accounts: 5000, list: 8000, call: 30000, ...deps.timeouts };
  const listCacheMs = deps.listCacheMs ?? 30_000;
  const lists = new Map<string, { expires: number; tools: Tool[] }>();

  const metadataUrl = (slug: string) => `${origin}/.well-known/oauth-protected-resource/${slug}`;

  function challenge(slug: string, status: 401 | 403, error?: string, description?: string): Response {
    const parts = [
      ...(error ? [`error="${error}"`] : []),
      ...(description ? [`error_description="${description}"`] : []),
      `resource_metadata="${metadataUrl(slug)}"`,
      `scope="${MCP_CLIENT_SCOPES.join(" ")}"`,
    ];
    return Response.json(
      { error: error ?? "unauthorized", ...(description ? { error_description: description } : {}) },
      { status, headers: { "www-authenticate": `Bearer ${parts.join(", ")}`, "cache-control": "no-store" } },
    );
  }

  function protectedResourceMetadata(slug: string): Response {
    return Response.json(
      {
        resource: `${origin}/${slug}`,
        authorization_servers: [deps.issuer],
        scopes_supported: MCP_CLIENT_SCOPES,
        bearer_methods_supported: ["header"],
        resource_name: "Admetos",
      },
      { headers: { "cache-control": "public, max-age=3600" } },
    );
  }

  async function catalog(token: string): Promise<CatalogApp[]> {
    return deps.accounts.catalog(token, AbortSignal.timeout(t.accounts));
  }

  /** The app's tools this caller may use, filtered by the downstream token's scopes. Cached briefly. */
  async function appTools(caller: Caller, token: string, app: CatalogApp): Promise<Tool[]> {
    const key = [caller.org.id, caller.sub, app.id, app.mcp, [...app.scopes].sort().join(" ")].join("|");
    const hit = lists.get(key);
    if (hit && hit.expires > now()) return hit.tools;
    const signal = AbortSignal.timeout(t.list);
    const downstream = await deps.accounts.exchange(token, app.id, signal);
    const session = await openSession(deps.fetch, app.mcp, downstream.access_token, signal);
    const held = new Set(downstream.scope.split(/\s+/).filter(Boolean));
    const tools: Tool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      const result = (await session.request("tools/list", cursor ? { cursor } : {})) as { tools?: unknown; nextCursor?: unknown } | undefined;
      for (const tool of Array.isArray(result?.tools) ? result.tools : []) {
        if (permitted(tool, held)) tools.push(tool);
      }
      cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    if (lists.size > 1000) lists.delete(lists.keys().next().value!);
    lists.set(key, { expires: now() + listCacheMs, tools });
    return tools;
  }

  async function listTools(caller: Caller, token: string): Promise<Tool[]> {
    const apps = await catalog(token);
    const perApp = await Promise.all(
      apps.map((app) =>
        appTools(caller, token, app).then(
          (tools) => tools.map((tool) => ({ ...tool, name: federatedToolName(app.id, tool.name) })),
          (err: unknown) => {
            // One app failing never breaks the listing: leave it out and say why.
            log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
            return [];
          },
        ),
      ),
    );
    return perApp.flat();
  }

  async function callTool(caller: Caller, token: string, params: Record<string, unknown>): Promise<{ result?: unknown; error?: { code: number; message: string; data?: unknown } }> {
    const name = typeof params.name === "string" ? params.name : "";
    const split = splitFederatedToolName(name);
    const unknown = { error: { code: -32602, message: `Unknown tool: ${name}` } };
    if (!split) return unknown;
    const app = (await catalog(token)).find((a) => a.id === split.appId);
    if (!app) return unknown;
    // Only a tool the caller would see listed may be called.
    let tools: Tool[];
    try {
      tools = await appTools(caller, token, app);
    } catch (err) {
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/list", reason: reason(err) });
      return unavailable(app);
    }
    if (!tools.some((tool) => tool.name === split.tool)) return unknown;
    const signal = AbortSignal.timeout(t.call);
    try {
      const downstream = await deps.accounts.exchange(token, app.id, signal);
      const session = await openSession(deps.fetch, app.mcp, downstream.access_token, signal);
      const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
      return { result: await session.request("tools/call", { name: split.tool, arguments: args }) };
    } catch (err) {
      if (err instanceof RpcError) return { error: { code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) } };
      log({ event: "mcp.app_unavailable", org: caller.org.id, app: app.id, op: "tools/call", reason: reason(err) });
      return unavailable(app);
    }
  }

  async function handleRpc(caller: Caller, token: string, msg: RpcMessage): Promise<Response> {
    const id = msg.id;
    const reply = (body: { result?: unknown; error?: unknown }) => Response.json({ jsonrpc: "2.0", id, ...body });
    const params = msg.params && typeof msg.params === "object" ? (msg.params as Record<string, unknown>) : {};
    switch (msg.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return reply({ result: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO } });
      }
      case "ping":
        return reply({ result: {} });
      case "tools/list":
        return reply({ result: { tools: await listTools(caller, token) } });
      case "tools/call":
        return reply(await callTool(caller, token, params));
      default:
        return reply({ error: { code: -32601, message: `Method not found: ${String(msg.method)}` } });
    }
  }

  async function handleMcp(req: Request, slug: string): Promise<Response> {
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!bearer) return challenge(slug, 401);
    let caller: Caller;
    try {
      caller = await deps.verify(bearer);
    } catch {
      return challenge(slug, 401, "invalid_token", "the token is not valid here");
    }
    if (caller.org.slug !== slug) return challenge(slug, 403, "invalid_token", "this address belongs to another organization");

    let msg: unknown;
    try {
      msg = await req.json();
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }
    if (Array.isArray(msg) || !msg || typeof msg !== "object") {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one JSON-RPC message" } }, { status: 400 });
    }
    const m = msg as RpcMessage;
    // Notifications and responses get no answer.
    if (m.id === undefined || m.id === null || typeof m.method !== "string") return new Response(null, { status: 202 });
    return handleRpc(caller, bearer, m);
  }

  return {
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const prm = /^\/\.well-known\/oauth-protected-resource\/([^/]+)$/.exec(url.pathname);
      if (prm && req.method === "GET") return Slug.safeParse(prm[1]).success ? protectedResourceMetadata(prm[1]!) : notFound();
      const segments = url.pathname.split("/").filter(Boolean);
      if (segments.length === 1 && Slug.safeParse(segments[0]).success) return handleMcp(req, segments[0]!);
      return notFound();
    },
  };
}

function unavailable(app: CatalogApp) {
  return { result: { isError: true, content: [{ type: "text", text: `${app.name} is unavailable right now.` }] } };
}

function permitted(tool: unknown, held: Set<string>): tool is Tool {
  if (!tool || typeof tool !== "object") return false;
  const name = (tool as { name?: unknown }).name;
  if (typeof name !== "string" || !TOOL_NAME.test(name)) return false;
  const meta = (tool as { _meta?: unknown })._meta;
  const needs = meta && typeof meta === "object" ? (meta as Record<string, unknown>)[MCP_TOOL_SCOPES_META] : undefined;
  if (needs === undefined) return true;
  return Array.isArray(needs) && needs.every((s) => typeof s === "string" && held.has(s));
}

function reason(err: unknown): string {
  if (err instanceof DownstreamError || err instanceof RpcError) return err.message;
  if (err instanceof Error) return err.name === "TimeoutError" || err.name === "AbortError" ? "timed out" : err.message;
  return String(err);
}

function notFound(): Response {
  return Response.json({ error: "not_found" }, { status: 404 });
}
