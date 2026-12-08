/**
 * The card provider port (ADR 0033). The vault knows cards only through it:
 * a hosted page where the card holder adds a card, display data back, an
 * authorization that pays with a stored card, and signed webhooks. No method
 * takes or returns a card number, a security code or a full expiry.
 *
 * AgentCard is the first adapter (agentcard.ts); fake.ts is the offline one
 * the tests and local runs use. A second provider is a new adapter.
 */

/** A hosted "add a card" session the card holder opens in their own browser. */
export interface EnrollmentSession {
  sessionId: string;
  /** The provider's page. Sent to the card holder unchanged. */
  url: string;
  expiresAt: number;
}

/** A linked session names the provider's account the person used and the one card the page handed over. */
export type EnrollmentState = { status: "pending" } | { status: "expired" } | { status: "linked"; providerUserId: string; providerCardId: string | null };

/** What a provider shows about a stored card: display data only. */
export interface ProviderCard {
  providerCardId: string;
  brand: string;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
}

/**
 * The checkout the agent's browser paused: the request it was about to send
 * to the merchant's payment processor, carrying the placeholder card the
 * provider's protocol asks for, never the card holder's. Forwarded once and
 * never stored or logged.
 */
export interface ProcessorRequest {
  psp: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

export interface AuthorizeInput {
  providerUserId: string;
  providerCardId: string;
  /** `https://<merchant domain>`: the provider judges the merchant from it and from the processor request. */
  checkoutOrigin: string;
  /** Shown to the card holder. */
  description: string;
  amount: number;
  currency: string;
  request: ProcessorRequest;
  /** Categories the provider must check the merchant against; empty for any. Only sent where `categoryLocks`. */
  categories: readonly string[];
}

/** The processor's answer the agent's browser replays into its paused request. Passed through, never stored. */
export interface ProcessorResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/**
 * Where an authorization stands, in the vault's words. `unconfirmed`: the
 * provider stopped without being able to say whether money moved.
 */
export type AuthorizationStatus = "awaiting_approval" | "approved" | "declined" | "expired" | "unconfirmed";
export type ProviderDecline = "card_holder_declined" | "provider_refused" | "processor_declined" | "amount_mismatch" | "canceled";

export interface AuthorizationState {
  providerRef: string;
  status: AuthorizationStatus;
  /** Where the card holder approves, while the provider waits for them. */
  approvalUrl: string | null;
  /** Once approved. */
  response: ProcessorResponse | null;
  declineReason: ProviderDecline | null;
  /** Whether the processor's own record shows the charge: true, false, or null while nobody can say. */
  settled: boolean | null;
}

/** What a verified webhook said, in the vault's words. Anything else is acknowledged and ignored. */
export type ProviderEvent =
  /** A hosted session finished: read it for the card it handed over. */
  | { id: string; kind: "session"; sessionId: string }
  | {
      id: string;
      kind: "authorization";
      providerRef: string;
      status: "approved" | "declined" | "expired" | "unconfirmed" | "settled" | "not_settled";
      declineReason: ProviderDecline | null;
    }
  | { id: string; kind: "ignored" };

/** The provider refused the request itself (a 4xx): retrying the same request will not help. */
export class ProviderRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The authorization can no longer be cancelled: the card holder's device already started paying. */
export class AlreadyPaying extends Error {}

/** The provider asks to wait before reading this again. */
export class SlowDown extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("read again later");
  }
}

export class WebhookSignatureError extends Error {}

export interface CardProvider {
  /** Short, stable id stored on every row (`agentcard`, `fake`). */
  readonly id: string;
  /** Whether this provider's credentials act in test mode: no real money moves. */
  readonly testMode: boolean;
  /** Whether the provider can hold one payment to merchant categories. Without it a grant cannot lock categories. */
  readonly categoryLocks: boolean;
  /** Open a hosted page, on the card form, for `handle` (our opaque id for the owner). */
  startEnrollment(input: { handle: string; expiresInSeconds: number }): Promise<EnrollmentSession>;
  readEnrollment(sessionId: string): Promise<EnrollmentState>;
  /** Display data for the cards the provider's account holds. */
  listCards(providerUserId: string): Promise<ProviderCard[]>;
  authorize(input: AuthorizeInput): Promise<AuthorizationState>;
  readAuthorization(providerRef: string): Promise<AuthorizationState>;
  /** Cancel before the card is used. Throws `AlreadyPaying` when that moment has passed. Idempotent. */
  cancelAuthorization(providerRef: string): Promise<void>;
  /** End this platform's connection to the owner's provider account: links stop working and cards can no longer be charged. */
  disconnect(providerUserId: string): Promise<void>;
  /** Verify a webhook's signature on the raw body and read it. Throws `WebhookSignatureError`. */
  readWebhook(rawBody: string, headers: Headers, nowSeconds: number): Promise<ProviderEvent>;
}
