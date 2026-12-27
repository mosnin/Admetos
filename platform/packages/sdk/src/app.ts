import {
  ETAG_META, GrantRevision, IDEMPOTENCY_META, IF_MATCH_META, MANIFEST_WELL_KNOWN_PATH,
  MCP_PROTOCOL_VERSIONS, MCP_TOOL_ERROR_META, OperationKey, RECEIPT_ID_HEADER, ReceiptId, acceptableOrigin,
  argumentsHash, floorRules, parseUrn, strongEtag, toolAction, toolErrorDetails, type PolicyAction,
} from "@admetos/contracts";
import type { z } from "zod";
import { liveReports, type AgentEventOptions, type AgentFact } from "./agent-events.js";
import { formatTraceparent, startTrace } from "./context.js";
import { freezeJson, validateShape, type Application, type OutputOf, type ToolDefinitions } from "./definition.js";
import { principalSubject } from "./directory.js";
import { hasCommit } from "./effects.js";
import { address, admission, homeName, type AdmissionController, type AdmissionReservation, type RecordAddress, type Route } from "./geometry.js";
import { SECURITY_HEADERS } from "./headers.js";
import { rateLimitedResponse } from "./ratelimit.js";
import { principalVerifier, type Principal, type VerifierOptions } from "./principal.js";
import { AdmetosError, boundedInteger, deadline, isObject, parseJson, readBody } from "./transport.js";
import { SDK_VERSION } from "./version.js";
import { serviceObservation, type ServiceObservation, type ServiceMetric } from "./service-observation.js";
import type { mcp20260728 } from "./mcp.js";

export { z } from "zod";
export type { AgentEventOptions, AgentFact };
export { SDK_VERSION };
export { defineApp, type Application, type ToolDefinition, type ToolDefinitions, type InputOf, type OutputOf, type ListedTool, type ManifestInput } from "./definition.js";
export { principalVerifier, type Principal, type VerifierOptions } from "./principal.js";
export { AdmetosError } from "./transport.js";

/** A reference for logs only. Neither a receipt header nor a successful handshake grants authority. */
export interface AccessRequest {
  readonly principal: Principal;
  readonly appId: string;
  readonly action?: PolicyAction;
  readonly signal: AbortSignal;
}

export interface ToolContext extends AccessRequest {
  readonly action: PolicyAction;
  readonly grant: GrantRevision;
  readonly route: Route;
  readonly traceparent: string;
  readonly receiptId?: string;
  readonly idempotencyKey?: string;
  readonly ifMatch?: string;
  /** Available only during an opted-in agent write. Await once for a live, declared event. */
  readonly reportAsAgent?: (fact: AgentFact) => Promise<string>;
}

/** A known refusal *before* an effect. Unexpected exceptions are always ambiguous to the gateway. */
const refusalCodes = [
  "forbidden", "invalid_argument", "precondition_failed", "conflict",
  "not_found", "idempotency_key_required", "capacity_exhausted",
] as const;
export type RefusalCode = typeof refusalCodes[number];

export class ToolRefusal extends Error {
  constructor(readonly code: RefusalCode) { super(code); }
}

class Tagged<T> {
  constructor(readonly value: T, readonly tag: string) {}
}

/** Return the record's strong entity tag with an observing tool's result. */
export function withEtag<T>(value: T, etag: string): Tagged<T> {
  if (!strongEtag(etag)) throw new TypeError("Expected a strong HTTP entity tag");
  return new Tagged(value, etag);
}

type Awaitable<T> = T | Promise<T>;
export type Handlers<T extends ToolDefinitions> = {
  [K in keyof T]: (ctx: ToolContext, input: z.output<T[K]["input"]>) => Awaitable<OutputOf<T[K]> | Tagged<OutputOf<T[K]>>>;
};

/** Local controller or the fixed admission port of one inventoried fleet member. */
export type AdmissionPort = Pick<AdmissionController, "prepare"> & { readonly appId?: string };

