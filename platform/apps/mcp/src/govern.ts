import { readJson } from "@admetos/sdk/mcp-wire";
import {
  ApprovalState,
  POLICY_AUDIENCE,
  POLICY_SCOPE,
  approvalRefused,
  approvalSatisfied,
  canonicalJson,
  requesterIds,
  type ApprovalOpen,
  type ApprovalOutcome,
  type ApprovalStatus,
  type ApprovalVote,
} from "@admetos/contracts";

/**
 * How the gateway authenticates to Govern (ADR 0026): a service token, client
 * credentials from Accounts for the gateway's own first-party client, with
 * the policy audience and `policy:decide`, kept until 30 seconds before it
 * expires. `sharedSecret` is the development fallback only: a fixed bearer
 * Govern accepts outside production.
 */
export interface ServiceCredential {
  bearer(signal: AbortSignal): Promise<string>;
}

const REFRESH_MARGIN_MS = 30_000;

export function accountsServiceToken(opts: { issuer: string; clientId: string; clientSecret: string; fetch?: typeof fetch; now?: () => number }): ServiceCredential & { forget(): void } {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  let held: { token: string; expires: number } | undefined;
  let inflight: Promise<string> | undefined;
  async function mint(signal: AbortSignal): Promise<string> {
    const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
    const res = await doFetch(`${opts.issuer.replace(/\/+$/, "")}/oauth2/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        authorization: `Basic ${btoa(`${enc(opts.clientId)}:${enc(opts.clientSecret)}`)}`,
      },
      body: new URLSearchParams({ grant_type: "client_credentials", resource: POLICY_AUDIENCE, scope: POLICY_SCOPE }).toString(),
      redirect: "manual",
      signal,
    });
    const json = (await readJson(res, 64 * 1024, signal).catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof json.access_token !== "string") throw new Error(`Accounts refused the service token: ${typeof json.error === "string" ? json.error : res.status}`);
    const ttl = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in * 1000 : 60_000;
    held = { token: json.access_token, expires: now() + ttl };
    return json.access_token;
  }
  return {
    async bearer(signal) {
      if (held && now() < held.expires - REFRESH_MARGIN_MS) return held.token;
      // One mint at a time per isolate; every waiting call shares it.
      inflight ??= mint(signal).finally(() => (inflight = undefined));
      return inflight;
    },
    forget() {
      held = undefined;
    },
  };
}

/** Development only: Govern accepts a fixed secret outside production. */
export function sharedSecret(secret: string): ServiceCredential {
  return { bearer: async () => secret };
}

/**
 * Govern's approval API, as the gateway uses it: open an approval for a held
 * call, read where it stands, and report what became of it. Govern keeps the
 * votes and publishes the card Operate turns into an Inbox task; it never
 * sees the arguments, only their hash.
 */
export interface ApprovalAuthority {
  open(input: ApprovalOpen, signal: AbortSignal): Promise<ApprovalState>;
  state(orgId: string, handle: string, signal: AbortSignal): Promise<ApprovalState | null>;
  report(orgId: string, handle: string, outcome: ApprovalOutcome, signal: AbortSignal): Promise<void>;
}

export class ApprovalsUnavailable extends Error {}

export function httpApprovals(opts: { url: string; credential: ServiceCredential; fetch?: typeof fetch }): ApprovalAuthority {
  const doFetch = opts.fetch ?? fetch;
  const base = `${opts.url.replace(/\/+$/, "")}/api/v2/approvals`;
  async function call(method: "GET" | "POST", path: string, signal: AbortSignal, body?: unknown, traceId?: string): Promise<Response> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await opts.credential.bearer(signal)}`,
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(traceId ? { traceparent: `00-${traceId}-${"1".padStart(16, "0")}-01` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "manual",
        signal,
      });
    } catch (err) {
      throw new ApprovalsUnavailable(signal.aborted ? "timed out" : `unreachable: ${err instanceof Error ? err.message : String(err)}`);
    }
    return res;
  }
  const parsed = async (res: Response, signal: AbortSignal): Promise<ApprovalState> => {
    const value = await readJson(res, 1024 * 1024, signal).catch(() => null);
    const p = ApprovalState.safeParse(value);
    if (!p.success || canonicalJson(value) !== canonicalJson(p.data)) throw new ApprovalsUnavailable("invalid approval");
    return p.data;
  };
  return {
    async open(input, signal) {
      const res = await call("POST", "", signal, input, input.request.context.traceId);
      if (res.status !== 201 && res.status !== 200) throw new ApprovalsUnavailable(`answered ${res.status}`);
      const state = await parsed(res, signal);
      if (state.handle !== input.handle || state.orgId !== input.request.principal.org.id) throw new ApprovalsUnavailable("answered for another approval");
      return state;
    },
    async state(orgId, handle, signal) {
      const res = await call("GET", `/${encodeURIComponent(handle)}?org=${encodeURIComponent(orgId)}`, signal);
      if (res.status === 404) return null;
      if (res.status !== 200) throw new ApprovalsUnavailable(`answered ${res.status}`);
      const state = await parsed(res, signal);
      if (state.handle !== handle || state.orgId !== orgId) throw new ApprovalsUnavailable("answered for another approval");
      return state;
    },
    async report(orgId, handle, outcome, signal) {
      const res = await call("POST", `/${encodeURIComponent(handle)}/outcome?org=${encodeURIComponent(orgId)}`, signal, outcome, outcome.traceId);
      if (res.status !== 200 && res.status !== 204) throw new ApprovalsUnavailable(`answered ${res.status}`);
    },
  };
}

