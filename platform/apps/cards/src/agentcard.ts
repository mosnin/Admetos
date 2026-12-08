import { z } from "zod";
import {
  AlreadyPaying,
  ProviderRefused,
  SlowDown,
  WebhookSignatureError,
  type AuthorizationState,
  type CardProvider,
  type EnrollmentState,
  type ProviderDecline,
  type ProviderEvent,
} from "./provider.js";
import { constantTimeEqual, hmacSha256Hex } from "./util.js";

/**
 * The AgentCard Vault adapter (ADR 0033). The only file that knows AgentCard's
 * API: its token endpoint, hosted vault sessions, display data for vaulted
 * cards, checkout authorizations and signed webhooks. It uses the Vault
 * product only: a card is added on AgentCard's own page and paid with by the
 * card holder's device, so no card number, security code or expiry ever
 * reaches Admetos. AgentCard's card issuing API, which hands card details to
 * the integrator's server, is not used.
 *
 * Every call goes to one fixed https origin, follows no redirect and has a
 * deadline. Error bodies are read for their code only and never logged.
 */

export const AGENTCARD_API = "https://api.agentcard.sh";
/** Every AgentCard call gives up after this long. */
const TIMEOUT_MS = 10_000;
/** A webhook's timestamp may be this far from now. */
const WEBHOOK_TOLERANCE_SECONDS = 300;

export interface AgentcardOptions {
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  /** Production credentials: real cards, real money. Otherwise sandbox, where AgentCard issues test cards. */
  live: boolean;
  /** One of the redirect URIs registered on the credentials: where the hosted page's last button goes. */
  returnUrl?: string;
  fetch: typeof fetch;
  now?: () => number;
}

const ErrorBody = z.object({ error: z.object({ code: z.string().max(100).optional(), interval: z.number().optional() }).passthrough() }).passthrough();
const Token = z.object({ access_token: z.string().min(1), expires_in: z.number().int().positive() });
const Session = z.object({ id: z.string().min(1).max(200), url: z.string().url(), expires_at: z.string() });
const SessionRead = z.object({ status: z.enum(["pending", "linked", "expired"]), user_id: z.string().max(200).nullable().optional(), card_id: z.string().max(200).nullable().optional() });
const Cards = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1).max(200),
      brand: z.string().max(40).nullable().optional(),
      last4: z.string().regex(/^[0-9]{4}$/),
      expiry_month: z.number().int().min(1).max(12).nullable().optional(),
      expiry_year: z.number().int().min(2000).max(2200).nullable().optional(),
    }),
  ),
});
const Authorization = z.object({
  id: z.string().min(1).max(200),
  status: z.string(),
  approvalUrl: z.string().url().nullable().optional(),
  reason: z.string().nullable().optional(),
  replay_attempted: z.boolean().optional(),
  settlement: z.object({ status: z.string() }).passthrough().nullable().optional(),
  response: z.object({ status: z.number().int(), headers: z.record(z.string(), z.string()), body: z.string() }).nullable().optional(),
});

/** AgentCard's decline reasons in the vault's words. A preset's rule (merchant, category, rate) is the provider refusing. */
export function declineFrom(reason: string | null | undefined): ProviderDecline {
  switch (reason) {
    case "user_declined":
      return "card_holder_declined";
    case "amount_mismatch":
      return "amount_mismatch";
    case "processor_refused":
    case "processor_declined":
    case "intent_not_confirmable":
      return "processor_declined";
    case "merchant_request_aborted":
      return "canceled";
    default:
      return "provider_refused";
  }
}

export function authorizationState(raw: unknown): AuthorizationState {
  const a = Authorization.parse(raw);
  const settled = a.settlement?.status === "settled" ? true : a.settlement?.status === "not_settled" ? false : null;
  const base = { providerRef: a.id, approvalUrl: null, response: null, declineReason: null, settled };
  switch (a.status) {
    case "awaiting_approval":
      return { ...base, status: "awaiting_approval", approvalUrl: a.approvalUrl ?? null };
    case "approved":
      return { ...base, status: "approved", response: a.response ?? null };
    // A hosted payment form sent the card from the device: paid, with no processor answer to replay.
    case "submitted_on_device":
      return { ...base, status: "approved" };
    case "declined":
      return { ...base, status: "declined", declineReason: declineFrom(a.reason) };
    // An expiry after a device may already have sent the card is not a refusal: nobody can say yet.
    case "expired":
      return { ...base, status: a.replay_attempted ? "unconfirmed" : "expired" };
    default:
      return { ...base, status: "unconfirmed" };
  }
}

