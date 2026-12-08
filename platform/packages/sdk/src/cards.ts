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
import { formatMinor, toMinorUnits, type DeclineReason, type PaymentStatus } from "@admetos/contracts";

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
  /** Per request. Default 15 seconds. */
  timeoutMs?: number;
}

const CHECKOUT_PATH = /^\/v1\/payments\/[A-Za-z0-9_]{8,80}\/checkout$/;

/** Only an https checkout URL of the vault's own shape: the token goes nowhere else. */
function checkoutUrl(c: Checkout): string {
  let u: URL;
  try {
    u = new URL(c.checkoutUrl);
  } catch {
    throw new CheckoutError("invalid", "checkoutUrl is not a URL", 0);
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || !CHECKOUT_PATH.test(u.pathname)) throw new CheckoutError("invalid", "checkoutUrl is not a card vault checkout", 0);
  if (!/^chk_[A-Za-z0-9]{20,80}$/.test(c.checkoutToken)) throw new CheckoutError("invalid", "checkoutToken is not a checkout token", 0);
  return u.toString();
}

async function call(c: Checkout, init: RequestInit, opts: CheckoutOptions): Promise<CheckoutAnswer> {
  const res = await (opts.fetch ?? fetch)(checkoutUrl(c), {
    ...init,
    headers: { authorization: `Bearer ${c.checkoutToken}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
    redirect: "manual",
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  });
  const json = (await res.json().catch(() => null)) as (CheckoutAnswer & { error?: string; message?: string }) | null;
  if (res.ok && json) return json;
  const retry = Number(res.headers.get("retry-after"));
  throw new CheckoutError(json?.error ?? `http_${res.status}`, json?.message ?? `the vault answered ${res.status}`, res.status, Number.isFinite(retry) && retry > 0 ? retry : undefined);
}

/** Hand the paused request to the vault. Once: a second send is refused (`checkout_closed`). */
export function sendCheckout(c: Checkout, request: PausedRequest, opts: CheckoutOptions = {}): Promise<CheckoutAnswer> {
  const { psp, ...paused } = request;
  return call(c, { method: "POST", body: JSON.stringify({ psp, request: paused }) }, opts);
}

/** Where a sent checkout stands; `response` once the card paid. */
export function readCheckout(c: Checkout, opts: CheckoutOptions = {}): Promise<CheckoutAnswer> {
  return call(c, { method: "GET" }, opts);
}

/**
 * Read until the payment leaves `awaiting_approval`, honouring the vault's
 * slow-down, for at most `maxWaitMs` (default 15 minutes: the provider ends
 * an unanswered request then). Answers the last state read.
 */
export async function waitForCheckout(c: Checkout, opts: CheckoutOptions & { intervalMs?: number; maxWaitMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<CheckoutAnswer> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const interval = Math.max(1_000, opts.intervalMs ?? 3_000);
  const deadline = Date.now() + (opts.maxWaitMs ?? 15 * 60_000);
  for (;;) {
    let wait = interval;
    try {
      const a = await readCheckout(c, opts);
      if (a.status !== "awaiting_approval" || Date.now() >= deadline) return a;
    } catch (err) {
      if (!(err instanceof CheckoutError) || err.code !== "slow_down" || Date.now() >= deadline) throw err;
      wait = Math.max(interval, (err.retryAfterSeconds ?? 2) * 1000);
    }
    await sleep(wait);
  }
}
