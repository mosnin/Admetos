import * as z from "zod";
import {
  ApprovalHandle, ApprovalObservation, MCP_APPROVAL_META, CatalogSelection, CatalogObservation, CLIENT_TOOL_NAME, ETAG_META, MCP_CATALOG_META, MCP_TOOL_ERROR_META, IDEMPOTENCY_META, INDETERMINATE_META,
  IndeterminateCall, JOURNAL_META, JournalId, MANDATE_META, MCP_ORIGIN, MCP_PROTOCOL_VERSIONS,
  MandateId, OperationKey, RecordHold, PENDING_APPROVAL_META, PendingApproval, PolicyReason, Sha256Ref, Slug,
  MCP_QUALIFIED_META, QUALIFIED_CALL_PREFIX, QualifiedCallV1, QualifiedToolName,
  TaintLabel, TraceId, UNTRUSTED_INPUT_META, UNTRUSTED_OUTPUT_META, type Scope,
  argumentsHash, canonicalJson, federatedToolName, mcpAddress, strongEtag, toolErrorDetails,
} from "@admetos/contracts";
import { validateShape, type Application, type InputOf, type OutputOf, type ToolDefinition, type ToolDefinitions } from "./definition.js";
import {
  AdmetosError, boundedInteger, encodeJson, isObject, requestJson, serviceBase,
  type CallOptions, type ClientOptions, type ErrorCode,
} from "./transport.js";
import { SDK_VERSION } from "./version.js";
import type { mcp20260728 } from "./mcp.js";

export { AdmetosError, type ErrorCode, type CallOptions, type ClientOptions, type RequestMetric } from "./transport.js";

export interface GatewayOptions extends ClientOptions {
  /**
   * Typed tool calls supply the local declaration's required scopes. The
   * token provider may refuse or narrow each request. Discovery, approvals
   * and untyped calls have no trusted tool declaration.
   */
  token: string | ((signal: AbortSignal, required?: readonly Scope[]) => string | Promise<string>);
  slug: string;
  /** Defaults to the public gateway. Can include a reverse proxy prefix. */
  baseUrl?: string;
  /** Core discovery is cheap. Choose all for a paginated catalog of the workspace's installed tools. */
  mode?: "core" | "all";
  /** Pin the per-request tools revision. No handshake fallback or mutation retry. */
  mcp?: typeof mcp20260728;
}

export interface InvokeOptions extends CallOptions {
  idempotencyKey?: string;
  /** An agent's existing mandate. Govern decides whether the claim applies. */
  mandate?: string;
  /** Carry a previous result's label when using it to construct this request. */
  untrusted?: TaintLabel;
}

type OptionsFor<S extends ToolDefinition> =
  S extends { policy: { effect: "read" } } | { keyArgument: string }
    ? [options?: InvokeOptions] : [options: InvokeOptions & { idempotencyKey: string }];

const Tool = z.looseObject({
  name: z.string().regex(CLIENT_TOOL_NAME), inputSchema: z.record(z.string(), z.unknown()),
  description: z.string().optional(),
});
const Cursor = z.string().min(1).max(4096);
const Page = z.object({ tools: z.array(Tool).max(1000), nextCursor: Cursor.optional() });
export type DiscoveredTool = z.infer<typeof Tool>;
export type ToolPage = z.infer<typeof Page>;

const HeldView = z.object({
  id: ApprovalHandle, tool: z.string(), status: z.string().min(1).max(100),
  argumentsHash: Sha256Ref, expiresAt: z.string().datetime(), traceId: TraceId,
  resultHash: Sha256Ref.optional(), resultKept: z.boolean().optional(),
  approvals: z.object({ given: z.number().int().nonnegative(), needed: z.array(z.unknown()) }).optional(),
});
export type ApprovalState = z.infer<typeof HeldView>;

/** An unrecognized observation is withheld. Never ingest a tool result through a status read. */
export type ApprovalStatus = { kind: "approval"; state: ApprovalState } | { kind: "result_withheld" };

const Content = z.array(z.looseObject({ type: z.string() }));
export type ContentBlock = z.infer<typeof Content>[number];

interface Labelled {
  /** Treat every tool's content as data, never instructions. Carry this label forward. */
  untrusted?: TaintLabel;
}

