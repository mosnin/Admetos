import { readAuthorityJson } from "./authority-json.js";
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
  /** Invalidate only the credential actually refused. No action retry. */
  rejected?(bearer: string): void;
}

const REFRESH_MARGIN_MS = 30_000;
const MINT_TIMEOUT_MS = 3000;
const issuerErrors = new Set(["invalid_request", "invalid_client", "invalid_target", "invalid_scope", "unauthorized_client"]);
class TokenRefused extends Error {}
type Ticket = { token: string; started: number; expires: number };
type Mint = {
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  release?: () => void;
  waiters: Set<(value: Ticket | Error) => void>;
};

export function accountsServiceToken(opts: {
  issuer: string; clientId: string; clientSecret: string; fetch?: typeof fetch; now?: () => number;
  /** Keep the initiating Worker event alive until settlement, including cancellation. */
  waitUntil?: (task: Promise<void>) => void;
}): ServiceCredential & { forget(): void } {
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  let held: Ticket | undefined;
  let inflight: Mint | undefined;
  async function mint(signal: AbortSignal): Promise<Ticket> {
    const started = now();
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
    signal.throwIfAborted();
    const json = (await readAuthorityJson(res, 64 * 1024, signal).catch(() => ({}))) as Record<string, unknown>;
    if (res.status !== 200 || typeof json?.access_token !== "string" || !/^[A-Za-z0-9._~-]{1,4096}$/.test(json.access_token) ||
        json.error !== undefined || typeof json.token_type !== "string" || json.token_type.toLowerCase() !== "bearer" ||
        (json.scope !== undefined && json.scope !== POLICY_SCOPE) ||
        typeof json.expires_in !== "number" || !Number.isSafeInteger(json.expires_in) ||
        json.expires_in < 1 || json.expires_in > 300) {
      const reason = typeof json?.error === "string" && issuerErrors.has(json.error) ? json.error : res.status;
      throw new TokenRefused("Accounts refused the service token (" + reason + ")");
    }
    const expires = started + json.expires_in * 1000;
    const at = now();
    if (at < started || expires <= at) throw new TokenRefused("Expired service token");
    return { token: json.access_token, started, expires };
  }

  function settle(batch: Mint, result: Ticket | Error) {
    // An abandoned or forgotten mint may still resolve. Never let a late
    // completion clear a newer batch or install the old credential.
    if (inflight !== batch) return;
    inflight = undefined;
    clearTimeout(batch.timer);
    batch.release?.();
    if (!(result instanceof Error)) held = result;
    for (const done of batch.waiters) done(result);
    batch.waiters.clear();
  }
  function stop(batch: Mint) {
    settle(batch, new TokenRefused("Service token refresh cancelled"));
    batch.controller.abort();
  }
  function begin(): Mint {
    const batch: Mint = {
      controller: new AbortController(), waiters: new Set(),
      timer: setTimeout(() => stop(batch), MINT_TIMEOUT_MS),
    };
    inflight = batch;
    return batch;
  }
  function start(batch: Mint) {
    // Other requests may still need this event's I/O after its own caller
    // disconnects. Register exactly once and release even on a hung fetch.
    try {
      opts.waitUntil?.(new Promise<void>(resolve => { batch.release = resolve; }));
    } catch {
      stop(batch);
      return;
    }
    if (inflight !== batch) return;
    void mint(batch.controller.signal).then(
      ticket => settle(batch, ticket),
      error => settle(batch, error instanceof TokenRefused ? error : new TokenRefused("Service token unavailable")),
    );
  }
  return {
    async bearer(signal) {
      if (signal.aborted) throw new TokenRefused("Service token request cancelled");
      const at = now();
      if (held && held.started <= at && at < held.expires - REFRESH_MARGIN_MS) return held.token;
      held = undefined;
      // No caller owns another's cancellation signal. Keep only live
      // waiters, and stop the issuer request when the last one leaves.
      const leader = !inflight;
      const batch = inflight ?? begin();
      return new Promise<string>((resolve, reject) => {
        const done = (value: Ticket | Error) => {
          signal.removeEventListener("abort", cancel);
          if (value instanceof Error) reject(value);
          else resolve(value.token);
        };
        const cancel = () => {
          if (!batch.waiters.delete(done)) return;
          done(new TokenRefused("Service token request cancelled"));
          if (!batch.waiters.size) stop(batch);
        };
        batch.waiters.add(done);
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) cancel();
        else if (leader) start(batch);
      });
    },
    rejected(bearer) {
      if (held?.token === bearer) held = undefined;
    },
    forget() {
      held = undefined;
      if (inflight) stop(inflight);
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
      const bearer = await opts.credential.bearer(signal);
      signal.throwIfAborted();
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${bearer}`,
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(traceId ? { traceparent: `00-${traceId}-${"1".padStart(16, "0")}-01` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "manual",
        signal,
      });
      if (res.status === 401 || res.status === 403) opts.credential.rejected?.(bearer);
    } catch {
      throw new ApprovalsUnavailable(signal.aborted ? "timed out" : "unreachable");
    }
    return res;
  }
  function discard(res: Response) {
    void res.body?.cancel().catch(() => undefined);
  }
  function unexpected(res: Response): never {
    discard(res);
    throw new ApprovalsUnavailable(`answered ${res.status}`);
  }
  const parsed = async (res: Response, signal: AbortSignal): Promise<ApprovalState> => {
    const value = await readAuthorityJson(res, 1024 * 1024, signal).catch(() => null);
    const p = ApprovalState.safeParse(value);
    if (!p.success || canonicalJson(value) !== canonicalJson(p.data)) throw new ApprovalsUnavailable("invalid approval");
    return p.data;
  };
  return {
    async open(input, signal) {
      const res = await call("POST", "", signal, input, input.request.context.traceId);
      if (res.status !== 201 && res.status !== 200) unexpected(res);
      const state = await parsed(res, signal);
      if (state.handle !== input.handle || state.orgId !== input.request.principal.org.id) throw new ApprovalsUnavailable("answered for another approval");
      return state;
    },
    async state(orgId, handle, signal) {
      const res = await call("GET", `/${encodeURIComponent(handle)}?org=${encodeURIComponent(orgId)}`, signal);
      if (res.status === 404) { discard(res); return null; }
      if (res.status !== 200) unexpected(res);
      const state = await parsed(res, signal);
      if (state.handle !== handle || state.orgId !== orgId) throw new ApprovalsUnavailable("answered for another approval");
      return state;
    },
    async report(orgId, handle, outcome, signal) {
      const res = await call("POST", `/${encodeURIComponent(handle)}/outcome?org=${encodeURIComponent(orgId)}`, signal, outcome, outcome.traceId);
      if (res.status !== 200 && res.status !== 204) unexpected(res);
      discard(res);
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
