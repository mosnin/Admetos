import { jwtVerify, type JWTVerifyGetKey } from "jose";
import {
  AgentId, ApprovalOpen, ApprovalOutcome, ApprovalState, MCP_GATEWAY_APP, POLICY_AUDIENCE,
  POLICY_SCOPE, PolicyDecision, PolicyRequest, ReceiptId, canonicalJson, mcpMount, mcpPolicyDecisionMatches,
} from "@admetos/contracts";
import { TooLarge, parseJson, utf8Chunks } from "./mcp-wire.js";

/** Trusted operations supplied by a policy owner. Each operation must use
 * the authoritative ledger and honor cancellation before committing work.
 * The gateway authenticates as a service. Its policy principal is an input
 * to evaluate, never an instruction to bypass a rule. */
export interface McpPolicyAuthority {
  policy: {
    decide(input: PolicyRequest, signal: AbortSignal): Promise<PolicyDecision>;
  };
  approvals: {
    open(input: ApprovalOpen, signal: AbortSignal): Promise<ApprovalState>;
    state(orgId: string, handle: string, signal: AbortSignal): Promise<ApprovalState | null>;
    report(orgId: string, handle: string, outcome: ApprovalOutcome, signal: AbortSignal): Promise<void>;
  };
}

export interface McpPolicyOptions extends McpPolicyAuthority {
  /** Canonical HTTPS POLICY_URL, including a mount path if configured. */
  base: string;
  issuer: string;
  /** Only the first-party gateway's confidential client at this issuer. */
  clientId: string;
  /** Supply issuerKeys(issuer) or a trusted resolver pinned to that issuer. */
  jwks: JWTVerifyGetKey;
}

const limit = 256 * 1024;
const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const empty = (status: number) => new Response(null, {
  status, headers: status === 401 ? { ...headers, "www-authenticate": "Bearer" } : headers,
});
function json(value: PolicyDecision | ApprovalState, status: number, maximum: number) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  if (bytes.length > maximum) return empty(502);
  return new Response(bytes, { status, headers: { ...headers, "content-type": "application/json" } });
}

function address(input: string) {
  try {
    const { base } = mcpMount(input);
    if (input.length <= 2048 && base.startsWith("https://") && (input === base || input === base + "/")) return base;
  } catch { /* Do not echo an invalid deployment value. */ }
  throw Error("Invalid policy service address");
}

// This closed machine-token profile matches the single-resource Accounts
// client_credentials grant. Ordinary product, user, agent and DPoP tokens
// must never acquire service authority, even on a private Worker binding.
const fields = ["app", "sub", "aud", "client_id", "azp", "scope", "iss", "iat", "exp", "jti"];
const id = /^[A-Za-z0-9._~-]{1,200}$/;
function verifier(issuer: string, client: string, keys: JWTVerifyGetKey) {
  const resolve: JWTVerifyGetKey = (header, token) => {
    if (header.alg !== "ES256" || header.typ !== "at+jwt" || typeof header.kid !== "string" ||
        !id.test(header.kid) || Object.keys(header).length !== 3) throw Error("Unexpected policy token header");
    return keys(header, token);
  };
  return async (token: string) => {
    if (token.length > 4096) return false;
    try {
      const { payload: p } = await jwtVerify(token, resolve, {
        issuer, audience: POLICY_AUDIENCE, algorithms: ["ES256"], typ: "at+jwt", requiredClaims: fields,
      });
      const now = Math.floor(Date.now() / 1000);
      return Object.keys(p).length === fields.length && p.app === MCP_GATEWAY_APP &&
        p.sub === client && p.azp === client && p.client_id === client &&
        p.aud === POLICY_AUDIENCE && p.scope === POLICY_SCOPE &&
        typeof p.jti === "string" && id.test(p.jti) &&
        Number.isSafeInteger(p.iat) && Number.isSafeInteger(p.exp) &&
        p.iat! <= now + 5 && p.exp! > now && p.exp! > p.iat! && p.exp! - p.iat! <= 300;
    } catch { return false; }
  };
}

type Route = { op: "decide" } | { op: "open" } | { op: "state" | "report"; org: string; handle: string };

function organization(value: string) {
  return value.length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value);
}

// These invariants come from the authenticated gateway caller. A service
// request cannot turn an agent into a member or supply teams for it.
function validQuestion({ principal: p, context }: PolicyRequest, traceId: string) {
  return context.traceId === traceId && organization(p.org.id) &&
    (p.kind === "person" ? p.role !== "agent" : p.role === "agent" && !p.teams && AgentId.safeParse(p.id).success);
}

function route(root: string, { method, url }: Request): Route | undefined {
  if (url.length > root.length + 4096 || !url.startsWith(root)) return;
  const path = url.slice(root.length);
  if (method === "POST" && path === "enforce") return { op: "decide" };
  if (method === "POST" && path === "approvals") return { op: "open" };
  const parts = /^approvals\/(apr_[0-9a-z]{26})(\/outcome)?\?org=([^&]+)$/.exec(path);
  if (!parts || method !== (parts[2] ? "POST" : "GET")) return;
  try {
    const org = decodeURIComponent(parts[3]!);
    if (organization(org) && encodeURIComponent(org) === parts[3]) {
      return { op: parts[2] ? "report" : "state", org, handle: parts[1]! };
    }
  } catch { /* Malformed escapes cannot select an organization. */ }
}

