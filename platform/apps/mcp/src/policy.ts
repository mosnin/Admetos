import { readAuthorityJson } from "./authority-json.js";
import {
  ObjectUrn,
  POLICY_CACHE_CEILING_SECONDS,
  POLICY_VERSION,
  PolicyDecision,
  PolicyEnvironment,
  UNDECLARED_TOOL,
  callCardinality,
  callFacts,
  canonicalJson,
  floorRules,
  isIrreversibleEffect,
  isTainted,
  mcpMandateCandidate,
  type PolicyAction,
  type PolicyReason,
  type PolicyRequest,
  type ToolPolicyDeclaration,
} from "@admetos/contracts";
import type { ServiceCredential } from "./govern.js";

/**
 * The policy decision point, as the gateway uses it (ADR 0025). One question
 * per tool call, before anything is forwarded; any failure to answer, or an
 * answer the gateway cannot read, is a refusal.
 */
export interface PolicyDecisionPoint {
  decide(request: PolicyRequest, signal: AbortSignal): Promise<PolicyDecision>;
}

/** The decision point could not answer: down, slow, refused the gateway, or answered something unreadable. */
export class PolicyUnavailable extends Error {}
/** The service answered but the gateway cannot reconcile its decision. */
export class PolicyMismatch extends PolicyUnavailable {}

/**
 * Govern's decision point over HTTP: `POST <url>/api/v2/enforce` with the
 * gateway's service token (ADR 0026), the request as JSON and the request's trace.
 * A redirect is never followed; only a 200 with a decision for this very
 * request's trace is an answer.
 */
export function httpPolicy(opts: { url: string; credential: ServiceCredential; fetch?: typeof fetch }): PolicyDecisionPoint {
  const doFetch = opts.fetch ?? fetch;
  const endpoint = `${opts.url.replace(/\/+$/, "")}/api/v2/enforce`;
  return {
    async decide(request, signal) {
      let res: Response;
      try {
        const bearer = await opts.credential.bearer(signal);
        signal.throwIfAborted();
        res = await doFetch(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
            accept: "application/json",
            traceparent: `00-${request.context.traceId}-${spanId()}-01`,
          },
          body: JSON.stringify(request),
          redirect: "manual",
          signal,
        });
        if (res.status === 401 || res.status === 403) opts.credential.rejected?.(bearer);
      } catch {
        throw new PolicyUnavailable(signal.aborted ? "timed out" : "unreachable or no service token");
      }
      if (res.status !== 200) {
        void res.body?.cancel().catch(() => undefined);
        throw new PolicyUnavailable(`answered ${res.status}`);
      }
      const raw = await readAuthorityJson(res, 256 * 1024, signal).catch(() => {
        throw new PolicyUnavailable("incomplete or unreadable decision");
      });
      const parsed = PolicyDecision.safeParse(raw);
      if (!parsed.success) throw new PolicyMismatch("answered something that is not a decision");
      if (parsed.data.traceId !== request.context.traceId) throw new PolicyMismatch("answered for another request");
      if (canonicalJson(parsed.data) !== canonicalJson(raw)) throw new PolicyMismatch("unrecognized decision fields");
      if (parsed.data.obligations.some(o => o.argumentsHash !== request.action.argumentsHash)) {
        throw new PolicyMismatch("approval requirements do not match");
      }
      return parsed.data;
    },
  };
}

/**
 * The floor alone, in process, plus whatever `rule` adds, and never looser
 * than the floor. For tests and the offline demo; the Worker never uses it.
 * `requests` keeps what was asked, so a test can see it.
 */
