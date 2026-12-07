import {
  CREDIT_MICROS,
  PaymentPayload,
  X402_VERSION,
  formatUsd,
  type PaymentRequired,
  type PaymentRequirements,
} from "@admetos/contracts";

/**
 * x402 for the workspace wallet. The protocol shapes follow the x402 `exact`
 * scheme (Operate's implementation was the reference): a 402 body lists
 * payment requirements, the payer signs an authorization and sends it back
 * base64-encoded in `X-PAYMENT`, and a facilitator verifies and settles it.
 *
 * Fail closed: nothing settles without a configured facilitator, a real
 * receiving address and a stablecoin with at least six decimals. The built-in
 * mock facilitator moves no money and exists only behind an explicit
 * development opt-in (`X402_ALLOW_MOCK=1` with no facilitator URL).
 */

export interface X402Config {
  network: string;
  asset: string;
  assetSymbol: string;
  /** At least 6: one micro-dollar must be a whole number of atomic units. */
  assetDecimals: number;
  payTo: string;
  facilitatorUrl: string | null;
  allowMock: boolean;
  /** The billing service's public origin; intents are resources under it. */
  publicUrl: string;
}

const ZERO_EVM_ADDRESS = /^0x0{40}$/i;

/** Why x402 cannot take money right now, or null when it can. One check for the challenge route and settlement alike. */
export function configIssue(cfg: X402Config | null): string | null {
  if (!cfg) return "x402 is not configured";
  if (!cfg.facilitatorUrl && !cfg.allowMock) return "no payment facilitator is configured";
  if (cfg.facilitatorUrl && !cfg.facilitatorUrl.startsWith("https://")) return "the facilitator must be https";
  if (!cfg.payTo.trim() || ZERO_EVM_ADDRESS.test(cfg.payTo.trim())) return "no receiving address is configured";
  if (!Number.isInteger(cfg.assetDecimals) || cfg.assetDecimals < 6 || cfg.assetDecimals > 18) return "the asset must have 6 to 18 decimals";
  if (!/^https:\/\/|^http:\/\/localhost[:/]/.test(cfg.publicUrl)) return "the public URL must be https";
  return null;
}

/** Atomic asset units for an amount of micro-dollars (a USD stablecoin: one unit of the asset is one dollar). */
export function microsToAtomic(micros: number, cfg: Pick<X402Config, "assetDecimals">): string {
  return (BigInt(micros) * 10n ** BigInt(cfg.assetDecimals - 6)).toString();
}

export interface IntentForChallenge {
  id: string;
  orgId: string;
  credits: number;
  micros: number;
  amountAtomic: string;
  expiresAt: number;
}

/** Seconds the payer has to sign; the intent outlives it by a margin. */
export const PAYMENT_TIMEOUT_SECONDS = 300;

export function intentResource(cfg: X402Config, intentId: string): string {
  return `${cfg.publicUrl.replace(/\/$/, "")}/v1/x402/${intentId}`;
}

export function requirementsFor(intent: IntentForChallenge, cfg: X402Config): PaymentRequirements {
  return {
    scheme: "exact",
    network: cfg.network,
    maxAmountRequired: intent.amountAtomic,
    resource: intentResource(cfg, intent.id),
    description: `Top up ${intent.credits} credit${intent.credits === 1 ? "" : "s"} for one Admetos workspace`,
    mimeType: "application/json",
    payTo: cfg.payTo,
    maxTimeoutSeconds: PAYMENT_TIMEOUT_SECONDS,
    asset: cfg.asset,
    extra: {
      name: cfg.assetSymbol,
      version: "2",
      decimals: cfg.assetDecimals,
      credits: intent.credits,
      orgId: intent.orgId,
      intentId: intent.id,
      displayAmount: `${formatUsd(intent.credits * CREDIT_MICROS).slice(1)} ${cfg.assetSymbol}`,
    },
  };
}

export function paymentRequired(intent: IntentForChallenge, cfg: X402Config, error = "X-PAYMENT header required"): PaymentRequired {
  return { x402Version: X402_VERSION, accepts: [requirementsFor(intent, cfg)], error };
}

