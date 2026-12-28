/**
 * The agent's half of a card payment (ADR 0036). An agent calls the card
 * vault's `pay` tool through the gateway; once approved, the tool answers a
 * checkout URL and a one-time token. The agent's browser pauses the
 * merchant's checkout at the payment processor with the provider's
 * placeholder card, and this module hands that paused request to the vault,
 * then reads until the card holder answers. The answer's `response` is the
 * processor's reply to replay into the paused request.
 *
 * The real card never passes through here: the card holder's device sends
 * it to the processor. Nothing in this module holds or logs card data.
 *
 *   sendCheckout     hand the paused request to the vault, once
 *   readCheckout     where the payment stands, and the processor's answer once approved
 *   waitForCheckout  read until the card holder answers or the wait ends
 */
import * as z from "zod";
import { AdmetosError } from "./http.js";
import { privateAddress, privateJson } from "./private-json.js";
import { boundedInteger, serviceBase, waitForRetry, withDeadline } from "./request-base.js";
import { encodeJson } from "./wire-json.js";
import { formatMinor, toMinorUnits, DeclineReason, PaymentId, PaymentStatus } from "@admetos/contracts";

export { formatMinor, toMinorUnits };

/** What `pay` answered: where to send the checkout, and the bearer that opens it once. */
export interface Checkout {
  checkoutUrl: string;
  checkoutToken: string;
}

/** The request the browser paused at the processor, with the provider's placeholder card in it. */
export interface PausedRequest {
  /** The processor, as the provider names it (`stripe`, `adyen`, ...). */
  psp: string;
  url: string;
  method: "POST" | "PUT" | "PATCH" | "GET";
  headers: Record<string, string>;
  body: string;
}

export interface ProcessorResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface CheckoutAnswer {
  paymentId: string;
  status: PaymentStatus;
  /** Where the card holder approves, while the provider waits for them. */
  approvalUrl: string | null;
  declineReason: DeclineReason | null;
  /** The processor's reply to replay into the paused request; set once, when the card paid. */
  response: ProcessorResponse | null;
}

export class CheckoutError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export interface CheckoutOptions {
  fetch?: typeof fetch;
  /** A host-controlled alternate deployment. Never set this from the tool result. */
  vaultOrigin?: string;
  signal?: AbortSignal;
  /** Per request. Default 15 seconds. */
  timeoutMs?: number;
}

const DEFAULT_VAULT = "https://cards.admetos.org";
const REFUSALS = new Set([
  "not_found", "invalid", "grant_ended", "card_removed", "currency_mismatch", "over_payment_limit",
  "over_period_limit", "merchant_not_allowed", "idempotency_conflict", "unsupported", "too_many",
  "checkout_closed", "already_paying", "already_paid", "in_flight", "slow_down", "provider_unavailable",
]);
const field = z.string().max(200).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
const headers = z.record(field, z.string().max(8192).regex(/^[^\x00\r\n]+$|^$/))
  .refine((h) => Object.keys(h).length <= 50);
const privateHeader = /^(?:authorization|proxy-authorization|cookie2?|set-cookie2?|x-api-key|x-admetos-agent-token)$/i;
const safeHeaders = headers.refine((h) => !Object.keys(h).some((k) => privateHeader.test(k)));
const pausedRequest = z.strictObject({
  psp: z.string().regex(/^[a-z0-9_-]{2,40}$/),
  url: z.string().max(2048), method: z.enum(["POST", "PUT", "PATCH", "GET"]),
  headers: safeHeaders, body: z.string().max(65_536),
});
const answer = z.object({
  paymentId: PaymentId, status: PaymentStatus, approvalUrl: z.string().nullable(), declineReason: DeclineReason.nullable(),
  response: z.object({
    status: z.number().int().min(100).max(599), headers: safeHeaders, body: z.string(),
  }).nullable(),
});

function invalid(): never {
  throw new CheckoutError("invalid", "Invalid vault checkout", 0);
}

/** Match the trusted deployment, payment id and exact wire path before attaching the bearer. */
function target(c: Checkout, opts: CheckoutOptions) {
  try {
    const origin = serviceBase(opts.vaultOrigin ?? DEFAULT_VAULT);
    if (origin !== new URL(origin).origin) return invalid();
    const u = privateAddress(c.checkoutUrl, origin);
    const id = u.pathname.split("/")[3];
    const token = c.checkoutToken;
    if (!id || !PaymentId.safeParse(id).success || typeof token !== "string" ||
        !/^chk_[A-Za-z0-9]{20,80}$/.test(token) || c.checkoutUrl !== `${origin}/v1/payments/${id}/checkout`) return invalid();
    return { id, url: u.href, token };
  } catch { return invalid(); }
}

