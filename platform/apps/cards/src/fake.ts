import { agentcardSignature, authorizationState, eventFrom, verifyAgentcardSignature } from "./agentcard.js";
import { AlreadyPaying, ProviderRefused, WebhookSignatureError, type AuthorizeInput, type CardProvider, type ProviderCard } from "./provider.js";

/**
 * A card provider that runs offline and decides nothing on its own (ADR
 * 0036): the tests, and a local run with `CARDS_ALLOW_FAKE=1`, play the card
 * holder through it. It speaks AgentCard's shapes (sessions, authorizations,
 * signed events) through the same readers the real adapter uses, so the
 * mapping is tested without a network. It holds no card numbers: a card is
 * a brand and four digits the test chooses.
 */

/** Signs the fake's webhooks. Public on purpose: it guards nothing. */
export const FAKE_WEBHOOK_SECRET = "fake-provider-signing-key";
const FAKE_CLIENT = "fake-client";

/** What the next `authorize` does: wait for the card holder (default), pay at once, or be refused. */
export type FakeOutcome = "approval" | "autopilot" | { refuse: string } | "unreachable";

export interface FakeProvider extends CardProvider {
  /** The person finishes the hosted page and adds a card; returns the provider's ids. */
  completeEnrollment(sessionId: string, card: Omit<ProviderCard, "providerCardId">, opts?: { providerUserId?: string }): { providerUserId: string; providerCardId: string };
  expireEnrollment(sessionId: string): void;
  nextAuthorize(outcome: FakeOutcome): void;
  /** The card holder answers an authorization waiting for them. */
  decide(providerRef: string, answer: "approve" | "decline"): void;
  /** The device started sending the card: cancelling is no longer possible. */
  startPaying(providerRef: string): void;
  /** A signed delivery of an AgentCard-shaped event, as the provider would post it. */
  webhook(type: string, data: Record<string, unknown>, opts?: { id?: string; at?: number; live?: boolean }): Promise<{ body: string; headers: Headers }>;
  readonly authorizations: ReadonlyMap<string, { input: AuthorizeInput; status: string; reason: string | null; paying: boolean }>;
  readonly disconnected: readonly string[];
  readonly sessions: ReadonlyMap<string, { handle: string; status: string }>;
}

