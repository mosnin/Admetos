/**
 * Installed application backend only. The host owns the price, verified actor,
 * durable work claim and installation. Neither a stored request nor a receipt
 * authorizes starting a provider job. See docs/sdk/v1/meter.md.
 */
import * as z from "zod";
import { BILLING_AUDIENCE, GrantRevision } from "@admetos/contracts";
import {
  MeterRequest,
  MeterReply,
  MeterRefusal,
  meterBinding,
  meterMatches,
  meterRefusalMatches,
  type MeterAction,
  type MeterHold,
  type MeterObservation,
  type MeterRecord,
} from "@admetos/contracts/meter";
import { activeTraceparent, formatTraceparent, startTrace } from "./context.js";
import { AdmetosError, PRIVATE_FETCH, readUtf8 } from "./http.js";
import {
  boundedInteger,
  deadline,
  encodeJson,
  httpCode,
  parseJson,
  retryAfter,
  serviceBase,
  type CallOptions,
} from "./transport.js";

export { AdmetosError, type CallOptions } from "./transport.js";
export type { MeterAction, MeterEntry, MeterHold, MeterObservation, MeterRecord } from "@admetos/contracts/meter";

/** Ask Accounts for only this resource and scope using appToken. */
export const METER_GRANT = Object.freeze({ resource: BILLING_AUDIENCE, scopes: Object.freeze(["wallet:charge"] as const) });

/** Store privately and immutably with the product operation before submitting. Contains no bearer. */
export interface MeterPlan {
  readonly format: 1;
  readonly baseUrl: string;
  readonly grant: Readonly<GrantRevision>;
  readonly request: Readonly<Omit<MeterRequest, "action">> & { readonly action: Readonly<MeterRequest["action"]> };
}

export type MeterSubmission =
  | (MeterRecord & { replayed: boolean })
  | { state: "current"; hold: MeterHold }
  | { state: "refused"; code: MeterRefusal["error"] };

export interface MeterCheck {
  readonly mode: "inspect" | "submit";
  readonly phase: "beforeToken" | "beforeRequest" | "afterResponse";
  readonly plan: MeterPlan;
}

export interface ProductMeterOptions {
  /** Billing service base from trusted configuration. */
  baseUrl: string;
  appId: string;
  /** Stable workspace identifier, never a slug. */
  orgId: string;
  /** Verified Govern agent, or explicitly null for direct product usage. */
  agentId: string | null;
  grant: GrantRevision;
  /** Pure current decision. Check the entire plan against the authorized job and live installation. */
  authorize(check: MeterCheck, signal: AbortSignal): boolean | Promise<boolean>;
  token(signal: AbortSignal): string | Promise<string>;
  fetch?: typeof fetch;
  /** Total call deadline, including local decisions, token and reply. Default 10 s. */
  timeoutMs?: number;
  /** Per client, per mode. Default 4, maximum 64. A stuck send keeps its place after timeout. */
  maxPending?: number;
}

export interface ProductMeter {
  /** Normalize defaults and take a snapshot without network I/O. */
  prepare(action: MeterAction): MeterPlan;
  /** Check a private saved plan against this client's binding. Does not authorize spending. */
  restore(saved: unknown): MeterPlan;
  /** One observation. An unseen operation could still land. */
  inspect(plan: MeterPlan, options?: CallOptions): Promise<MeterObservation>;
  /** At most one submission per call. A refusal applies to this attempt alone. */
  submit(plan: MeterPlan, options?: CallOptions): Promise<MeterSubmission>;
}

const Scope = MeterRequest.omit({ action: true });
const Stored = z.strictObject({
  format: z.literal(1),
  baseUrl: z.string().min(1).max(2048),
  grant: GrantRevision,
  request: MeterRequest,
});
const limit = 16 * 1024;
type Mode = MeterCheck["mode"];
function invalid(): never {
  throw new AdmetosError("invalid_argument");
}

function binding(o: ProductMeterOptions) {
  try {
    const baseUrl = typeof o.baseUrl === "string" ? serviceBase(o.baseUrl) : invalid();
    if (
      baseUrl.length > 2048 ||
      typeof o.authorize !== "function" ||
      typeof o.token !== "function" ||
      (o.fetch !== undefined && typeof o.fetch !== "function")
    )
      invalid();
    return {
      baseUrl,
      grant: GrantRevision.parse(o.grant),
      scope: Scope.parse({ meterVersion: 1, appId: o.appId, orgId: o.orgId, agentId: o.agentId }),
      max: boundedInteger(o.maxPending ?? 4, 64),
      timeout: boundedInteger(o.timeoutMs ?? 10_000, 120_000),
      token: o.token.bind(o),
      authorize: o.authorize.bind(o),
      send: o.fetch ?? globalThis.fetch,
    };
  } catch {
    return invalid();
  }
}

function locks(a: MeterAction): string[] {
  if (a.kind === "release") return ["hold:" + a.holdId];
  const key = "key:" + a.idempotencyKey;
  return a.kind === "capture" ? [key, "hold:" + a.holdId] : [key];
}

function discard(r: Response) {
  void r.body?.cancel().catch(() => {});
}