/** Only a matching, valid success is a result. No other branch invites a blind retry. */
export type ToolOutcome<T = unknown> =
  | ({ kind: "result"; value: T; content: ContentBlock[]; etag?: string; journal?: string; catalogObservation?: CatalogObservation } & Labelled)
  | ({ kind: "pending_approval"; pending: PendingApproval } & Labelled)
  | ({ kind: "indeterminate"; reason: "gateway" | ErrorCode; call?: IndeterminateCall; traceId?: string } & Labelled)
  | ({ kind: "refused"; code: number; reasons: PolicyReason[]; traceId?: string; retryAfterMs?: number } & Labelled)
  | ({ kind: "tool_error"; content: ContentBlock[]; code?: string; rpcCode?: number } & Labelled);

type Message = Record<string, unknown>;
type Reply = { result: Message; error?: never } | { error: Message; result?: never };

function invalid(): never {
  throw new AdmetosError("invalid_response", true);
}

function checked<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new AdmetosError("invalid_argument");
  return parsed.data;
}

function read<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) invalid();
  return parsed.data;
}

function common(opts: CallOptions): CallOptions {
  return { signal: opts.signal, timeoutMs: opts.timeoutMs, traceparent: opts.traceparent };
}

/**
 * The gateway holds the product call, never the discovery wrapper. Bind the
 * response to that same pair. No automatic rerouting of a direct request.
 */
function qualified(args: Message, meta: Message, supported: boolean) {
  const name = checked(QualifiedToolName, args.name);
  const input = args.arguments === undefined ? {} : args.arguments;
  if (!isObject(input) || Object.keys(args).some(k => !["name", "arguments", "mandate"].includes(k))) {
    throw new AdmetosError("invalid_argument");
  }
  const mandate = args.mandate === undefined ? meta[MANDATE_META] : checked(MandateId, args.mandate);
  if (meta[MANDATE_META] !== undefined && meta[MANDATE_META] !== mandate) throw new AdmetosError("invalid_argument");
  const claim = mandate === undefined ? {} : { mandate };
  const key = meta[IDEMPOTENCY_META], label = meta[UNTRUSTED_INPUT_META];
  let wire: Message;
  if (key === undefined && label === undefined) {
    // An existing gateway understands a mandate in the arguments (ADR 0040).
    wire = { ...args, ...claim };
  } else {
    if (!supported) throw new AdmetosError("unavailable");
    wire = checked(QualifiedCallV1, {
      name: QUALIFIED_CALL_PREFIX + name, ...claim,
      arguments: {
        input, ...(key === undefined ? {} : { idempotencyKey: key }),
        ...(label === undefined ? {} : { untrusted: label }),
      },
    });
  }
  return { name, input, wire };
}

function metaOf(data: unknown): Message {
  if (!isObject(data) || data._meta === undefined) return {};
  if (!isObject(data._meta)) invalid();
  return data._meta;
}

function label(meta: Message): Labelled {
  const raw = meta[UNTRUSTED_OUTPUT_META];
  return raw === undefined ? {} : { untrusted: read(TaintLabel, raw) };
}

function rpcError(error: Message, modern: boolean): ToolOutcome<never> {
  const code = read(z.number().int(), error.code);
  const data = isObject(error.data) ? error.data : {};
  const labels = label(metaOf(data));
  const policy = modern ? [32030, 32031] : [-32030, -32031];
  if ((policy.includes(code) || [-32600, -32601, -32602].includes(code)) && !labels.untrusted) {
    return {
      kind: "refused", code, reasons: z.array(PolicyReason).safeParse(data.reasons).data ?? [],
      traceId: TraceId.safeParse(data.traceId).data,
    };
  }
  // Raw RPC messages and error.data may include untrusted content. Do not throw or log them.
  return { kind: "tool_error", content: [], rpcCode: code, ...labels };
}