export function memoryPolicy(
  opts: {
    rule?: (req: PolicyRequest) => { decision: "allow" | "deny" | "require_approval"; reasons: PolicyReason[] } | undefined;
    /** Whether the named mandate covers the request (Govern's check, faked). Defaults to never. */
    mandate?: (req: PolicyRequest) => boolean;
    /** Whether the principal owns the agent whose call the request takes back (Govern's registry, faked). Defaults to never. */
    owns?: (req: PolicyRequest) => boolean;
    now?: () => number;
  } = {},
) {
  const requests: PolicyRequest[] = [];
  let seq = 0;
  const point: PolicyDecisionPoint & { requests: PolicyRequest[] } = {
    requests,
    async decide(request) {
      requests.push(request);
      const situation = {
        tainted: isTainted(request.context),
        ownsAgent: Boolean(request.context.compensates) && opts.owns?.(request) === true,
      };
      const floor = floorRules(request, situation);
      const extra = floor.decision === "deny" ? undefined : opts.rule?.(request);
      let { decision, reasons, obligations } = floor;
      if (extra?.decision === "deny") ({ decision, reasons, obligations } = { decision: "deny", reasons: extra.reasons, obligations: [] });
      else if (extra?.decision === "require_approval") {
        decision = "require_approval";
        reasons = [...(floor.decision === "require_approval" ? floor.reasons : []), ...extra.reasons];
        obligations = [
          ...floor.obligations,
          { type: "approval", reason: "policy.requires_approval", count: 1, approvers: ["person"], role: "admin", distinctRoles: false, excludeRequester: true, argumentsHash: request.action.argumentsHash },
        ];
      } else if (mcpMandateCandidate(request) && floorRules(request, { ...situation, mandate: true }).decision === "allow" &&
          opts.mandate?.(request) === true) {
        decision = "allow";
        reasons = [{ code: "mandate.applied" }];
        obligations = [];
      }
      return PolicyDecision.parse({
        version: POLICY_VERSION,
        decision,
        reasons,
        obligations,
        receipt: { id: `pdr_memory_${++seq}`, at: new Date(opts.now?.() ?? Date.now()).toISOString() },
        traceId: request.context.traceId,
        maxAgeSeconds: request.context.mandate ? 0 : POLICY_CACHE_CEILING_SECONDS[decision],
      });
    },
  };
  return point;
}

/** SHA-256 of the arguments' canonical JSON, as `sha256:<hex>`. */
export async function argumentsHash(args: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(args)));
  return `sha256:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * What a call does, from the app's installed manifest and nothing the caller
 * says about it. A tool the manifest does not declare is assumed destructive
 * and irreversible. An environment read from an argument that is missing or
 * holds anything but a known name is production; a target that is not a URN
 * of this app is left out.
 */
export async function toolAction(app: string, tool: string, declared: ToolPolicyDeclaration | undefined, args: Record<string, unknown>): Promise<PolicyAction> {
  const effect = declared?.effect ?? UNDECLARED_TOOL.effect;
  const env = declared?.environment;
  const environment = typeof env === "string" ? env : env ? (PolicyEnvironment.safeParse(args[env.argument]).data ?? "production") : undefined;
  const target = declared?.target ? ObjectUrn.safeParse(args[declared.target.argument]).data : undefined;
  const facts = callFacts(declared, args);
  const cardinality = callCardinality(declared, args);
  return {
    app,
    tool,
    ...(target && target.startsWith(`urn:admetos:${app}:`) ? { target } : {}),
    effect,
    irreversible: !declared || isIrreversibleEffect(effect) || declared.irreversible === true,
    areas: [...new Set(declared?.areas ?? UNDECLARED_TOOL.areas)],
    ...(environment ? { environment } : {}),
    declared: Boolean(declared),
    argumentsHash: await argumentsHash(args),
    ...(facts ? { facts } : {}),
    ...(cardinality ? { cardinality } : {}),
  };
}

/**
 * Decisions reused for the identical request (same principal, scopes, chain,
 * tool, facts and arguments hash, no mandate named, a taint label
 * present or not, ADR 0040, and the same journaled call taken back, ADR 0032), for at most the decision's own
 * `maxAgeSeconds` and the ceiling for its kind: an approval never, a deny
 * never longer than an allow.
 */
export function decisionCache(opts: { now: () => number; max?: number }) {
  const max = opts.max ?? 1000;
  const entries = new Map<string, { expires: number; decision: PolicyDecision }>();
  const keyOf = (r: PolicyRequest) => canonicalJson([r.principal, r.action, r.context.taint ?? null, r.context.compensates ?? null]);
  return {
    get(r: PolicyRequest): PolicyDecision | undefined {
      if (r.context.mandate || r.context.approval) return;
      const key = keyOf(r);
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (hit.expires <= opts.now()) {
        entries.delete(key);
        return undefined;
      }
      return hit.decision;
    },
    set(r: PolicyRequest, d: PolicyDecision): void {
      if (r.context.mandate || r.context.approval) return;
      const seconds = Math.min(d.maxAgeSeconds, POLICY_CACHE_CEILING_SECONDS[d.decision]);
      if (seconds <= 0) return;
      if (entries.size >= max) entries.delete(entries.keys().next().value!);
      entries.set(keyOf(r), { expires: opts.now() + seconds * 1000, decision: d });
    },
  };
}

function spanId(): string {
  for (;;) {
    const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (/[^0]/.test(id)) return id;
  }
}