interface ServiceOptions extends VerifierOptions {
  /**
   * Read current installation and access, including local policy, membership
   * and lifecycle marks. Null refuses. Check the same stamp INSIDE a write.
   * Handshakes and discovery have no action. No result is cached here.
   */
  authorize(request: AccessRequest): Awaitable<GrantRevision | null>;
  /** Optional per-request tools profile. Legacy MCP versions remain available. */
  mcp?: typeof mcp20260728;
  admission?: AdmissionPort;
  /** Local, synchronous, bounded observations. Both reservation and response events matter on cancellation. */
  onService?: (metric: ServiceMetric) => void;
  timeoutMs?: number;
  /** Browser origins permitted to POST directly. Defaults to none. */
  origins?: readonly string[];
}

export interface AppOptions<T extends ToolDefinitions> extends ServiceOptions {
  handlers: Handlers<T>;
  agentEvents?: AgentEventOptions<keyof T & string>;
  /** For a private owner behind routeApp. Compare against the actual binding's identity. */
  owns?: (home: string) => boolean;
  /** For a private interval writer behind ownerFor. Mutually exclusive with owns. */
  ownsRecord?: (point: RecordAddress) => boolean;
}

export interface PrivateOwner {
  fetch(request: Request): Promise<Response>;
}

export interface RouterOptions extends ServiceOptions {
  /**
   * Resolve only within this app's private service bindings. Receives a
   * versioned name from homeName(), never a URL or caller-selected endpoint.
   */
  owner(home: string): PrivateOwner;
  ownerFor?: never;
}

export interface RecordRouterOptions extends ServiceOptions {
  /** Resolve a verified complete record to one private owner. Never construct a URL from the address. */
  ownerFor(point: RecordAddress): PrivateOwner;
  owner?: never;
}

const STAMP = "admetos-internal-route";
const INPUT_LIMIT = 256 * 1024;
const OUTPUT_LIMIT = 1024 * 1024;
const PAGE_SIZE = 50; // the gateway follows ten pages, manifests have at most 500 tools
const protocol = "2025-06-18";
const supported = new Set<string>(MCP_PROTOCOL_VERSIONS);
const responseHeaders = { ...SECURITY_HEADERS, "cache-control": "no-store" };

function empty(status: number, extra: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...responseHeaders, ...extra } });
}

function busy(id: string | number | null, modern?: boolean, delay?: string | null): Response {
  const seconds = delay && /^\d+$/.test(delay) ? Number(delay) : 1;
  const wait = Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 1;
  if (modern) {
    return Response.json({ jsonrpc: "2.0", id: id ?? undefined, error: {
      code: 32029, message: "Too many requests", data: { error: "rate_limited", retryAfter: wait },
    } }, { status: 429, headers: { ...responseHeaders, "retry-after": String(wait) } });
  }
  return rateLimitedResponse(wait, { rpc: { id }, headers: SECURITY_HEADERS });
}

function answer(id: unknown, fields: object, status = 200): Response {
  const body = JSON.stringify({ jsonrpc: "2.0", id, ...fields });
  if (new TextEncoder().encode(body).length > OUTPUT_LIMIT) return empty(500);
  return new Response(body, { status, headers: { ...responseHeaders, "content-type": "application/json" } });
}

/** A stateless Streamable HTTP MCP endpoint and a public discovery manifest, behind Web Request/Response. */
export function serveApp<T extends ToolDefinitions>(app: Application<T>, opts: AppOptions<NoInfer<T>>) {
  return mount(app, opts);
}

/**
 * Route a record app to private owners. Discovery stays at ingress. A call goes
 * to exactly one writer, without a redirect, retry, or fallback to local writes.
 */
export function routeApp(app: Application, opts: RouterOptions | RecordRouterOptions) {
  if (!(typeof opts.owner === "function" && opts.ownerFor === undefined ||
        typeof opts.ownerFor === "function" && opts.owner === undefined)) {
    throw new TypeError("Exactly one private owner binding is required");
  }
  return mount(app, opts);
}