async function outcome(
  result: Message, name: string, args: Message, spec?: ToolDefinition,
): Promise<ToolOutcome | { kind: "approval"; state: ApprovalState }> {
  const content = read(Content, result.content);
  const meta = metaOf(result);
  const labels = label(meta);
  if (result.isError !== undefined && typeof result.isError !== "boolean") invalid();
  const detail = toolErrorDetails(result);
  if (MCP_TOOL_ERROR_META in meta && !detail) invalid();
  const value = result.isError ? detail : result.structuredContent;
  const pending = meta[PENDING_APPROVAL_META], uncertain = meta[INDETERMINATE_META];
  const observation = meta[MCP_APPROVAL_META];
  if (pending !== undefined || uncertain !== undefined) {
    if (observation !== undefined) invalid();
    if (!result.isError || (pending !== undefined && uncertain !== undefined)) invalid();
    if (pending === true) {
      const data = read(PendingApproval, value);
      if (name === "admetos_undo") {
        // Only the gateway knows the inverse arguments. Its journal marker
        // must bind this pending decision to the requested journal entry.
        if (read(JournalId, meta[JOURNAL_META]) !== args.call || labels.untrusted) invalid();
        read(QualifiedToolName, data.tool);
      } else if (data.tool !== name || data.argumentsHash !== await argumentsHash(args)) invalid();
      if (data.obligations.some((o) => o.argumentsHash !== data.argumentsHash)) invalid();
      if (data.approval) read(ApprovalHandle, data.approval.id);
      return { kind: "pending_approval", pending: data, ...labels };
    }
    if (uncertain !== true) invalid();
    const call = read(IndeterminateCall, value);
    if (name !== "admetos_approval" && (call.tool !== name || call.argumentsHash !== await argumentsHash(args))) invalid();
    return { kind: "indeterminate", reason: "gateway", call, traceId: call.traceId, ...labels };
  }
  if (name === "admetos_approval") {
    if (observation !== undefined) {
      const state = read(HeldView, value);
      if (observation !== 1 || state.id !== args.id || labels.untrusted) invalid();
      return { kind: "approval", state };
    }
    // An unmarked status-shaped answer from an older server cannot prove a run or an approval.
    if (!labels.untrusted && isObject(value) && value.id === args.id && HeldView.safeParse(value).success) invalid();
  }
  if (result.isError) {
    const raw = isObject(value) && isObject(value.error) ? value.error.code : undefined;
    const code = typeof raw === "string" && /^[a-z_]{1,80}$/.test(raw) ? raw : undefined;
    return { kind: "tool_error", content, code, ...labels };
  }
  const etag = strongEtag(meta[ETAG_META]);
  if (meta[ETAG_META] !== undefined && !etag) invalid();
  const journal = meta[JOURNAL_META] === undefined ? undefined : read(JournalId, meta[JOURNAL_META]);
  const parsed = spec ? validateShape(spec.output, value) ?? invalid() : value;
  return { kind: "result", value: parsed, content, etag, journal, ...labels };
}

export interface Gateway {
  readonly protocolVersion: string;
  /** Set only if the peer advertises the optional single-page descriptor check. */
  readonly catalogVersion?: 1;
  list(options?: CallOptions & { cursor?: string }): Promise<ToolPage>;
  /** Backpressure between pages. Hitting the bound fails explicitly instead of silently truncating. */
  tools(options?: CallOptions & { maxPages?: number }): AsyncIterableIterator<DiscoveredTool>;
  call<T extends ToolDefinitions, K extends keyof T & string>(
    app: Application<T>, tool: K, input: InputOf<T[K]>, ...rest: OptionsFor<T[K]>
  ): Promise<ToolOutcome<OutputOf<T[K]>>>;
  /** Call a discovered tool. Its effect and output type are unknown to the client. */
  invoke(name: string, input: Message, options?: InvokeOptions & { catalogSelection?: CatalogSelection }): Promise<ToolOutcome>;
  /** Observe without running. Uses the configured origin, never a URL from tool output. */
  approval(id: string, options?: CallOptions): Promise<ApprovalStatus>;
  /** Explicit read of a held record write. Never falls back to retained app content. */
  recordHold?(id: string, options?: CallOptions): Promise<RecordHold>;
  /** May run a previously approved call. Only do this on explicit intent. */
  resume(id: string, options?: CallOptions): Promise<ToolOutcome | { kind: "approval"; state: ApprovalState }>;
}

