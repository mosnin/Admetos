import { requestServiceJson, type ServiceReply } from "@admetos/sdk/http";
import { gatewayGrant } from "./service-token.js";
import {
  ApprovalState,
  POLICY_AUDIENCE,
  POLICY_SCOPE,
  approvalRefused,
  approvalSatisfied,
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
  const now = opts.now ?? Date.now;
  let held: { token: string; expires: number } | undefined;
  let inflight: Promise<string> | undefined;
  let generation = 0;
  async function mint(signal: AbortSignal, epoch: number): Promise<string> {
    const issued = now();
    const form = new URLSearchParams({ grant_type: "client_credentials", resource: POLICY_AUDIENCE, scope: POLICY_SCOPE });
    const grant = await gatewayGrant(opts, form, "policy", signal);
    // Cache at most 15 minutes, counting from the start of the request.
    const expires = issued + Math.min(900, grant.expires_in) * 1000;
    if (epoch !== generation || signal.aborted || now() >= expires) throw new Error("service credential unavailable");
    held = { token: grant.access_token, expires };
    return grant.access_token;
  }
  return {
    async bearer(signal) {
      signal.throwIfAborted();
      if (held && now() < held.expires - REFRESH_MARGIN_MS) return held.token;
      // An invalidated request cannot repopulate or clear a newer cache entry.
      const epoch = generation;
      inflight ??= mint(signal, epoch).finally(() => { if (generation === epoch) inflight = undefined; });
      const token = await inflight;
      if (epoch !== generation || signal.aborted) throw new Error("service credential unavailable");
      return token;
    },
    forget() {
      generation++;
      inflight = undefined;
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
  async function call(signal: AbortSignal, handle?: string, org?: string, body?: unknown, traceId?: string): Promise<ServiceReply> {
    const path = ["api", "v2", "approvals"];
    if (handle) path.push(handle);
    if (handle && body) path.push("outcome");
    try {
      return await requestServiceJson({
        baseUrl: opts.url, path, ...(org ? { query: new URLSearchParams({ org }) } : {}),
        fetch: opts.fetch, bearer: s => opts.credential.bearer(s), signal,
        ...(body ? { json: body } : {}), empty204: !!(handle && body),
        ...(traceId ? { traceparent: `00-${traceId}-${"1".padStart(16, "0")}-01` } : {}),
      });
    } catch {
      throw new ApprovalsUnavailable(signal.aborted ? "timed out" : "no valid approval response");
    }
  }

  function parsed(reply: ServiceReply, handle: string, orgId: string): ApprovalState {
    const state = ApprovalState.safeParse(reply.data);
    if (!state.success || "error" in reply.data || state.data.handle !== handle || state.data.orgId !== orgId) {
      throw new ApprovalsUnavailable("answered for another approval or with invalid data");
    }
    return state.data;
  }
  return {
    async open(input, signal) {
      const res = await call(signal, undefined, undefined, input, input.request.context.traceId);
      if (res.status !== 201 && res.status !== 200) throw new ApprovalsUnavailable(`answered ${res.status}`);
      return parsed(res, input.handle, input.request.principal.org.id);
    },
    async state(orgId, handle, signal) {
      const res = await call(signal, handle, orgId);
      if (res.status === 404) return null;
      if (res.status !== 200) throw new ApprovalsUnavailable(`answered ${res.status}`);
      return parsed(res, handle, orgId);
    },
    async report(orgId, handle, outcome, signal) {
      const res = await call(signal, handle, orgId, outcome, outcome.traceId);
      if (res.status === 204) return;
      if (res.status !== 200 || parsed(res, handle, orgId).status !== outcome.outcome) {
        throw new ApprovalsUnavailable("outcome not confirmed");
      }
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