function failure(error: unknown) {
  if (error instanceof CheckoutError) return error;
  const code = error instanceof AdmetosError ? error.code : "unavailable";
  return new CheckoutError(code, "Checkout " + code, error instanceof AdmetosError ? error.status ?? 0 : 0);
}

async function call(c: Checkout, init: RequestInit, opts: CheckoutOptions): Promise<CheckoutAnswer> {
  const { id, url, token } = target(c, opts);
  try {
    const { status, data, retryAfter } = await privateJson(opts.fetch ?? fetch, url, {
      ...init, signal: opts.signal,
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
    }, 1024 * 1024, opts.timeoutMs ?? 15_000, { bearer: token });
    if (status !== 200) {
      const code = typeof data.error === "string" && REFUSALS.has(data.error) ? data.error : "http_" + status;
      throw new CheckoutError(code, "Vault answered " + status, status, retryAfter || undefined);
    }
    const parsed = answer.safeParse(data);
    if (!parsed.success || parsed.data.paymentId !== id ||
        (parsed.data.response !== null && !["approved", "settled"].includes(parsed.data.status)) ||
        (parsed.data.approvalUrl !== null && parsed.data.status !== "awaiting_approval")) {
      throw new AdmetosError("invalid_response", true, status);
    }
    if (parsed.data.approvalUrl !== null) {
      try { privateAddress(parsed.data.approvalUrl); }
      catch { throw new AdmetosError("invalid_response", true, status); }
    }
    return parsed.data;
  } catch (error) { throw failure(error); }
}

/** Hand the paused request to the vault once. Strip private headers before calling. */
export async function sendCheckout(c: Checkout, request: PausedRequest, opts: CheckoutOptions = {}): Promise<CheckoutAnswer> {
  const parsed = pausedRequest.safeParse(request);
  if (!parsed.success) return invalid();
  const { psp, ...paused } = parsed.data;
  let body: string;
  try {
    privateAddress(paused.url);
    body = encodeJson({ psp, request: paused }, 1024 * 1024);
  } catch { return invalid(); }
  return call(c, { method: "POST", body }, opts);
}

/** Where a sent checkout stands, including the processor's answer once approved. */
export function readCheckout(c: Checkout, opts: CheckoutOptions = {}): Promise<CheckoutAnswer> {
  return call(c, { method: "GET" }, opts);
}

/**
 * Read until the payment leaves `awaiting_approval`. Never re-send a checkout.
 * When the next wait exceeds the budget, return the last state, if available.
 */
export async function waitForCheckout(c: Checkout, opts: CheckoutOptions & { intervalMs?: number; maxWaitMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<CheckoutAnswer> {
  try {
    const interval = Math.max(1_000, boundedInteger(opts.intervalMs ?? 3_000, 3_600_000));
    const limit = boundedInteger(opts.maxWaitMs ?? 15 * 60_000, 3_600_000);
    const until = Date.now() + limit;
    const { url, token } = target(c, opts);
    const checkout = { checkoutUrl: url, checkoutToken: token };
    return await withDeadline(limit, opts.signal, async (signal) => {
      let remaining = limit;
      let last: CheckoutAnswer | undefined;
      while (remaining > 0 && Date.now() < until) {
        signal.throwIfAborted();
        let wait = interval;
        try {
          last = await readCheckout(checkout, { ...opts, signal });
          if (last.status !== "awaiting_approval") return last;
        } catch (error) {
          if (!(error instanceof CheckoutError) || error.code !== "slow_down" || error.status !== 429) throw error;
          wait = Math.max(interval, (error.retryAfterSeconds ?? 2) * 1000);
          if (!last && (wait >= remaining || Date.now() + wait >= until)) throw error;
        }
        if (wait >= remaining || Date.now() + wait >= until) break;
        if (opts.sleep) await opts.sleep(wait);
        else await waitForRetry(wait, signal);
        remaining -= wait;
      }
      if (last) return last;
      throw new AdmetosError("deadline_exceeded");
    });
  } catch (error) { throw failure(error); }
}