async function decode(
  r: Response,
  mode: Mode,
  plan: MeterPlan,
  digest: string,
  traceId: string,
  signal: AbortSignal
): Promise<MeterSubmission | MeterObservation> {
  const status = r.status;
  const denial = !r.ok;
  const failed = () => new AdmetosError(httpCode(status), true, status, retryAfter(r.headers.get("retry-after")), traceId);
  const bad = () => new AdmetosError("invalid_response", true, status, undefined, traceId);
  if (denial && (mode !== "submit" || ![402, 403, 409].includes(status))) {
    discard(r);
    throw failed();
  }
  if (r.redirected || r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    discard(r);
    throw denial ? failed() : bad();
  }
  let body: unknown;
  try {
    body = parseJson(await readUtf8(r, limit, signal));
  } catch {
    throw denial ? failed() : bad();
  }
  const replay = r.headers.get("idempotent-replayed");
  if (denial) {
    const refusal = MeterRefusal.safeParse(body);
    if (!refusal.success) throw failed();
    const { binding, error } = refusal.data;
    if (replay !== null || binding !== digest || !meterRefusalMatches(plan.request.action, error, status)) throw bad();
    return { state: "refused", code: error };
  }
  const parsed = MeterReply.safeParse(body);
  if (!parsed.success || parsed.data.binding !== digest || !meterMatches(plan.request, parsed.data.observation)) throw bad();
  const result = parsed.data.observation;
  if (mode === "inspect") {
    if (status !== 200 || replay !== null) throw bad();
    return result;
  }
  if (result.state === "current") {
    if (status !== 200 || result.hold.state === "open" || (replay !== null && replay !== "true")) throw bad();
    return result;
  }
  if (result.state !== "recorded") throw bad();
  if (status === 201 && replay === null) return { ...result, replayed: false };
  if (status === 200 && replay === "true") return { ...result, replayed: true };
  throw bad();
}

export function productMeter(options: ProductMeterOptions): ProductMeter {
  const { baseUrl, grant, scope, max, timeout, token, authorize, send } = binding(options);
  const pending = { inspect: 0, submit: 0 };
  const active = new Set<string>();

  function restore(value: unknown): MeterPlan {
    let saved: z.infer<typeof Stored>;
    try {
      // No live references to caller-owned objects survive this boundary.
      saved = Stored.parse(JSON.parse(encodeJson(value, limit + 8192)));
      encodeJson(saved.request, limit);
    } catch {
      return invalid();
    }
    const r = saved.request;
    if (saved.baseUrl !== baseUrl || r.appId !== scope.appId || r.orgId !== scope.orgId || r.agentId !== scope.agentId)
      invalid();
    if (saved.grant.installationId !== grant.installationId || saved.grant.revision !== grant.revision) {
      throw new AdmetosError("precondition_failed");
    }
    Object.freeze(saved.grant);
    Object.freeze(r.action);
    Object.freeze(r);
    return Object.freeze(saved);
  }

  function call(mode: "inspect", plan: MeterPlan, opts?: CallOptions): Promise<MeterObservation>;
  function call(mode: "submit", plan: MeterPlan, opts?: CallOptions): Promise<MeterSubmission>;
  async function call(mode: Mode, plan: MeterPlan, opts?: CallOptions): Promise<MeterObservation | MeterSubmission> {
    const saved = restore(plan);
    const keys = mode === "submit" ? locks(saved.request.action) : [];
    if (pending[mode] >= max || keys.some((k) => active.has(k))) throw new AdmetosError("capacity_exhausted");
    const trace = startTrace(opts?.traceparent ?? activeTraceparent());
    const { traceId } = trace;
    let sent = false;
    try {
      return await deadline(opts?.timeoutMs ?? timeout, opts?.signal, async (signal) => {
        pending[mode]++;
        for (const k of keys) active.add(k);
        async function check(phase: MeterCheck["phase"]) {
          signal.throwIfAborted();
          let allowed = false;
          try {
            allowed = (await authorize(Object.freeze({ mode, plan: saved, phase }), signal)) === true;
          } catch {
            // The host's authorization error can contain private information.
          }
          signal.throwIfAborted();
          if (!allowed) throw new AdmetosError("forbidden", sent, undefined, undefined, traceId);
        }
        try {
          const digest = await meterBinding(saved.request);
          await check("beforeToken");
          let bearer: string;
          try {
            bearer = await token(signal);
          } catch {
            throw new AdmetosError("unauthenticated");
          }
          signal.throwIfAborted();
          if (typeof bearer !== "string" || !bearer || /[^\x21-\x7e]/.test(bearer)) throw new AdmetosError("unauthenticated");
          await check("beforeRequest");
          signal.throwIfAborted();
          const init: RequestInit = {
            ...PRIVATE_FETCH,
            method: "POST",
            body: encodeJson(saved.request, limit),
            signal,
            headers: {
              accept: "application/json",
              "content-type": "application/json",
              authorization: "Bearer " + bearer,
              traceparent: formatTraceparent(trace),
            },
          };
          let r: Response;
          try {
            sent = true;
            r = await send(baseUrl + "/v1/meter/" + mode, init);
          } catch {
            throw new AdmetosError("unavailable", true);
          }
          if (signal.aborted) {
            discard(r);
            signal.throwIfAborted();
          }
          const result = await decode(r, mode, saved, digest, traceId, signal);
          await check("afterResponse");
          return result;
        } finally {
          pending[mode]--;
          for (const k of keys) active.delete(k);
        }
      });
    } catch (error) {
      if (error instanceof AdmetosError) throw new AdmetosError(error.code, sent, error.status, error.retryAfterMs, traceId);
      throw new AdmetosError("unavailable", sent, undefined, undefined, traceId);
    }
  }

  return Object.freeze({
    prepare: (action: MeterAction) => restore({ format: 1, baseUrl, grant, request: { ...scope, action } }),
    restore,
    inspect: (plan: MeterPlan, opts?: CallOptions) => call("inspect", plan, opts),
    submit: (plan: MeterPlan, opts?: CallOptions) => call("submit", plan, opts),
  });
}