const Envelope = z.object({ id: z.string().min(1).max(200), type: z.string().max(100), livemode: z.boolean(), data: z.record(z.string(), z.unknown()) });

/** Read a verified AgentCard event. Anything the vault does not act on is `ignored`. */
export function eventFrom(raw: unknown, opts: { live: boolean; clientId: string }): ProviderEvent {
  const e = Envelope.parse(raw);
  const ignored = { id: e.id, kind: "ignored" as const };
  // A sandbox endpoint never acts on production events, nor the other way round.
  if (e.livemode !== opts.live) return ignored;
  // Every endpoint in a company receives every event: keep the ones this client started.
  const origin = (e.data.origin as { client_id?: unknown } | undefined)?.client_id;
  if (typeof origin === "string" && origin !== opts.clientId) return ignored;
  const str = (k: string) => (typeof e.data[k] === "string" ? (e.data[k] as string) : null);
  if (e.type === "vault.session_linked" || e.type === "vault.card_stored") {
    const sessionId = str("vault_session_id");
    return sessionId ? { id: e.id, kind: "session", sessionId } : ignored;
  }
  const ref = str("authorization_id");
  if (!ref || !e.type.startsWith("checkout_authorization.")) return ignored;
  const auth = (status: Extract<ProviderEvent, { kind: "authorization" }>["status"], declineReason: ProviderDecline | null = null): ProviderEvent => ({ id: e.id, kind: "authorization", providerRef: ref, status, declineReason });
  switch (e.type) {
    case "checkout_authorization.approved":
    case "checkout_authorization.submitted":
      return auth("approved");
    case "checkout_authorization.declined":
      return auth("declined", declineFrom(str("reason")));
    case "checkout_authorization.amount_mismatch":
      return auth("declined", "amount_mismatch");
    case "checkout_authorization.expired":
      return auth(e.data.replay_attempted === true ? "unconfirmed" : "expired");
    case "checkout_authorization.settled":
      return auth("settled");
    case "checkout_authorization.settlement_unconfirmed": {
      // `not_settled`: nothing was charged. `unknown`: the processor's answer stands; nothing changes here.
      const s = (e.data.settlement as { status?: unknown } | undefined)?.status;
      return s === "not_settled" ? auth("not_settled", "processor_declined") : ignored;
    }
    default:
      return ignored;
  }
}

/** `AgentCard-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`, at most five minutes old. */
export async function verifyAgentcardSignature(secret: string, rawBody: string, header: string | null, nowSeconds: number): Promise<void> {
  if (!header) throw new WebhookSignatureError("unsigned");
  const parts = new Map<string, string[]>();
  for (const p of header.split(",")) {
    const i = p.indexOf("=");
    if (i > 0) parts.set(p.slice(0, i).trim(), [...(parts.get(p.slice(0, i).trim()) ?? []), p.slice(i + 1).trim()]);
  }
  const t = parts.get("t")?.[0];
  const signatures = parts.get("v1") ?? [];
  if (!t || !/^[0-9]{1,12}$/.test(t) || !signatures.length) throw new WebhookSignatureError("malformed signature");
  if (Math.abs(nowSeconds - Number(t)) > WEBHOOK_TOLERANCE_SECONDS) throw new WebhookSignatureError("stale");
  const expected = await hmacSha256Hex(secret, `${t}.${rawBody}`);
  if (!signatures.some((s) => constantTimeEqual(s, expected))) throw new WebhookSignatureError("bad signature");
}

/** For the fake and the tests: a signature header as AgentCard sends it. */
export async function agentcardSignature(secret: string, rawBody: string, t: number): Promise<string> {
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${rawBody}`)}`;
}