// Accept the gateway's compact JSON wire representation. Reject duplicate
// members, unknown fields (including nested ones) and lossy numbers before
// invoking an owner operation. Retain the original value separately to
// validate replies even if an implementation mutates its parsed input.
async function input(request: Request, signal: AbortSignal) {
  let text = "";
  for await (const chunk of utf8Chunks(request, limit, signal)) text += chunk;
  const value = parseJson(text);
  if (JSON.stringify(value) !== text) throw Error("Invalid service message");
  return value;
}
type Schema<T> = { safeParse(value: unknown): { success: false } | { success: true; data: T } };
function exact<T>(schema: Schema<T>, value: unknown): T | undefined {
  const result = schema.safeParse(value);
  if (result.success && canonicalJson(value) === canonicalJson(result.data)) return result.data;
}

function stateResponse(raw: unknown, org: string, handle: string, opening?: ApprovalOpen) {
  const state = exact(ApprovalState, raw);
  if (!state || state.orgId !== org || state.handle !== handle ||
      !state.obligations.every(rule => rule.argumentsHash === state.argumentsHash)) return empty(502);
  if (opening && (opening.request.action.argumentsHash !== state.argumentsHash ||
      opening.expiresAt !== state.expiresAt || canonicalJson(opening.obligations) !== canonicalJson(state.obligations))) {
    return empty(502);
  }
  return json(state, opening ? 201 : 200, 1024 * 1024);
}

function trace(request: Request) {
  return /^00-(?!0{32})([0-9a-f]{32})-(?!0{16})[0-9a-f]{16}-0[01]$/.exec(request.headers.get("traceparent") ?? "")?.[1];
}

async function run(
  service: McpPolicyAuthority, verify: ReturnType<typeof verifier>, request: Request, path: Route, signal: AbortSignal,
) {
  const bearer = request.headers.get("authorization")?.match(/^Bearer ([^\s,]+)$/)?.[1];
  if (!bearer) return empty(401);
  if (!await verify(bearer)) return empty(403);
  signal.throwIfAborted();
  if (path.op === "state") {
    const state = await service.approvals.state(path.org, path.handle, signal);
    return state === null ? empty(404) : stateResponse(state, path.org, path.handle);
  }
  if (request.headers.get("content-type") !== "application/json" || request.headers.has("content-encoding")) {
    return empty(415);
  }
  const traceId = trace(request);
  if (!traceId) return empty(400);
  let raw: unknown;
  try { raw = await input(request, signal); }
  catch (err) { return empty(err instanceof TooLarge ? 413 : 400); }
  signal.throwIfAborted();
  if (path.op === "decide") {
    const question = exact(PolicyRequest, raw);
    if (!question || !validQuestion(question, traceId)) return empty(400);
    const answer = exact(PolicyDecision, await service.policy.decide(question, signal));
    if (!answer || !mcpPolicyDecisionMatches(raw as PolicyRequest, answer)) return empty(502);
    return json(answer, 200, limit);
  }
  if (path.op === "open") {
    const opening = exact(ApprovalOpen, raw);
    if (!opening || !validQuestion(opening.request, traceId) || !ReceiptId.safeParse(opening.receipt.id).success ||
        !opening.obligations.every(rule => rule.argumentsHash === opening.request.action.argumentsHash)) return empty(400);
    const original = raw as ApprovalOpen;
    const reply = await service.approvals.open(opening, signal);
    return stateResponse(reply, original.request.principal.org.id, original.handle, original);
  }
  const outcome = exact(ApprovalOutcome, raw);
  if (!outcome || outcome.traceId !== traceId || (outcome.receipt && !ReceiptId.safeParse(outcome.receipt.id).success)) {
    return empty(400);
  }
  await service.approvals.report(path.org, path.handle, outcome, signal);
  return empty(204);
}

/** Wire the gateway's authenticated policy routes to an owner's existing
 * engine and approval ledger. No remote discovery, shared development
 * credential, default policy, automatic retry or client-selected callback. */
export function createMcpPolicyHandler(options: McpPolicyOptions) {
  const { policy, approvals, issuer, clientId, jwks } = options;
  const root = address(options.base) + "/api/v2/";
  address(issuer);
  if (typeof clientId !== "string" || !id.test(clientId) || typeof jwks !== "function" ||
      typeof policy?.decide !== "function" || typeof approvals?.open !== "function" ||
      typeof approvals?.state !== "function" || typeof approvals?.report !== "function") {
    throw Error("Invalid policy service configuration");
  }
  const verify = verifier(issuer, clientId, jwks);
  return async (request: Request): Promise<Response> => {
    const selected = route(root, request);
    if (!selected) return empty(404);
    if (request.signal.aborted) return empty(504);
    const timer = new AbortController();
    const signal = AbortSignal.any([request.signal, timer.signal]);
    const timeout = setTimeout(() => timer.abort(), selected.op === "decide" ? 1500 : 3000);
    let stop!: () => void;
    const aborted = new Promise<Response>(resolve => { stop = () => resolve(empty(504)); });
    signal.addEventListener("abort", stop, { once: true });
    try {
      const answer = await Promise.race([aborted, run({ policy, approvals }, verify, request, selected, signal)]);
      return signal.aborted ? empty(504) : answer;
    } catch {
      return empty(signal.aborted ? 504 : 503);
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
    }
  };
}