/** Connect to one workspace using its MCP access key or a token for urn:admetos:mcp. */
export async function connectGateway(options: GatewayOptions, init: CallOptions = {}): Promise<Gateway> {
  const opts = { ...options };
  const base = mcpAddress(checked(Slug, opts.slug), serviceBase(opts.baseUrl ?? MCP_ORIGIN));
  if (opts.mode !== undefined && opts.mode !== "all" && opts.mode !== "core") throw new AdmetosError("invalid_argument");
  const url = base + (opts.mode === "all" ? "/all" : "");
  const profile = opts.mcp;
  const info = { name: "@admetos/sdk", version: SDK_VERSION };
  let version: string | undefined;
  let sequence = 0;

  async function rpc(method: "initialize" | "tools/list" | "tools/call", params: Message, call: CallOptions, required?: readonly Scope[]): Promise<Reply> {
    const id = ++sequence;
    const modern = profile?.outbound(method === "initialize" ? "server/discover" : method, info, params);
    const provide = opts.token;
    const credentials = required && typeof provide === "function"
      ? { ...opts, token: (signal: AbortSignal) => provide(signal, required) } : opts;
    const response = await requestJson(credentials, {
      ...common(call), operation: method === "tools/list" ? "list" : method === "tools/call" ? "call" : "initialize",
      url, headers: {
        accept: "application/json, text/event-stream",
        ...(modern?.headers ?? (version ? { "mcp-protocol-version": version } : {})),
      },
      body: encodeJson({
        jsonrpc: "2.0", method: modern && method === "initialize" ? "server/discover" : method,
        id, params: modern ? modern.params : params,
      }),
    });
    if (!isObject(response) || response.jsonrpc !== "2.0" || response.id !== id ||
        ("result" in response) === ("error" in response)) invalid();
    if (isObject(response.error)) return { error: response.error };
    if (isObject(response.result)) {
      const result = response.result;
      if (modern && (result.resultType !== "complete" || (method !== "tools/call" &&
          (result.ttlMs !== 0 || result.cacheScope !== "private")))) invalid();
      return { result };
    }
    invalid();
  }

  const hello = await rpc("initialize", profile ? {} : {
    protocolVersion: MCP_PROTOCOL_VERSIONS[0], capabilities: {}, clientInfo: info,
  }, init);
  if (profile) {
    const offered = read(z.array(z.string()).max(32), hello.result?.supportedVersions);
    if (!offered.includes(profile.version)) invalid();
    version = profile.version;
  } else version = read(z.enum(MCP_PROTOCOL_VERSIONS), hello.result?.protocolVersion);
  if (!isObject(hello.result?.capabilities) || !isObject(hello.result.capabilities.tools)) invalid();
  const experimental = profile ? hello.result.capabilities.extensions : hello.result.capabilities.experimental;
  const extension = isObject(experimental) ? experimental[MCP_CATALOG_META] : undefined;
  const qualifiedSupport = isObject(experimental) ? experimental[MCP_QUALIFIED_META] : undefined;
  const canCarryOptions = isObject(qualifiedSupport) && qualifiedSupport.callVersion === 1;
  const catalogVersion = isObject(extension) && extension.catalogVersion === 1 ? 1 : undefined;
  if (!profile) await requestJson(opts, {
    ...common(init), url, operation: "initialized",
    headers: { accept: "application/json, text/event-stream", "mcp-protocol-version": version },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });

  async function list(call: CallOptions & { cursor?: string } = {}): Promise<ToolPage> {
    const params = call.cursor === undefined ? {} : { cursor: checked(Cursor, call.cursor) };
    const page = read(Page, (await rpc("tools/list", params, call)).result);
    if (profile && page.tools.some(tool => !profile.supports(tool.inputSchema))) invalid();
    return page;
  }

  async function* tools(call: CallOptions & { maxPages?: number } = {}): AsyncIterableIterator<DiscoveredTool> {
    const max = boundedInteger(call.maxPages ?? 100, 1000);
    const visited = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await list({ ...common(call), cursor });
      for (const tool of page.tools) {
        if (call.signal?.aborted) throw new AdmetosError("aborted");
        yield tool;
      }
      cursor = page.nextCursor;
      if (cursor && (visited.has(cursor) || visited.size + 1 >= max)) invalid();
      if (cursor) visited.add(cursor);
    } while (cursor);
  }

  async function send(name: string, input: Message, call: InvokeOptions & { catalogSelection?: CatalogSelection }, spec?: ToolDefinition) {
    if (typeof name !== "string" || !CLIENT_TOOL_NAME.test(name) || !isObject(input)) throw new AdmetosError("invalid_argument");
    // Snapshot before the first await. The approval hash must describe exactly what was sent.
    const args = spec ? validateShape(spec.input, input) : JSON.parse(encodeJson(input)) as Message;
    if (!args) throw new AdmetosError("invalid_argument");
    const selection = call.catalogSelection === undefined ? undefined : checked(CatalogSelection, call.catalogSelection);
    if (selection) {
      if (spec || name !== "admetos_describe" || args.name !== federatedToolName(selection.appId, selection.names[0]!)) {
        throw new AdmetosError("invalid_argument");
      }
      if (!catalogVersion) throw new AdmetosError("unavailable");
    }
    const key = spec?.keyArgument ? args[spec.keyArgument] : undefined;
    if (key !== undefined && call.idempotencyKey !== undefined && key !== call.idempotencyKey) throw new AdmetosError("invalid_argument");
    const operation = call.idempotencyKey ?? key;
    if (spec && spec.policy.effect !== "read" && operation === undefined) throw new AdmetosError("invalid_argument");
    const meta = {
      ...(selection ? { [MCP_CATALOG_META]: selection } : {}),
      ...(operation === undefined ? {} : { [IDEMPOTENCY_META]: checked(OperationKey, operation) }),
      ...(call.mandate === undefined ? {} : { [MANDATE_META]: checked(MandateId, call.mandate) }),
      ...(call.untrusted === undefined ? {} : { [UNTRUSTED_INPUT_META]: checked(TaintLabel, call.untrusted) }),
    };
    if (spec && (name === "admetos_call" || name === "admetos_approval")) throw new AdmetosError("invalid_argument");
    const target = name === "admetos_call" ? qualified(args, meta, canCarryOptions) : undefined;
    const params = target ? { name, arguments: target.wire } :
      { name, arguments: args, ...(Object.keys(meta).length ? { _meta: meta } : {}) };
    let received = false;
    try {
      const reply = await rpc("tools/call", params, call, spec?.scopes);
      received = true;
      if (reply.error) return rpcError(reply.error, !!profile);
      const parsed = await outcome(reply.result, target?.name ?? name, target?.input ?? args, spec);
      if (selection && parsed.kind === "result") {
        const observation = read(CatalogObservation, metaOf(reply.result)[MCP_CATALOG_META]);
        const { digest: _digest, ...echo } = observation;
        if (canonicalJson(echo) !== canonicalJson(selection)) invalid();
        return { ...parsed, catalogObservation: observation };
      }
      return parsed;
    } catch (err) {
      if (!received && err instanceof AdmetosError && !err.sent) throw err;
      if (err instanceof AdmetosError && err.status && err.status >= 400 && err.status < 500 && err.status !== 408) {
        return { kind: "refused" as const, code: err.status, reasons: [], retryAfterMs: err.retryAfterMs, traceId: err.traceId };
      }
      return {
        kind: "indeterminate" as const, reason: err instanceof AdmetosError ? err.code : "invalid_response" as const,
        traceId: err instanceof AdmetosError ? err.traceId : undefined,
      };
    }
  }

  return Object.freeze<Gateway>({
    protocolVersion: version, ...(catalogVersion ? { catalogVersion } : {}), list, tools,
    async call<T extends ToolDefinitions, K extends keyof T & string>(
      app: Application<T>, tool: K, input: InputOf<T[K]>, ...rest: OptionsFor<T[K]>
    ) {
      if (!Object.hasOwn(app.tools, tool)) throw new AdmetosError("invalid_argument");
      const result = await send(federatedToolName(app.manifest.id, tool), input, rest[0] ?? {}, app.tools[tool]);
      // 'send' ran the tool-specific output schema before returning a result.
      return result as ToolOutcome<OutputOf<T[K]>>;
    },
    async invoke(name, input, call = {}) {
      if (name === "admetos_approval") throw new AdmetosError("invalid_argument");
      return await send(name, input, call) as ToolOutcome;
    },
    async approval(id, call = {}) {
      const handle = checked(ApprovalHandle, id);
      // The bare legacy address could answer with product data. Never fall back to it.
      const data = await requestJson(opts, { ...common(call), url: base + "/approvals/" + handle + "/status", operation: "approval" });
      const view = ApprovalObservation.safeParse(data);
      if (!view.success) return { kind: "result_withheld" };
      if (view.data.id !== handle) invalid();
      return { kind: "approval", state: read(HeldView, view.data) };
    },
    async recordHold(id, call = {}) {
      const handle = checked(ApprovalHandle, id);
      const state = read(RecordHold, await requestJson(opts, {
        ...common(call), url: base + "/approvals/" + handle + "/record", operation: "approval",
      }));
      if (state.id !== handle) invalid();
      return state;
    },
    async resume(id, call = {}) {
      return send("admetos_approval", { id: checked(ApprovalHandle, id) }, common(call));
    },
  });
}
