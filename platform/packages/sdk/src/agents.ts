import * as z from "zod";
import {
  RESIDENTS_APP, RESIDENTS_URL, RESIDENT_TRANSITIONS, AgentHold, AgentHoldRequest, RegistryEntry,
  ObjectUrn, ResidentId, ResidentSpec, parseUrn,
  type ResidentSkillProposalView, type ResidentTransition, type ResidentTurnView, type ResidentView,
} from "@admetos/contracts";
import { serviceRequests } from "./service-request.js";
import { offer, resident, turn } from "./resident-view.js";
import { segment } from "./private-json.js";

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

interface ClientOptions {
  url?: string;
  token: () => string | Promise<string>;
  fetch?: typeof fetch;
}

function requester(base: string, opts: ClientOptions) {
  const request = serviceRequests({
    url: opts.url ?? base, token: opts.token, fetch: opts.fetch, timeoutMs: DEADLINE_MS,
    failure: (status, code) => new AgentsApiError(status, code),
  });
  return async function checked<T>(
    schema: z.ZodType<T>, method: string, path: string, body?: unknown, headers?: Record<string, string>, empty204 = false,
  ): Promise<T> {
    const data = await request(method, path, body, { headers, empty204 });
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new AgentsApiError(0, "invalid_response");
    return parsed.data;
  };
}

function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AgentsApiError(0, "invalid_argument");
  return result.data;
}

/** The registry served by Events. Holds require a person with authority over the selected agent. */
export function agentRegistryClient(opts: ClientOptions) {
  const request = requester("https://events.admetos.org", opts);
  return {
    list: (): Promise<{ agents: RegistryEntry[]; truncated: boolean }> =>
      request(z.object({ agents: RegistryEntry.array(), truncated: z.boolean() }), "GET", "/v1/agents"),
    /** Pause or stop one record. A person only, either an org admin or the agent's owner. */
    hold: (req: AgentHoldRequest): Promise<{ hold: AgentHold; changed: boolean }> => {
      const body = check(AgentHoldRequest, req);
      return request(z.object({ hold: AgentHold, changed: z.boolean() }).refine((r) => r.hold.urn === body.urn),
        "POST", "/v1/agents/holds", body);
    },
    /** Release a pause. A stop is never released. */
    async release(urn: string): Promise<void> {
      await request(z.strictObject({}), "DELETE", `/v1/agents/holds?urn=${encodeURIComponent(check(ObjectUrn, urn))}`, undefined, undefined, true);
    },
  };
}

const versionHeader = (n: number) => ({ "if-match": String(check(z.number().int().positive(), n)) });
const single = (id?: string) => z.object({ resident }).refine((r) => !id || r.resident.id === id);

/** Residents served by the agent layer. */
export function residentsClient(opts: ClientOptions) {
  const request = requester(RESIDENTS_URL, opts);
  const one = (id: string) => `/v1/residents/${check(ResidentId, id)}`;
  type Detail = Promise<{ resident: ResidentView }>;
  return {
    list: (): Promise<{ residents: ResidentView[] }> => request(z.object({ residents: resident.array() }), "GET", "/v1/residents"),
    get: (id: string): Detail => request(single(id), "GET", one(id)),
    /** A draft. `idempotencyKey` makes a retried create the same resident. */
    create: (spec: unknown, idempotencyKey?: string): Detail =>
      request(single(), "POST", "/v1/residents", check(ResidentSpec, spec),
        idempotencyKey === undefined ? {} : { "idempotency-key": check(z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/), idempotencyKey) }),
    /** Replace the definition you read at `version`. */
    update: (id: string, spec: unknown, version: number): Detail =>
      request(single(id), "PUT", one(id), check(ResidentSpec, spec), versionHeader(version)),
    move: (id: string, t: ResidentTransition, version?: number): Detail =>
      request(single(id), "POST", `${one(id)}/${check(z.enum(RESIDENT_TRANSITIONS), t)}`, undefined,
        version === undefined ? {} : versionHeader(version)),
    summon: (id: string, note?: string): Promise<{ queued: boolean }> =>
      request(z.object({ queued: z.boolean() }), "POST", `${one(id)}/summon`, note === undefined ? {} : { note }),
    turns: (id: string, limit = 20): Promise<{ turns: ResidentTurnView[] }> =>
      request(z.object({ turns: turn.array() }), "GET", `${one(id)}/turns?limit=${check(z.number().int().positive(), limit)}`),
    /** Its skill proposals, newest first. The people who manage it only. */
    proposals: (id: string): Promise<{ proposals: ResidentSkillProposalView[] }> =>
      request(z.object({ proposals: offer.array() }), "GET", `${one(id)}/proposals`),
    /** Accept or dismiss one. A person only. Accepting adds the skill to its definition. */
    decide: (id: string, proposal: string, decision: "accept" | "dismiss"): Promise<{ proposal: ResidentSkillProposalView; resident: ResidentView }> => {
      const urn = proposal.includes(":") ? proposal : `urn:admetos:${RESIDENTS_APP}:proposal:${proposal}`;
      const part = parseUrn(urn);
      if (part?.app !== RESIDENTS_APP || part.kind !== "proposal") throw new AgentsApiError(0, "invalid_argument");
      const schema = z.object({ proposal: offer, resident }).refine((r) => r.resident.id === id && r.proposal.proposal.id === urn);
      return request(schema, "POST", `${one(id)}/proposals/${segment(part.id)}/${check(z.enum(["accept", "dismiss"]), decision)}`);
    },
  };
}