export function fakeProvider(opts: { categoryLocks?: boolean; now?: () => number } = {}): FakeProvider {
  const now = opts.now ?? Date.now;
  let seq = 0;
  const next = (prefix: string) => `${prefix}_fake${String(++seq).padStart(8, "0")}`;
  const sessions = new Map<string, { handle: string; status: "pending" | "linked" | "expired"; userId: string | null; cardId: string | null; expiresAt: number }>();
  const users = new Map<string, ProviderCard[]>();
  const byHandle = new Map<string, string>();
  const authorizations = new Map<string, { input: AuthorizeInput; status: string; reason: string | null; paying: boolean }>();
  const disconnected: string[] = [];
  let outcome: FakeOutcome = "approval";

  const read = (ref: string) => {
    const a = authorizations.get(ref);
    if (!a) throw new ProviderRefused("not_found", "unknown authorization");
    return authorizationState({
      id: ref,
      status: a.status,
      approvalUrl: a.status === "awaiting_approval" ? `https://vault.fake.invalid/authorize?id=${ref}` : null,
      reason: a.reason,
      replay_attempted: a.paying,
      response: a.status === "approved" ? { status: 200, headers: { "content-type": "application/json" }, body: `{"id":"tok_${ref}"}` } : null,
    });
  };

  return {
    id: "fake",
    testMode: true,
    categoryLocks: opts.categoryLocks ?? true,
    authorizations,
    disconnected,
    sessions,

    async startEnrollment(input) {
      const sessionId = next("vs");
      sessions.set(sessionId, { handle: input.handle, status: "pending", userId: null, cardId: null, expiresAt: now() + input.expiresInSeconds * 1000 });
      return { sessionId, url: `https://vault.fake.invalid/v?vs=${sessionId}`, expiresAt: now() + input.expiresInSeconds * 1000 };
    },

    async readEnrollment(sessionId) {
      const s = sessions.get(sessionId);
      if (!s) throw new ProviderRefused("not_found", "unknown session");
      if (s.status === "pending" && s.expiresAt <= now()) s.status = "expired";
      return s.status === "linked" ? { status: "linked", providerUserId: s.userId!, providerCardId: s.cardId } : { status: s.status };
    },

    async listCards(providerUserId) {
      if (disconnected.includes(providerUserId)) throw new ProviderRefused("connection_not_found", "not connected");
      return [...(users.get(providerUserId) ?? [])];
    },

    async authorize(input) {
      const ref = next("cauth");
      const o = outcome;
      outcome = "approval";
      if (o === "unreachable") throw new Error("fake provider unreachable");
      if (typeof o === "object") throw new ProviderRefused(o.refuse, `refused (${o.refuse})`);
      if (disconnected.includes(input.providerUserId)) throw new ProviderRefused("connection_not_found", "not connected");
      authorizations.set(ref, { input, status: o === "autopilot" ? "approved" : "awaiting_approval", reason: null, paying: o === "autopilot" });
      return read(ref);
    },

    async readAuthorization(ref) {
      return read(ref);
    },

    async cancelAuthorization(ref) {
      const a = authorizations.get(ref);
      if (!a) throw new ProviderRefused("not_found", "unknown authorization");
      if (a.paying) throw new AlreadyPaying("the device already started paying");
      if (a.status === "awaiting_approval") Object.assign(a, { status: "declined", reason: "merchant_request_aborted" });
    },

    async disconnect(providerUserId) {
      if (!disconnected.includes(providerUserId)) disconnected.push(providerUserId);
    },

    async readWebhook(rawBody, headers, nowSeconds) {
      await verifyAgentcardSignature(FAKE_WEBHOOK_SECRET, rawBody, headers.get("agentcard-signature"), nowSeconds);
      try {
        return eventFrom(JSON.parse(rawBody), { live: false, clientId: FAKE_CLIENT });
      } catch {
        throw new WebhookSignatureError("unreadable");
      }
    },

    completeEnrollment(sessionId, card, o = {}) {
      const s = sessions.get(sessionId);
      if (!s) throw new Error("unknown session");
      // A person who already has a vault links it again; a new one gets a new account.
      const providerUserId = o.providerUserId ?? byHandle.get(s.handle) ?? next("usr");
      byHandle.set(s.handle, providerUserId);
      const providerCardId = next("vc");
      users.set(providerUserId, [...(users.get(providerUserId) ?? []), { providerCardId, ...card }]);
      Object.assign(s, { status: "linked", userId: providerUserId, cardId: providerCardId });
      return { providerUserId, providerCardId };
    },

    expireEnrollment(sessionId) {
      const s = sessions.get(sessionId);
      if (s) s.status = "expired";
    },

    nextAuthorize(o) {
      outcome = o;
    },

    decide(ref, answer) {
      const a = authorizations.get(ref);
      if (!a || a.status !== "awaiting_approval") throw new Error("nothing waits for an answer");
      Object.assign(a, answer === "approve" ? { status: "approved", paying: true } : { status: "declined", reason: "user_declined" });
    },

    startPaying(ref) {
      const a = authorizations.get(ref);
      if (a) a.paying = true;
    },

    async webhook(type, data, o = {}) {
      const body = JSON.stringify({ id: o.id ?? next("evt"), type, created: Math.floor((o.at ?? now()) / 1000), livemode: o.live ?? false, data });
      return { body, headers: new Headers({ "content-type": "application/json", "agentcard-signature": await agentcardSignature(FAKE_WEBHOOK_SECRET, body, Math.floor((o.at ?? now()) / 1000)) }) };
    },
  };
}
