/**
 * Card top-ups behind a provider-neutral port. The wallet asks for a checkout
 * and later hears that a checkout was paid; it never learns which processor
 * ran it. Stripe is the one adapter today, built only by the composition root
 * when both its secret key and webhook secret are configured, so nothing
 * calls Stripe without configuration.
 */

export interface CheckoutInput {
  intentId: string;
  orgId: string;
  credits: number;
  amountCents: number;
  successUrl: string;
  cancelUrl: string;
}

export interface Checkout {
  url: string;
  providerRef: string;
}

/** A completed, paid checkout as the provider reports it. */
export interface CardPayment {
  intentId: string;
  /** The provider's id for the payment: the replay key. */
  providerRef: string;
  amountCents: number;
  currency: string;
}

export class WebhookSignatureError extends Error {}

export interface CardProvider {
  readonly name: string;
  createCheckout(input: CheckoutInput): Promise<Checkout>;
  /** Verify the provider's signature over the raw body. Throws `WebhookSignatureError` when it fails; null for events that are not a paid checkout. */
  parseWebhook(rawBody: string, headers: Headers): Promise<CardPayment | null>;
}

const enc = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface StripeOptions {
  secretKey: string;
  webhookSecret: string;
  fetch: typeof fetch;
  now?: () => number;
  /** Seconds a webhook signature stays acceptable. */
  toleranceSeconds?: number;
  apiBase?: string;
}

/** Stripe Checkout in payment mode, one line item priced in cents. */
export function stripeProvider(opts: StripeOptions): CardProvider {
  const now = opts.now ?? Date.now;
  const tolerance = opts.toleranceSeconds ?? 300;
  const api = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  return {
    name: "stripe",
    async createCheckout(input) {
      const form = new URLSearchParams({
        mode: "payment",
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        client_reference_id: input.intentId,
        "metadata[intent_id]": input.intentId,
        "metadata[org_id]": input.orgId,
        "payment_intent_data[metadata][intent_id]": input.intentId,
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": String(input.amountCents),
        "line_items[0][price_data][product_data][name]": `${input.credits} Admetos credits`,
      });
      const res = await opts.fetch(`${api}/v1/checkout/sessions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${opts.secretKey}`,
          "content-type": "application/x-www-form-urlencoded",
          // One checkout per intent, however often the request is retried.
          "idempotency-key": `admetos-topup-${input.intentId}`,
        },
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`stripe checkout HTTP ${res.status}`);
      const body = (await res.json()) as { id?: unknown; url?: unknown };
      if (typeof body.id !== "string" || typeof body.url !== "string") throw new Error("stripe checkout returned no session");
      return { url: body.url, providerRef: body.id };
    },
    async parseWebhook(rawBody, headers) {
      const header = headers.get("stripe-signature") ?? "";
      const parts = header.split(",").map((p) => p.trim().split("=") as [string, string]);
      const t = parts.find(([k]) => k === "t")?.[1];
      const v1 = parts.filter(([k]) => k === "v1").map(([, v]) => v);
      if (!t || !/^[0-9]{1,12}$/.test(t) || !v1.length) throw new WebhookSignatureError("missing stripe signature");
      if (Math.abs(now() / 1000 - Number(t)) > tolerance) throw new WebhookSignatureError("stripe signature outside tolerance");
      const expected = await hmacHex(opts.webhookSecret, `${t}.${rawBody}`);
      if (!v1.some((s) => constantTimeEqual(s, expected))) throw new WebhookSignatureError("bad stripe signature");

      const event = JSON.parse(rawBody) as { type?: string; data?: { object?: Record<string, unknown> } };
      if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") return null;
      const s = event.data?.object ?? {};
      if (s.payment_status !== "paid") return null;
      const intentId = typeof s.client_reference_id === "string" ? s.client_reference_id : null;
      const ref = typeof s.payment_intent === "string" ? s.payment_intent : typeof s.id === "string" ? s.id : null;
      if (!intentId || !ref || typeof s.amount_total !== "number" || typeof s.currency !== "string") return null;
      return { intentId, providerRef: `stripe:${ref}`, amountCents: s.amount_total, currency: s.currency.toUpperCase() };
    },
  };
}