/**
 * Govern's approval rules in process, for tests and the offline demo: votes
 * are recorded through `vote`, and an approval is approved, denied or expired
 * exactly as Govern decides it (`approvalSatisfied`, `approvalRefused`).
 */
export function memoryApprovals(opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  const states = new Map<string, ApprovalState & { requester: Set<string> }>();
  const reports: { handle: string; outcome: ApprovalOutcome }[] = [];
  const opened: ApprovalOpen[] = [];
  const view = (s: ApprovalState & { requester: Set<string> }): ApprovalState => {
    const { requester: _r, ...rest } = s;
    if (rest.status === "pending" && now() >= Date.parse(rest.expiresAt)) return { ...rest, status: "expired" };
    return structuredClone(rest);
  };
  return {
    opened,
    reports,
    async open(input: ApprovalOpen): Promise<ApprovalState> {
      opened.push(input);
      const state = {
        handle: input.handle,
        orgId: input.request.principal.org.id,
        status: "pending" as const,
        obligations: input.obligations,
        argumentsHash: input.request.action.argumentsHash,
        votes: [],
        expiresAt: input.expiresAt,
        requester: requesterIds(input.request.principal),
      };
      states.set(input.handle, state);
      return view(state);
    },
    async state(orgId: string, handle: string): Promise<ApprovalState | null> {
      const s = states.get(handle);
      return s && s.orgId === orgId ? view(s) : null;
    },
    async report(orgId: string, handle: string, outcome: ApprovalOutcome): Promise<void> {
      const s = states.get(handle);
      if (!s || s.orgId !== orgId) throw new ApprovalsUnavailable("not found");
      reports.push({ handle, outcome });
      s.status = outcome.outcome;
    },
    /** A principal answers, as an Operate task approval or close would arrive at Govern. */
    vote(handle: string, vote: ApprovalVote): ApprovalStatus {
      const s = states.get(handle)!;
      if (view(s).status !== "pending") return view(s).status;
      s.votes.push(vote);
      if (approvalRefused(s.obligations, s.votes, s.requester)) s.status = "denied";
      else if (approvalSatisfied(s.obligations, s.votes, s.requester)) s.status = "approved";
      if (s.status !== "pending") s.decidedAt = new Date(now()).toISOString();
      return s.status;
    },
  } satisfies ApprovalAuthority & Record<string, unknown>;
}
