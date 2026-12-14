import { RESIDENTS_URL, type AgentHold, type AgentHoldRequest, type RegistryEntry, type ResidentSkillProposalView, type ResidentTransition, type ResidentTurnView, type ResidentView } from "@admetos/contracts";

/**
 * Typed clients for always-on agents (ADR 0054) and the agent registry
 * (ADR 0055): what the Admetos app (ADRs 0050, 0051) reads and acts with.
 * Both take a person's token for the service's audience, fetched per call.
 * Every call has a deadline and carries the current trace.
 */

const DEADLINE_MS = 15_000;

export class AgentsApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function currentTraceparent(): string | undefined {
  const read = (globalThis as Record<symbol, unknown>)[Symbol.for("@admetos/sdk/trace.currentTraceparent")];
  return typeof read === "function" ? (read as () => string | undefined)() : undefined;
}

interface ClientOptions {
  url?: string;
  token: () => string | Promise<string>;
  fetch?: typeof fetch;
}

function requester(base: string, opts: ClientOptions) {
  const doFetch = opts.fetch ?? fetch;
  return async function request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const traceparent = currentTraceparent();
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await opts.token()}`,
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(traceparent ? { traceparent } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(DEADLINE_MS),
    });
    if (res.status === 204) return undefined as T;
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new AgentsApiError(res.status, json.error ?? `answered ${res.status}`);
    return json as T;
  };
}

/** The registry, served by the events service: every agent in the workspace, grouped by identity, and holds. */
export function agentRegistryClient(opts: ClientOptions & { url?: string }) {
  const request = requester((opts.url ?? "https://events.admetos.org").replace(/\/$/, ""), opts);
  return {
    list: () => request<{ agents: RegistryEntry[]; truncated: boolean }>("GET", "/v1/agents"),
    /** Pause or stop one record. A person only: an org admin, or the agent's owner. */
    hold: (req: AgentHoldRequest) => request<{ hold: AgentHold; changed: boolean }>("POST", "/v1/agents/holds", req),
    /** Release a pause. A stop is never released. */
    release: (urn: string) => request<void>("DELETE", `/v1/agents/holds?urn=${encodeURIComponent(urn)}`),
  };
}

/** Residents, served by the agent layer. */
export function residentsClient(opts: ClientOptions) {
  const request = requester((opts.url ?? RESIDENTS_URL).replace(/\/$/, ""), opts);
  const one = (id: string) => `/v1/residents/${encodeURIComponent(id)}`;
  return {
    list: () => request<{ residents: ResidentView[] }>("GET", "/v1/residents"),
    get: (id: string) => request<{ resident: ResidentView }>("GET", one(id)),
    /** A draft. `idempotencyKey` makes a retried create the same resident. */
    create: (spec: unknown, idempotencyKey?: string) => request<{ resident: ResidentView }>("POST", "/v1/residents", spec, idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    /** Replace the definition you read at `version`. */
    update: (id: string, spec: unknown, version: number) => request<{ resident: ResidentView }>("PUT", one(id), spec, { "if-match": String(version) }),
    move: (id: string, t: ResidentTransition, version?: number) => request<{ resident: ResidentView }>("POST", `${one(id)}/${t}`, undefined, version === undefined ? {} : { "if-match": String(version) }),
    summon: (id: string, note?: string) => request<{ queued: boolean }>("POST", `${one(id)}/summon`, note === undefined ? {} : { note }),
    turns: (id: string, limit = 20) => request<{ turns: ResidentTurnView[] }>("GET", `${one(id)}/turns?limit=${limit}`),
    /** Its skill proposals, newest first (ADR 0077). The people who manage it only. */
    proposals: (id: string) => request<{ proposals: ResidentSkillProposalView[] }>("GET", `${one(id)}/proposals`),
    /** Accept or dismiss one. A person only; accepting adds the skill to its definition. */
    decide: (id: string, proposal: string, decision: "accept" | "dismiss") =>
      request<{ proposal: ResidentSkillProposalView; resident: ResidentView }>("POST", `${one(id)}/proposals/${encodeURIComponent(proposal.split(":").pop()!)}/${decision}`),
  };
}
