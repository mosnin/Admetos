import {
  currentMcpApproval, McpApprovalMinimum, McpInputFields, McpSearchDetails, MCP_SEARCH_DETAIL_LIMIT, MCP_SEARCH_DETAIL_BYTES, MCP_SEARCH_RANK_WINDOWS, mergeMcpLeaders,
  McpReadCheck, McpPreparedReads, McpReadBudgetCheck, McpTicketPlanCheck, MCP_READ_GROUP_SUMMARY_META, MCP_SCOPES,
  McpOperationReport, MCP_IDEMPOTENCY_KEY, resolveMcpName, federatedToolName,
  ACCEPT_CREDENTIAL_META, CLIENT_TOOL_NAME, MCP_SEARCH_WINDOWS_META, MCP_STATELESS_VERSION, RECEIPT_ID_HEADER,
  MCP_TOOL_INVENTORY_META, MCP_INVENTORY_REPLY_BYTES,
  PolicyEffect, ReceiptId, Slug, ToolName, mcpMount, nativeMcpName, splitFederatedToolName,
} from "@admetos/contracts";
import { approvedGuide, guideUri, type GatewayGuide } from "./mcp-guide.js";
import { collectInventory, type GatewayInventory } from "./mcp-inventory.js";
export { GatewayInventoryError, type GatewayInventory, type GatewayInventoryResult, type GatewayInventoryTool } from "./mcp-inventory.js";
export type { GatewayGuide } from "./mcp-guide.js";
import type { GatewayProofs } from "./mcp-proof.js";
export { createGatewayProofs, generateGatewayProofKey, type GatewayProofs } from "./mcp-proof.js";
import { verifyWorkflow, type GatewayWorkflow, type GatewayWorkflowCheck } from "./mcp-workflows.js";
export type { GatewayWorkflow, GatewayWorkflowCheck } from "./mcp-workflows.js";
import { inspectReadList, inspectTicketPlan, snapshotTicketNames, type GatewayReadList, type GatewayReadListReport, type GatewayTicketListReport, type GatewayTicketPlanReport } from "./mcp-read-list.js";
import type { GatewayApprovalInput, GatewayResumeInput } from "./mcp-approval.js";
export type { GatewayApprovalInput, GatewayApprovalInspection, GatewayPendingChange, GatewayResumeInput, GatewayResumeResult } from "./mcp-approval.js";
import { checkChangeTime, createChangeScope, type GatewayChangeInput, type GatewayChangeSubmission } from "./mcp-change.js";
export type { GatewayChangeInput, GatewayChangeSubmission, GatewayChangeReview, GatewayChangeResult } from "./mcp-change.js";
export type { McpChangeDraft, McpChangeCheck } from "@admetos/contracts";
import { createReadPlanScope, type GatewayReadRun } from "./mcp-read-plan.js";
export type { GatewayReadReview, GatewayReadPlan, GatewayReadRun, GatewayReadRunReport } from "./mcp-read-plan.js";
export { selectPreparedReads, type GatewayReadList, type GatewayReadListReport, type GatewayTicketListReport, type GatewayTicketPlanReport } from "./mcp-read-list.js";
export {
  mcpReadPlanBudget, planMcpReadChecks, type McpReadPlan,
  scheduleMcpReadGroups, type McpReadSchedule, type McpReadWaveLimits,
  mcpReadRunCosts, planMcpReadRuns, type McpReadRunCost, type McpReadRunPlan, type McpReadRunLimits,
  mcpReadGroupBudget, mcpReadGroupCosts, planMcpReadGroups, type McpReadGroupCost, type McpReadGroupLimits, type McpReadGroupPlan,
} from "@admetos/contracts";
import { sendGroup, type GatewayReadGroup } from "./mcp-read-group.js";
export type { GatewayReadGroup } from "./mcp-read-group.js";
import { runReads, snapshotReadNames, MCP_READ_REPLY_BYTES, type GatewayReadBatch, type GatewayPreparedBatch } from "./mcp-reads.js";
export type { GatewayRead, GatewayReadBatch, GatewayPreparedBatch, GatewayReadOutcome, GatewayReadReport } from "./mcp-reads.js";
/** Only a complete check that fits offers a separate prepared group.
 * The caller must still validate each input and decide whether to act. */