function mount<T extends ToolDefinitions>(app: Application<T>, opts: AppOptions<T> | RouterOptions | RecordRouterOptions) {
  const { manifest, catalog, tools } = app;
  const profile = opts.mcp;
  if (profile && catalog.some(t => !profile.supports(t.inputSchema))) {
    throw new TypeError("This MCP profile does not advertise x-mcp-header");
  }
  const info = { name: manifest.id, version: SDK_VERSION };
  const mcp = new URL(manifest.mcp.url);
  const discovery = new URL(MANIFEST_WELL_KNOWN_PATH, manifest.homepage);
  if (mcp.href === discovery.href) throw new TypeError("MCP and manifest require different URLs");
  const timeout = boundedInteger(opts.timeoutMs ?? 10_000, 120_000);
  const auth = principalVerifier(manifest, opts);
  if (opts.admission?.appId !== undefined && opts.admission.appId !== manifest.id) {
    throw new TypeError("Admission budget belongs to another app");
  }
  const gate = opts.admission ?? admission({ total: 64, perWorkspace: 16, perCell: 64 });
  const origins = new Set(opts.origins);
  const observe = opts.onService;
  const byHome = "owner" in opts ? opts.owner?.bind(opts) : undefined;
  const byRecord = "ownerFor" in opts ? opts.ownerFor?.bind(opts) : undefined;
  const ownsHome = "owns" in opts ? opts.owns : undefined;
  const ownsRecord = "ownsRecord" in opts ? opts.ownsRecord : undefined;
  if ((ownsHome !== undefined && typeof ownsHome !== "function") ||
      (ownsRecord !== undefined && typeof ownsRecord !== "function") ||
      (ownsHome && ownsRecord) || (byHome && byRecord)) {
    throw new TypeError("Choose one owner check");
  }
  const router = byRecord ?? (byHome && ((p: RecordAddress) => byHome(homeName(p.home))));
  const owns = ownsRecord ?? (ownsHome && ((p: RecordAddress) => ownsHome(homeName(p.home))));
  // A whole-home check cannot acknowledge a handoff to a narrower interval.
  const stampVersion = byRecord || ownsRecord ? 2 : 1;
  const handlers = new Map(Object.entries("handlers" in opts ? opts.handlers : {} as Handlers<T>));
  const declarations = new Map(manifest.mcp.tools.map((tool) => [tool.name, tool]));
  if ((router || owns) && manifest.mcp.tools.some((tool) => !tool.target)) {
    throw new TypeError("Every routed tool must declare a record target");
  }
  if (router && ("handlers" in opts || owns)) throw new TypeError("Routing and handling require separate services");
  if (!router && (handlers.size !== declarations.size || [...declarations.keys()].some((name) => typeof handlers.get(name) !== "function"))) {
    throw new TypeError("Provide exactly one handler for each tool");
  }
  if (typeof opts.authorize !== "function") throw new TypeError("A live access check is required");
  const authorize = opts.authorize;
  const reports = "agentEvents" in opts && opts.agentEvents ? liveReports(app, opts.agentEvents, authorize) : undefined;
  let contract: string | undefined;
  // An equality check between two independently authorized decisions. This
  // stamp is neither a secret nor a substitute for token or local access checks.
  async function stamp(ctx: ToolContext) {
    contract ??= await argumentsHash({
      manifest, catalog,
      rules: catalog.map(({ name }) => {
        const t = tools[name]!;
        return [name, t.keyArgument ?? null, !!t.agents, !!t.acceptsIfMatch];
      }),
    });
    return argumentsHash({
      v: stampVersion, contract, action: ctx.action, grant: ctx.grant, principal: ctx.principal, home: ctx.route.home,
      key: ctx.idempotencyKey ?? null, condition: ctx.ifMatch ?? null, receipt: ctx.receiptId ?? null,
    });
  }

  async function handle(req: Request, signal: AbortSignal, traceparent: string, metric?: ServiceObservation): Promise<Response> {
    const origin = req.headers.get("origin");
    if (origin !== null && (!acceptableOrigin(origin) || !origins.has(origin))) return empty(403);
    if (req.method !== "POST") return empty(405, { allow: "POST" });
    const version = req.headers.get("mcp-protocol-version");
    if (!profile && version !== null && !supported.has(version)) return empty(400);
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type") ?? "")) return empty(415);
    const slot = gate.prepare();
    if (!slot) return busy(null, profile?.modernHeaders(req.headers));
    // Hold capacity until the real work ends, even if the caller has already timed out.
    try {
      metric?.reserve();
      return await dispatch(req, signal, traceparent, slot, metric);
    } finally {
      slot.release();
      metric?.release();
    }
  }

  async function dispatch(req: Request, signal: AbortSignal, traceparent: string, slot: AdmissionReservation, metric?: ServiceObservation) {
    const version = req.headers.get("mcp-protocol-version");
    const token = /^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    let principal: Principal;
    try {
      principal = await auth.verify(token ?? "");
    } catch {
      return empty(401, { "www-authenticate": 'Bearer error="invalid_token"' });
    }
    signal.throwIfAborted();
    if (metric) metric.actor = principal.kind;
    if (!slot.identify(principal.org.id)) {
      metric?.release();
      return busy(null, profile?.modernHeaders(req.headers));
    }
    const modern = profile?.modernHeaders(req.headers);
    let msg: unknown;
    try {
      msg = parseJson(await readBody(req, INPUT_LIMIT, signal));
    } catch (error) {
      if (error instanceof AdmetosError && error.code === "payload_too_large") return empty(413);
      return answer(modern ? undefined : null, { error: { code: -32700, message: "Parse error" } }, modern ? 400 : 200);
    }
    const review = isObject(msg) && msg.id !== undefined ? profile?.inspect(msg, req.headers) : undefined;
    if (review?.kind === "reject") {
      const id = isObject(msg) ? msg.id : undefined;
      const echo = (typeof id === "string" && id.length <= 256) || Number.isSafeInteger(id) ? id : undefined;
      return answer(echo, { error: review.error }, review.status);
    }
    if (!isObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" ||
        (msg.id !== undefined && !(typeof msg.id === "string" && msg.id.length <= 256) && !Number.isSafeInteger(msg.id))) {
      return answer(modern ? undefined : null, { error: { code: -32600, message: "Invalid request" } }, modern ? 400 : 200);
    }
    const { id, method } = msg;
    if (metric && method !== "tools/call") metric.operation = "control";
    const params = msg.params === undefined ? {} : msg.params;
    const invalid = () => answer(id, { error: { code: -32602, message: "Invalid parameters" } });
    if (id === undefined) return empty(202); // no tool ever runs on a notification
    if (!isObject(params)) return invalid();
    const result = (value: object, kind: "ok" | "refused" = "ok") => {
      if (metric) metric.result = kind;
      return answer(id, { result: review ? profile!.complete(review.method, info, value) : value });
    };
    const refused = (code: RefusalCode) => result({
      isError: true, content: [{ type: "text", text: code }], _meta: { [MCP_TOOL_ERROR_META]: { error: { code } } },
    }, "refused");
    const success = (value: object, tag?: string) => result({
      content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value,
      ...(tag ? { _meta: { [ETAG_META]: tag } } : {}),
    });
    const permitted = (name: string) => {
      const spec = tools[name]!;
      return (principal.kind === "person" || spec.agents === true) &&
        spec.scopes.every((scope) => principal.scopes.includes(scope));
    };

    let action: PolicyAction | undefined;
    let input: Record<string, unknown> | undefined;
    let idempotencyKey: string | undefined;
    let ifMatch: string | undefined;
    if (method === "tools/call") {
      const name = params.name;
      if (typeof name !== "string" || !declarations.has(name) || !permitted(name)) return invalid();
      const spec = tools[name]!;
      const args = params.arguments === undefined ? {} : params.arguments;
      input = validateShape(spec.input, args);
      if (!input) return invalid();
      const meta = params._meta === undefined ? {} : params._meta;
      if (!isObject(meta)) return invalid();
      const argument = spec.keyArgument !== undefined ? input[spec.keyArgument] : undefined;
      const key = meta[IDEMPOTENCY_META] ?? argument;
      if (argument !== undefined && key !== argument) return invalid();
      if (key !== undefined) {
        idempotencyKey = OperationKey.safeParse(key).data;
        if (!idempotencyKey) return invalid();
      }
      if (meta[IF_MATCH_META] !== undefined) {
        ifMatch = strongEtag(meta[IF_MATCH_META]);
        if (!ifMatch || !spec.acceptsIfMatch) return refused("precondition_failed");
      }
      const declared = declarations.get(name)!;
      action = freezeJson(await toolAction(manifest.id, name, declared, input));
      if (metric) metric.operation = action.effect === "read" ? "read" : "change";
      if (declared.target) {
        const target = action.target && parseUrn(action.target);
        if (!target || !manifest.objects.some((obj) => obj.kind === target.kind)) return invalid();
      }
      if (action.effect !== "read" && !idempotencyKey) return refused("idempotency_key_required");
      // A decision reference is not an attestation. A direct request cannot
      // satisfy an approval obligation. Never infer a mandate from metadata.
      if (floorRules({ principal, action }).decision !== "allow") return refused("forbidden");
    }
    // Non-record work partitions by caller only for admission. It never
    // becomes a storage key or confers ownership of a record.
    const subject = action?.target ?? principalSubject(manifest.id, principal);
    const ticket = slot.enter(subject);
    if (!ticket.ok) {
      metric?.release();
      return busy(id as string | number, !!review);
    }
    try {
      signal.throwIfAborted();
      const access = Object.freeze({ principal, appId: manifest.id, action, signal });
      const grant = GrantRevision.safeParse(await authorize(access));
      if (!grant.success || Date.now() >= principal.expiresAt * 1000) return empty(403);
      signal.throwIfAborted();
      if (review?.method === "server/discover") return result({ capabilities: { tools: {} } });
      if (method === "initialize") {
        if (metric) metric.result = "ok";
        const asked = params.protocolVersion;
        return answer(id, { result: {
          protocolVersion: typeof asked === "string" && supported.has(asked) ? asked : protocol,
          serverInfo: info, capabilities: { tools: { listChanged: false } },
        } });
      }
      if (method === "ping") {
        if (metric) metric.result = "ok";
        return answer(id, { result: {} });
      }
      if (method === "tools/list") {
        const cursor = params.cursor;
        const available = catalog.filter((tool) => permitted(tool.name));
        const offset = cursor === undefined ? 0 : available.findIndex((s) => s.name === cursor) + 1;
        if (cursor !== undefined && !offset) return invalid();
        const page = available.slice(offset, offset + PAGE_SIZE);
        return result({
          tools: page, ...(offset + page.length < available.length ? { nextCursor: page.at(-1)!.name } : {}),
        });
      }
      if (!action || !input) return answer(id, { error: { code: -32601, message: "Method not found" } });
      // Admission can be supplied by the host. Reconstruct the address from
      // verified inputs and decline an inconsistent ticket before any handoff.
      const point = address(principal.org.id, subject);
      const charged = ticket.route;
      if (charged.orgId !== point.orgId || charged.subject !== point.subject || charged.home !== point.home) return empty(403);
      const route = Object.freeze({ ...point, cell: charged.cell, revision: charged.revision });
      const ctx = Object.freeze({
        ...access, action, grant: Object.freeze(grant.data), route, traceparent,
        receiptId: ReceiptId.safeParse(req.headers.get(RECEIPT_ID_HEADER)).data,
        idempotencyKey, ifMatch,
      });
      if (router) {
        const hop = await stamp(ctx);
        const binding = router(point);
        const headers: Record<string, string> = {
          "content-type": "application/json", accept: "application/json, text/event-stream",
          // The internal call has its own legacy envelope. No client headers cross.
          authorization: "Bearer " + token, traceparent, "mcp-protocol-version": review ? protocol : version ?? protocol, [STAMP]: hop,
        };
        if (ctx.receiptId) headers[RECEIPT_ID_HEADER] = ctx.receiptId;
        const body = JSON.stringify({ jsonrpc: "2.0", id, method, params: {
          name: action.tool, arguments: input,
          _meta: { [IDEMPOTENCY_META]: idempotencyKey, [IF_MATCH_META]: ifMatch },
        } });
        signal.throwIfAborted();
        let reply: Response;
        try {
          reply = await binding.fetch(new Request(mcp.href, { method: "POST", headers, body, signal, redirect: "manual" }));
        } catch { return empty(502); }
        // Never propagate a private owner's headers, redirects or exception text.
        if (reply.status !== 200) {
          void reply.body?.cancel().catch(() => {});
          if (reply.status === 429) return busy(id as string | number, !!review, reply.headers.get("retry-after"));
          return empty([400, 401, 403, 413, 504].includes(reply.status) ? reply.status : 502);
        }
        const rpc = parseJson(await readBody(reply, OUTPUT_LIMIT, signal));
        if (!isObject(rpc) || rpc.id !== id || rpc.jsonrpc !== "2.0" || !isObject(rpc.result) ||
            rpc.error !== undefined || !Array.isArray(rpc.result.content)) return empty(502);
        const { isError, structuredContent, _meta: meta } = rpc.result;
        if (isError === true) {
          const e = toolErrorDetails(rpc.result)?.error;
          const code = isObject(e) && e.code;
          const reason = refusalCodes.find((candidate) => candidate === code);
          return reason ? refused(reason) : empty(502);
        }
        if ((isError !== undefined && isError !== false) ||
            (isObject(meta) && MCP_TOOL_ERROR_META in meta)) return empty(502);
        const value = validateShape(tools[action.tool]!.output, structuredContent);
        const tag = isObject(meta) ? strongEtag(meta[ETAG_META]) : undefined;
        return value ? success(value, tag) : empty(502);
      }
      if (owns && (owns(point) !== true || req.headers.get(STAMP) !== await stamp(ctx))) return empty(403);
      if (!owns && req.headers.has(STAMP)) return empty(403);
      signal.throwIfAborted();
      const live = reports?.(ctx, token);
      let output;
      try {
        const context = live ? Object.freeze({ ...ctx, reportAsAgent: live.report }) : ctx;
        output = await handlers.get(action.tool)!(context, freezeJson(input));
        if (live?.unresolved()) return empty(500);
      } catch (error) {
        if (live?.attempted()) return empty(500);
        throw error;
      } finally {
        live?.close();
      }
      const tag = output instanceof Tagged ? output.tag : undefined;
      const data = output instanceof Tagged ? output.value : output;
      const value = validateShape(tools[action.tool]!.output, data);
      // A broken reply can follow a committed write. Report a transport
      // failure so the gateway returns indeterminate instead of inviting retry.
      if (!value) return empty(500);
      return success(value, tag);
    } catch (error) {
      if (error instanceof ToolRefusal && !hasCommit(signal)) return refused(error.code);
      throw error;
    }
  }

  return {
    verify: auth.verify,
    verifyLogoutToken: auth.verifyLogoutToken,
    forget: auth.forget,
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.href === discovery.href && request.method === "GET") return Response.json(manifest, { headers: SECURITY_HEADERS });
      if (url.href !== mcp.href) return empty(404);
      const traceparent = formatTraceparent(startTrace(request.headers.get("traceparent")));
      const metric = observe ? serviceObservation(router ? "ingress" : owns ? "owner" : "app", observe) : undefined;
      let stopped: "deadline" | "cancelled" | undefined;
      let local: AbortSignal | undefined;
      let res: Response;
      const lifetime = new AbortController();
      try {
        res = await deadline(timeout, request.signal, (signal) => {
          local = signal;
          return handle(request, AbortSignal.any([signal, lifetime.signal]), traceparent, metric);
        });
      } catch (error) {
        const timeoutError = error instanceof AdmetosError &&
          (error.code === "deadline_exceeded" || error.code === "aborted");
        // An inner client can throw the same code without cancelling this boundary.
        if (timeoutError && (local ? local.aborted && local.reason === error : request.signal.aborted)) {
          stopped = error.code === "deadline_exceeded" ? "deadline" : "cancelled";
        }
        res = empty(timeoutError ? 504 : 500);
      } finally {
        // A saved context must not let background work outlive its handler.
        lifetime.abort();
      }
      res.headers.set("traceparent", traceparent);
      metric?.respond(res.status, stopped);
      return res;
    },
  };
}