export function agentcardProvider(opts: AgentcardOptions): CardProvider {
  const now = opts.now ?? Date.now;
  let token: { value: string; until: number } | undefined;

  async function call(path: string, init: { method: string; body?: unknown; authorized?: boolean; form?: URLSearchParams }): Promise<{ status: number; json: unknown }> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (init.form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      headers.authorization = `Basic ${btoa(`${encodeURIComponent(opts.clientId)}:${encodeURIComponent(opts.clientSecret)}`)}`;
    } else if (init.authorized !== false) {
      headers.authorization = `Bearer ${await bearer()}`;
    }
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const res = await opts.fetch(`${AGENTCARD_API}${path}`, {
      method: init.method,
      headers,
      ...(init.form ? { body: init.form.toString() } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) throw new Error(`AgentCard answered a redirect (${res.status})`);
    const json: unknown = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  /** A 2xx body, or the right error for the rest. */
  function body(r: { status: number; json: unknown }): unknown {
    if (r.status >= 200 && r.status < 300) return r.json;
    const err = ErrorBody.safeParse(r.json);
    const code = err.success ? (err.data.error.code ?? `http_${r.status}`) : `http_${r.status}`;
    if (r.status === 401) token = undefined;
    if (code === "slow_down") throw new SlowDown(Math.max(1, Math.ceil(err.success ? (err.data.error.interval ?? 2) : 2)));
    if (code === "outcome_unknown") throw new AlreadyPaying("the card holder's device already started paying");
    if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) throw new ProviderRefused(code, `AgentCard refused the request (${code})`);
    throw new Error(`AgentCard HTTP ${r.status} (${code})`);
  }

  async function bearer(): Promise<string> {
    if (token && token.until > now()) return token.value;
    const t = Token.parse(body(await call("/api/v2/oauth/token", { method: "POST", form: new URLSearchParams({ grant_type: "client_credentials" }) })));
    token = { value: t.access_token, until: now() + Math.max(0, t.expires_in - 60) * 1000 };
    return t.access_token;
  }

  return {
    id: "agentcard",
    testMode: !opts.live,
    // Presets judge categories per card, not per payment, so a grant cannot lock them with AgentCard.
    categoryLocks: false,

    async startEnrollment(input) {
      // An open session: a person who already has a vault signs in with their passkey and links it, never a second vault.
      const s = Session.parse(
        body(
          await call("/api/v2/vault_sessions", {
            method: "POST",
            body: { external_user_id: input.handle, steps: ["card"], expires_in: input.expiresInSeconds, ...(opts.returnUrl ? { return_url: opts.returnUrl } : {}) },
          }),
        ),
      );
      return { sessionId: s.id, url: s.url, expiresAt: Date.parse(s.expires_at) || now() + input.expiresInSeconds * 1000 };
    },

    async readEnrollment(sessionId): Promise<EnrollmentState> {
      const s = SessionRead.parse(body(await call(`/api/v2/vault_sessions/${encodeURIComponent(sessionId)}`, { method: "GET" })));
      if (s.status === "linked" && s.user_id) return { status: "linked", providerUserId: s.user_id, providerCardId: s.card_id ?? null };
      return { status: s.status === "expired" ? "expired" : "pending" };
    },

    async listCards(providerUserId) {
      const r = Cards.parse(body(await call(`/api/v2/vault_cards?user_id=${encodeURIComponent(providerUserId)}`, { method: "GET" })));
      return r.data.map((c) => ({ providerCardId: c.id, brand: c.brand || "card", last4: c.last4, expMonth: c.expiry_month ?? null, expYear: c.expiry_year ?? null }));
    },

    async authorize(input) {
      return authorizationState(
        body(
          await call("/api/v2/checkout/authorizations", {
            method: "POST",
            body: {
              user: input.providerUserId,
              card_id: input.providerCardId,
              merchant: new URL(input.checkoutOrigin).host,
              checkout_origin: input.checkoutOrigin,
              amount: input.amount,
              currency: input.currency.toLowerCase(),
              psp: input.request.psp,
              request: { url: input.request.url, method: input.request.method, headers: input.request.headers, body: input.request.body },
              // The card holder sees what the agent says it is paying for, labelled as sent by Admetos.
              line_items: [{ title: input.description, quantity: 1, amount: input.amount }],
            },
          }),
        ),
      );
    },

    async readAuthorization(providerRef) {
      return authorizationState(body(await call(`/api/v2/checkout/authorizations/${encodeURIComponent(providerRef)}`, { method: "GET" })));
    },

    async cancelAuthorization(providerRef) {
      body(await call(`/api/v2/checkout/authorizations/${encodeURIComponent(providerRef)}/cancel`, { method: "POST", body: {} }));
    },

    async disconnect(providerUserId) {
      try {
        body(await call(`/api/v2/vault_users/${encodeURIComponent(providerUserId)}/connection`, { method: "DELETE" }));
      } catch (err) {
        // Never connected, or already disconnected: nothing is left to end.
        if (err instanceof ProviderRefused && err.code === "connection_not_found") return;
        throw err;
      }
    },

    async readWebhook(rawBody, headers, nowSeconds) {
      await verifyAgentcardSignature(opts.webhookSecret, rawBody, headers.get("agentcard-signature"), nowSeconds);
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw new WebhookSignatureError("not JSON");
      }
      return eventFrom(parsed, { live: opts.live, clientId: opts.clientId });
    },
  };
}