export type GatewayReadBudget = McpReadBudgetCheck & { prepared?: McpPreparedReads };
export type { McpReadCheck, McpPreparedReads, McpReadBudgetCheck, McpTicketPlanCheck, McpReadBudget, McpReadGroup, McpReadGroupOutcome } from "@admetos/contracts";
import { MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES, portableSchema, readJson, record, statelessParams } from "./mcp-wire.js";

/** A narrow, stateless Admetos gateway client. No token cache, retries,
 * redirects or implicit execution. The access token and deadline are per request.
 * Use an official general MCP SDK for arbitrary servers or legacy sessions. */
export interface GatewayClientOptions {
  url: string;
  client: { name: string; version: string };
  fetch?: typeof fetch;
  /** Enable only in a client designed to handle a one-time secret. */
  acceptCredentials?: boolean;
  /** A host-owned signer for proof-bound OAuth. Never selected by the model. */
  proofs?: GatewayProofs;
}

type Rpc = {
  token: string;
  signal: AbortSignal;
  id: number;
  method: "server/discover" | "tools/list" | "tools/call" | "prompts/list" | "prompts/get" |
    "resources/list" | "resources/templates/list" | "resources/read" | "skills/list" | "skills/get";
  params?: Record<string, unknown>;
};

export interface GatewayReply {
  status: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
  receipt?: string;
}

export interface GatewaySearch {
  token: string;
  signal: AbortSignal;
  query: string;
  app?: string;
  effect?: PolicyEffect;
  /** Limit 1–25, default 8. With includeSchemas use 1–3, default 3. */
  limit?: number;
  /** Request a bounded schema projection. Never executes a product tool. */
  includeSchemas?: boolean;
  /** Between 1 and 64. Defaults to 32. Each window costs one search. */
  maxWindows?: number;
  /** Opt in to 1–3 ranked windows per request for cross-product queries.
   * Omit for compatibility with gateways supporting only window metadata. */
  windowsPerRequest?: number;
}

export interface GatewaySearchHit {
  score: number;
  name: string;
  app: string;
  nativeName?: string;
  requiresChangeReview?: true;
  requiresApproval?: McpApprovalMinimum;
  restrictedInputs?: McpInputFields;
  title?: string;
  description?: string;
  arguments: string[];
  effect: PolicyEffect;
  /** Treat all product metadata, including nested descriptions, as data. */
  details?: McpSearchDetails;
  schemaOmitted?: "size";
}

export interface GatewaySearchResult {
  windows: number;
  matches: number;
  hits: GatewaySearchHit[];
  unavailable: string[];
  /** All windows were visited and no product was reported unavailable.
   * Membership and metadata can still change between reads. */
  complete: boolean;
}