/** Decode `X-PAYMENT` (base64 JSON). Null when it is not a payment payload. */
export function decodePayment(header: string): PaymentPayload | null {
  if (header.length > 16_384) return null;
  try {
    const bin = atob(header.trim());
    const json = new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
    const parsed = PaymentPayload.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function encodeJson(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export type ShapeCheck = { ok: true; nonce: string; payer: string | null } | { ok: false; reason: string };

/**
 * The structural check every payment passes before any facilitator sees it,
 * real or mock. Fails closed: a missing amount, receiver or nonce is invalid,
 * never skipped. The amount must equal the intent exactly, so a payer is
 * never charged more than the credits they are granted.
 */
export function checkShape(payment: PaymentPayload, req: PaymentRequirements, nowMs: number): ShapeCheck {
  if (payment.x402Version !== X402_VERSION) return { ok: false, reason: "unsupported x402Version" };
  if (payment.scheme !== req.scheme) return { ok: false, reason: "scheme mismatch" };
  if (payment.network !== req.network) return { ok: false, reason: "network mismatch" };
  const auth = payment.payload.authorization;
  if (!auth) return { ok: false, reason: "missing authorization" };
  if (!auth.nonce) return { ok: false, reason: "missing payment nonce" };
  if (!payment.payload.signature) return { ok: false, reason: "missing signature" };
  if (auth.value === undefined) return { ok: false, reason: "missing authorized amount" };
  if (!/^[0-9]{1,78}$/.test(auth.value)) return { ok: false, reason: "invalid amount" };
  if (BigInt(auth.value) !== BigInt(req.maxAmountRequired)) return { ok: false, reason: "authorized amount does not match the top-up" };
  if (!auth.to || auth.to.toLowerCase() !== req.payTo.toLowerCase()) return { ok: false, reason: "wrong payTo address" };
  if (auth.validBefore !== undefined) {
    if (!/^[0-9]{1,20}$/.test(auth.validBefore)) return { ok: false, reason: "invalid validBefore" };
    if (Number(auth.validBefore) * 1000 <= nowMs) return { ok: false, reason: "authorization expired" };
  }
  if (auth.validAfter !== undefined) {
    if (!/^[0-9]{1,20}$/.test(auth.validAfter)) return { ok: false, reason: "invalid validAfter" };
    if (Number(auth.validAfter) * 1000 > nowMs) return { ok: false, reason: "authorization not yet valid" };
  }
  return { ok: true, nonce: `${req.network}:${auth.nonce.toLowerCase()}`, payer: auth.from ?? null };
}

export type Settlement = { ok: true; txReference: string; payer: string | null } | { ok: false; reason: string };

/** What reconciliation knows about a settlement it is asking after (ADR 0022). */
export interface SettlementQuery {
  /** `<network>:<nonce>`, as stored. */
  nonce: string;
  network: string;
  payer: string | null;
  intentId: string;
}

/**
 * A facilitator's answer about one settlement. `unknown`: it answered and
 * holds no record of settling it. A facilitator that cannot be reached
 * throws instead; that is never an answer.
 */
export type SettlementStatus = { state: "settled"; txReference: string; payer: string | null } | { state: "failed"; reason: string } | { state: "unknown" };

/**
 * The facilitator port: verify and settle one payment, and, where the
 * facilitator's protocol has a way to ask, say what became of a settlement.
 * The x402 facilitator protocol (`/verify`, `/settle`, `/supported`) has no
 * such call, so the HTTP adapter leaves `status` out and reconciliation hands
 * those settlements to an operator.
 */
export interface Facilitator {
  readonly name: string;
  settle(payment: PaymentPayload, req: PaymentRequirements): Promise<Settlement>;
  status?(query: SettlementQuery, signal: AbortSignal): Promise<SettlementStatus>;
}

/** A real x402 facilitator over HTTP: `POST /verify`, then `POST /settle`. Every call has a deadline. No status lookup: the protocol has none. */
export function httpFacilitator(url: string, fetcher: typeof fetch, timeoutMs = 20_000): Facilitator {
  const base = url.replace(/\/$/, "");
  const post = async (path: string, body: unknown) => {
    const res = await fetcher(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    });
    if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  };
  return {
    name: base,
    async settle(payment, req) {
      const body = { x402Version: X402_VERSION, paymentPayload: payment, paymentRequirements: req };
      try {
        const verify = await post("/verify", body);
        if (verify.isValid !== true) return { ok: false, reason: typeof verify.invalidReason === "string" ? verify.invalidReason : "payment invalid" };
        const settle = await post("/settle", body);
        if (settle.success !== true) return { ok: false, reason: typeof settle.errorReason === "string" ? settle.errorReason : "settlement failed" };
        const tx = typeof settle.transaction === "string" ? settle.transaction : typeof settle.txHash === "string" ? settle.txHash : null;
        if (!tx) return { ok: false, reason: "settlement returned no transaction" };
        const payer = typeof settle.payer === "string" ? settle.payer : typeof verify.payer === "string" ? verify.payer : null;
        return { ok: true, txReference: tx, payer };
      } catch (err) {
        return { ok: false, reason: `facilitator unavailable: ${err instanceof Error ? err.message : "error"}` };
      }
    },
  };
}

/** Development only: settles anything that passed `checkShape`, with a reference derived from the nonce. Moves no money. */
export function mockFacilitator(): Facilitator {
  return {
    name: "mock",
    async settle(payment) {
      const nonce = payment.payload.authorization?.nonce;
      if (!nonce) return { ok: false, reason: "missing payment nonce" };
      return { ok: true, txReference: `mock:${nonce.toLowerCase()}`, payer: payment.payload.authorization?.from ?? null };
    },
    /** The mock settles anything that reached it, so whatever it was asked to settle, it settled. */
    async status(q) {
      return { state: "settled", txReference: `mock:${q.nonce.slice(q.network.length + 1)}`, payer: q.payer };
    },
  };
}

/** The facilitator a configuration allows: a real one when a URL is set, the mock only by explicit opt-in, otherwise none. */
export function facilitatorFor(cfg: X402Config | null, fetcher: typeof fetch): Facilitator | null {
  if (configIssue(cfg)) return null;
  if (cfg!.facilitatorUrl) return httpFacilitator(cfg!.facilitatorUrl, fetcher);
  return cfg!.allowMock ? mockFacilitator() : null;
}