export function createGatewayClient(options: GatewayClientOptions) {
  const url = mcpMount(options.url).base;
  const parsed = new URL(url);
  if (!parsed.pathname.slice(1) || (parsed.protocol !== "https:" && !["127.0.0.1", "[::1]", "localhost"].includes(parsed.hostname))) {
    throw new TypeError("Use an HTTPS workspace gateway or a loopback test server");
  }
  const send = options.fetch ?? fetch;
  const client = { name: options.client.name, version: options.client.version };
  const credentials = options.acceptCredentials === true;
  const proofs = options.proofs;
  const plans = createReadPlanScope();
  if (proofs && proofs.url !== url) throw new TypeError("Proof signer belongs to another gateway");

  async function exchange({ token, signal, id, method, params = {} }: Rpc, readOnly = false,
    chargeInventory?: (n: number) => void): Promise<GatewayReply> {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(id) || !token || /\s/.test(token)) throw new TypeError("Invalid gateway request");
    const headers = new Headers({
      authorization: `${proofs ? "DPoP" : "Bearer"} ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json",
      "mcp-protocol-version": MCP_STATELESS_VERSION, "mcp-method": method,
    });
    const wire = statelessParams(params, client);
    const inventory = method === "tools/call" && Object.hasOwn(wire._meta, MCP_TOOL_INVENTORY_META);
    const reviewed = method === "tools/call" && (params.name === "admetos_change" ||
      (params.name === "admetos_approval" && record(params.arguments) && (params.arguments.mode === "inspect" || params.arguments.mode === "resume")) ||
      (params.name === "admetos_describe" && record(params.arguments) && Object.hasOwn(params.arguments, "previewChange")));
    if (method === "tools/call") {
      if (typeof params.name !== "string" || !CLIENT_TOOL_NAME.test(params.name)) throw new TypeError("Invalid gateway tool name");
      headers.set("mcp-name", params.name);
      // Only the host can opt in. Never take an opt-in from model arguments.
      Object.assign(wire._meta, { [ACCEPT_CREDENTIAL_META]: !readOnly && !reviewed && !inventory && credentials });
    } else if (method === "prompts/get") {
      if (typeof params.name !== "string" || !/^admetos-[a-z-]{1,80}$/.test(params.name)) throw new TypeError("Invalid Admetos prompt name");
      headers.set("mcp-name", params.name);
    } else if (method === "resources/read" || method === "skills/get") {
      if (!guideUri(params.uri, method === "resources/read")) {
        throw new TypeError("Invalid Admetos skill URI");
      }
      // The extension uses the URI in params. Only resources/read mirrors it.
      if (method === "resources/read") headers.set("mcp-name", params.uri);
    }
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params: wire });
    if (new TextEncoder().encode(body).byteLength > MAX_REQUEST_BYTES) throw new TypeError("Gateway request too large");
    if (proofs) {
      headers.set("dpop", await proofs.resourceProof(token));
      signal.throwIfAborted();
    }
    if (method === "tools/call" && params.name === "admetos_change" && record(params.arguments) &&
        typeof params.arguments.ifChangeMatches === "string") checkChangeTime(params.arguments.ifChangeMatches);
    // Refresh and proof signing can outlive the comparison.
    if (reviewed && params.name === "admetos_approval" && record(params.arguments) && params.arguments.mode === "resume" &&
        (typeof params.arguments.ifApprovalMatches !== "string" ||
         !currentMcpApproval(params.arguments.ifApprovalMatches, Date.now()))) throw new TypeError("Expired approval check");
    const response = await send(url, { method: "POST", headers, body, signal, redirect: "manual" });
    const { status } = response;
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { status };
    }
    const invalid = () => new Error("Unconfirmed gateway reply");
    // One guide is at most 16 KiB. Allow for JSON escaping and a
    // stateless envelope without accepting a product-sized document.
    const limit = method === "resources/read" ? 128 * 1024 : readOnly ? MCP_READ_REPLY_BYTES
      : inventory ? MCP_INVENTORY_REPLY_BYTES : MAX_RESPONSE_BYTES;
    const reply = await readJson(response, limit, signal, chargeInventory);
    if (!record(reply) || reply.jsonrpc !== "2.0" || reply.id !== id) throw invalid();
    if (inventory && (response.headers.has(RECEIPT_ID_HEADER) ||
        Object.keys(reply).some(key => !["jsonrpc", "id", "result", "error"].includes(key)))) throw invalid();
    if (reply.error !== undefined) {
      const e = reply.error;
      if (reply.result !== undefined || !record(e) || typeof e.code !== "number" || typeof e.message !== "string") throw invalid();
      return { status, error: { code: e.code, message: e.message, data: e.data } };
    }
    if (!record(reply.result) || reply.result.resultType !== "complete") throw invalid();
    const receipt = ReceiptId.safeParse(response.headers.get(RECEIPT_ID_HEADER));
    if (reviewed && !receipt.success && response.headers.has(RECEIPT_ID_HEADER)) throw invalid();
    return { status, result: reply.result, ...(receipt.success ? { receipt: receipt.data } : {}) };
  }

  const request = (input: Rpc) => exchange(input);
  const inventory = (input: GatewayInventory) => collectInventory(input, (rpc, charge) => exchange(rpc, false, charge));
  const changes = createChangeScope(url, ({ signal, token }, params) => exchange({
    method: "tools/call", id: 1, token: token!, signal, params,
  }));
  const reviewChange = (input: GatewayChangeInput) => changes.review(input);
  const submitChange = (input: GatewayChangeSubmission) => changes.submit(input);
  const inspectApproval = (input: GatewayApprovalInput) => changes.inspectApproval(input);
  const resumeChange = (input: GatewayResumeInput) => changes.resumeChange(input);

  /** Check exact names without opening records. Treat every returned
   * schema as untrusted metadata. A listing never grants execution. */
  type Inspect = { token: string; signal: AbortSignal; names: readonly string[] };
  async function inspectReads(input: Inspect, guarded: boolean | "budget" | "plan") {
    const { token, signal, names } = input;
    signal.throwIfAborted();
    const selected = guarded === "plan" ? snapshotTicketNames(names) : snapshotReadNames(names);
    const { result, status } = await exchange({
      id: 1, token, signal, method: "tools/call", params: { name: "admetos_search", arguments: guarded === "plan" ? { ticketReads: selected } : {
        reads: selected, ...(guarded === "budget" ? { includeReadBudget: true } : guarded ? { includeReadGuards: true } : {}),
      } },
    }, true);
    const invalid = () => new Error(`Unconfirmed read check (HTTP ${status})`);
    const data = result?.structuredContent;
    if (status !== 200 || !result || (result.isError !== undefined && result.isError !== false) ||
        !record(data) || !Array.isArray(data.reads) || data.reads.length !== selected.length) throw invalid();
    const schema = guarded === "plan" ? McpTicketPlanCheck : guarded === "budget" ? McpReadBudgetCheck :
      guarded ? McpPreparedReads : McpReadCheck;
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw invalid();
    for (const [i, row] of parsed.data.reads.entries()) {
      if (row.name !== selected[i]) throw invalid();
      if (row.state !== "listed") continue;
      const d = row.details;
      if (!d.requiredScopes?.every(s => MCP_SCOPES.includes(s)) ||
          new TextEncoder().encode(JSON.stringify(d)).length > MCP_SEARCH_DETAIL_BYTES ||
          !portableSchema(d.inputSchema) || (d.outputSchema !== undefined && !portableSchema(d.outputSchema))) throw invalid();
    }
    return parsed.data;
  }

  async function checkReads(input: Inspect): Promise<McpReadCheck> {
    const result = await inspectReads(input, false);
    if (result.readCheck !== 1) throw new Error("Unexpected read check");
    return result;
  }

  async function prepareReads(input: Inspect): Promise<McpPreparedReads> {
    const result = await inspectReads(input, true);
    if (result.readCheck !== 2) throw new Error("Unexpected conditional read check");
    return result;
  }

  async function inspectBudget(input: Inspect): Promise<McpReadBudgetCheck> {
    const result = await inspectReads(input, "budget");
    if (result.readCheck !== 3) throw new Error("Unexpected read budget check");
    return result;
  }

  async function checkReadBudget(input: Inspect): Promise<GatewayReadBudget> {
    const result = await inspectBudget(input);
    if (!result.fits) return result;
    return { ...result, prepared: { readCheck: 2, complete: true, reads: structuredClone(result.reads) } };
  }

  async function prepareReadList(input: GatewayReadList): Promise<GatewayReadListReport> {
    const { token, signal, principal, list } = input;
    return plans.remember(await inspectReadList({ signal, principal, list }, names => prepareReads({ token, signal, names })));
  }

  async function prepareTicketList(input: GatewayReadList): Promise<GatewayTicketListReport> {
    const { token, signal, principal, list } = input;
    return plans.remember(await inspectReadList({ signal, principal, list }, names => inspectBudget({ token, signal, names }), true));
  }

  async function checkTicketPlan(input: Inspect): Promise<McpTicketPlanCheck> {
    const result = await inspectReads(input, "plan");
    if (result.readCheck !== 4) throw new Error("Unexpected ticket plan check");
    return result;
  }

  async function prepareTicketPlan(input: GatewayReadList): Promise<GatewayTicketPlanReport> {
    const { token, signal, principal, list } = input;
    return plans.remember(await inspectTicketPlan({ signal, principal, list }, names => checkTicketPlan({ token, signal, names })));
  }

  async function checkWorkflow(input: GatewayWorkflow): Promise<GatewayWorkflowCheck> {
    const { token, signal } = input;
    return verifyWorkflow(url, input, names => checkReads({ token, signal, names }));
  }

  async function prepareWorkflow(input: GatewayWorkflow): Promise<GatewayWorkflowCheck> {
    const { token, signal } = input;
    return verifyWorkflow(url, input, names => prepareReads({ token, signal, names }));
  }

  /** Bounded independent product reads. No fallback to admetos_call or a
   * direct name, including when the server predates admetos_read. */
  async function sendReads(input: GatewayReadBatch, guarded: boolean) {
    const { token, signal } = input;
    if (typeof token !== "string" || !token || /\s/.test(token)) throw new TypeError("Invalid gateway request");
    return runReads(input, (id, args) => exchange({
      token, signal, id, method: "tools/call", params: { name: "admetos_read", arguments: args },
    }, true), guarded);
  }

  const readMany = (input: GatewayReadBatch) => sendReads(input, false);
  const readPrepared = (input: GatewayPreparedBatch) => sendReads(input, true);
  const runReadPlan = (input: GatewayReadRun) => plans.run(input, (args, token) => readGroup({ ...args, token }));
  function readGroup(input: GatewayReadGroup) {
    const { token, signal } = input;
    return sendGroup(input, args => exchange({
      token, signal, id: 1, method: "tools/call", params: {
        name: "admetos_read_group", arguments: args, _meta: { [MCP_READ_GROUP_SUMMARY_META]: 1 },
      },
    }, true));
  }

  /** List lazily. Limit accumulated metadata and page count, reject repeated
   * cursors, and never silently return a prefix as a complete catalog. */
  async function* pages(token: string, signal: AbortSignal) {
    const positions = new Set<string>();
    let cursor: string | undefined;
    let remaining = 8 * 1024 * 1024;
    for (let id = 1; id <= 32; id++) {
      const { result, status } = await request({ token, signal, id, method: "tools/list", params: cursor ? { cursor } : {} });
      if (!result || !Array.isArray(result.tools) || !result.tools.every(record)) throw new Error(`Invalid tools page (HTTP ${status})`);
      remaining -= new TextEncoder().encode(JSON.stringify(result)).byteLength;
      if (remaining < 0) throw new Error("Listing exceeds the client budget. Narrow the connection or use admetos_search.");
      const next = result.nextCursor;
      if (next !== undefined && (typeof next !== "string" || !next || next.length > 1024 || positions.has(next))) throw new Error("Invalid tools cursor");
      yield { tools: result.tools, meta: record(result._meta) ? result._meta : {} };
      if (!next) return;
      positions.add(next);
      cursor = next;
    }
    throw new Error("Too many pages. Narrow the connection or use admetos_search.");
  }
  /** Take top k across the live directory. A result below position k in
   * any window already has at least k predecessors overall. Never follow
   * the ordinary within-window tail. */
  async function search(input: GatewaySearch): Promise<GatewaySearchResult> {
    const { token, signal, query, app, effect, includeSchemas, limit = includeSchemas ? MCP_SEARCH_DETAIL_LIMIT : 8,
      maxWindows = 32, windowsPerRequest } = input;
    if (typeof query !== "string" || !query.trim() || query.length > 500 ||
        (app !== undefined && !Slug.safeParse(app).success) || (effect !== undefined && !PolicyEffect.safeParse(effect).success) ||
        (includeSchemas !== undefined && typeof includeSchemas !== "boolean") ||
        (windowsPerRequest !== undefined && (app !== undefined || !Number.isInteger(windowsPerRequest) ||
          windowsPerRequest < 1 || windowsPerRequest > MCP_SEARCH_RANK_WINDOWS)) ||
        !Number.isInteger(limit) || limit < 1 || limit > (includeSchemas ? MCP_SEARCH_DETAIL_LIMIT : 25) ||
        !Number.isInteger(maxWindows) || maxWindows < 1 || maxWindows > 64) throw new TypeError("Invalid search options");
    const bad = () => new Error("Unconfirmed search window. Check the gateway and restart discovery.");
    const positions = new Set<string>();
    const names = new Set<string>();
    const unavailable: string[] = [];
    let hits: GatewaySearchHit[] = [];
    let cursor: string | undefined;
    let remaining = 8 * 1024 * 1024;
    let matches = 0;
    let windows = 0;
    for (let id = 1; windows < maxWindows; id++) {
      const rankWindows = windowsPerRequest === undefined ? undefined : Math.min(windowsPerRequest, maxWindows - windows);
      const { result, status } = await request({
        token, signal, id, method: "tools/call",
        params: {
          name: "admetos_search", arguments: { query, app, effect, limit, cursor, rankWindows, ...(includeSchemas ? { includeSchemas } : {}) },
          ...(rankWindows === undefined ? { _meta: { [MCP_SEARCH_WINDOWS_META]: 1 } } : {}),
        },
      });
      if (!result || result.isError) throw new Error(`Discovery failed (HTTP ${status})`);
      remaining -= new TextEncoder().encode(JSON.stringify(result)).byteLength;
      if (remaining < 0) throw new Error("Search exceeds the client budget. Narrow by app or effect.");
      const data = result.structuredContent;
      if (!record(data) || !Array.isArray(data.tools) || typeof data.matches !== "number" ||
          !Number.isSafeInteger(data.matches) || data.matches < 0 || data.tools.length !== Math.min(limit, data.matches)) throw bad();
      matches += data.matches;
      if (!Number.isSafeInteger(matches)) throw bad();
      if (data.unavailable !== undefined) {
        if (!Array.isArray(data.unavailable) || !data.unavailable.every(v => typeof v === "string")) throw bad();
        for (const label of data.unavailable) unavailable.push(label);
      }
      let scores: unknown[], next: unknown;
      if (rankWindows === undefined) {
        const window = record(result._meta) ? result._meta[MCP_SEARCH_WINDOWS_META] : undefined;
        if (!record(window) || window.version !== 1 || !Array.isArray(window.scores) ||
            window.scores.length !== data.tools.length || data.coverage !== undefined) throw bad();
        scores = window.scores;
        next = window.next;
        if (next !== null && (data.ranking !== "per_window" || (data.matches <= limit && data.nextCursor !== next))) throw bad();
        if (next === null && data.matches <= limit && data.nextCursor !== undefined) throw bad();
        windows++;
      } else {
        const c = data.coverage;
        if (data.ranking !== "across_windows" || !record(c) || typeof c.windows !== "number" ||
            !Number.isInteger(c.windows) || c.windows < 1 || c.windows > rankWindows ||
            c.fromStart !== (windows === 0) || c.more !== (data.nextCursor !== undefined) ||
            c.complete !== (!windows && !c.more && !unavailable.length)) throw bad();
        scores = data.tools.map(t => record(t) ? t.score : undefined);
        next = c.more ? data.nextCursor : null;
        if (c.more && typeof next !== "string") throw bad();
        windows += c.windows;
      }
      const leaders: GatewaySearchHit[] = [];
      for (const [index, tool] of data.tools.entries()) {
        const score = scores[index];
        if (typeof score !== "number" || !Number.isFinite(score) || score <= 0 ||
            (index && score > leaders[index - 1]!.score) || !record(tool) || typeof tool.name !== "string" ||
            names.has(tool.name) || typeof tool.app !== "string" || (app && tool.app !== app) ||
            !Array.isArray(tool.arguments) || !tool.arguments.every(a => typeof a === "string")) throw bad();
        const split = splitFederatedToolName(tool.name);
        const declared = PolicyEffect.safeParse(tool.effect);
        const fields = tool.restrictedInputs === undefined ? undefined : McpInputFields.safeParse(tool.restrictedInputs);
        const minimum = tool.requiresApproval === undefined ? undefined : McpApprovalMinimum.safeParse(tool.requiresApproval);
        if (!split || split.appId !== tool.app || !Slug.safeParse(tool.app).success || !ToolName.safeParse(split.tool).success ||
            !declared.success || (effect && effect !== declared.data) ||
            (minimum && (!minimum.success || tool.requiresChangeReview !== true)) ||
            (fields && (!fields.success || tool.requiresChangeReview !== true)) ||
            (tool.requiresChangeReview !== undefined && (tool.requiresChangeReview !== true || declared.data === "read" || tool.nativeName !== undefined)) ||
            (tool.nativeName !== undefined && tool.nativeName !== nativeMcpName(tool.app, split.tool))) throw bad();
        names.add(tool.name);
        const projection: Pick<GatewaySearchHit, "details" | "schemaOmitted"> = {};
        if (includeSchemas) {
          if (tool.schemaOmitted === "size" && tool.details === undefined) projection.schemaOmitted = "size";
          else {
            if (tool.schemaOmitted !== undefined || !record(tool.details) ||
                new TextEncoder().encode(JSON.stringify(tool.details)).length > MCP_SEARCH_DETAIL_BYTES) throw bad();
            const detail = McpSearchDetails.safeParse(tool.details);
            if (!detail.success || !portableSchema(detail.data.inputSchema) ||
                (detail.data.outputSchema !== undefined && !portableSchema(detail.data.outputSchema)) ||
                (declared.data === "read" && (detail.data.requiresIdempotencyKey || detail.data.returnsCredential))) throw bad();
            projection.details = detail.data;
          }
        }
        leaders.push({
          ...projection,
          name: tool.name, app: tool.app, score, effect: declared.data, arguments: tool.arguments,
          ...(minimum && { requiresApproval: minimum.data }),
          ...(fields && { restrictedInputs: fields.data }),
          ...(tool.requiresChangeReview === true && { requiresChangeReview: true as const }),
          ...(typeof tool.title === "string" ? { title: tool.title } : {}),
          ...(typeof tool.description === "string" ? { description: tool.description } : {}),
          ...(typeof tool.nativeName === "string" ? { nativeName: tool.nativeName } : {}),
        });
      }
      hits = mergeMcpLeaders(hits, leaders, limit);
      if (next === null) return { hits, matches, windows, unavailable, complete: !unavailable.length };
      if (app || typeof next !== "string" || !next || next.length > 512 || positions.has(next)) throw bad();
      positions.add(next);
      cursor = next;
    }
    throw new Error("Too many search windows. Narrow by app or adjust maxWindows.");
  }
  /** Check the original key without resending a tool or exposing its
   * arguments. No result, including two missing records, authorizes a retry. */
  async function inspectOperation(input: {
    token: string; signal: AbortSignal; name: string; idempotencyKey: string;
  }): Promise<McpOperationReport> {
    const { token, signal, name, idempotencyKey } = input;
    const split = typeof name === "string" && resolveMcpName(name);
    if (!split || split.appId === "admetos" || !Slug.safeParse(split.appId).success || !ToolName.safeParse(split.tool).success ||
        typeof idempotencyKey !== "string" || !MCP_IDEMPOTENCY_KEY.test(idempotencyKey)) throw new TypeError("Invalid product operation");
    const { status, result } = await request({ token, signal, id: 1, method: "tools/call",
      params: { name: "admetos_describe", arguments: { name, idempotencyKey, checkProduct: true } },
    });
    const data = result?.structuredContent;
    if (!result || result.isError || !record(data) || data.name !== federatedToolName(split.appId, split.tool) ||
        data.app !== split.appId || data.requiresIdempotencyKey !== true) throw new Error(`Operation status unavailable (HTTP ${status})`);
    const parsed = McpOperationReport.safeParse(data.operation);
    if (!parsed.success) throw new Error("Unconfirmed operation status");
    return parsed.data;
  }

  /** Verify one approved file. The caller decides whether to show it.
   * A successful read neither loads instructions nor runs a tool. */
  async function readGuide(input: { token: string; signal: AbortSignal; approved: GatewayGuide }) {
    const { token, signal, approved } = input;
    const selected = approvedGuide(url, approved);
    const { result } = await request({ token, signal, id: 1, method: "resources/read", params: { uri: selected.uri } });
    return selected.check(result, signal);
  }

  return { request, pages, search, inventory, checkReads, checkReadBudget, prepareReads, prepareReadList, prepareTicketList, checkTicketPlan, prepareTicketPlan, checkWorkflow, prepareWorkflow,
    readMany, readPrepared, readGroup, reviewChange, submitChange, discardChange: changes.discard,
    inspectApproval, resumeChange, discardApproval: changes.discardApproval, reviewReadPlan: plans.reviewReadPlan, runReadPlan, inspectOperation, readGuide };
}
