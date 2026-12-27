import { pruneMcpCommands } from "@admetos/sdk/mcp";
import { WorkerEntrypoint } from "cloudflare:workers";
import { ADMETOS_ISSUER, CARDS_AUDIENCE, CARDS_PAY_SCOPE, type CardOwner, type GrantLimits } from "@admetos/contracts";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { durableObjectLimiter, memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { agentcardProvider } from "./agentcard.js";
import { createApp } from "./app.js";
import { fakeProvider } from "./fake.js";
import { drainOutbox, httpBusPublisher, pruneOutbox, type BusPublisher } from "./outbox.js";
import type { CardProvider } from "./provider.js";
import { vaultService } from "./service.js";
import { sweep, type Vault } from "./vault.js";

export { RateLimitCounter } from "@admetos/sdk/ratelimit";

const log = createLogger("cards");
// Outbound calls (AgentCard, Accounts, the bus) carry the current trace on.
const outbound = tracedFetch((i, init) => fetch(i, init));

/**
 * Composition root: the only place that names AgentCard. Without its three
 * secrets the vault has no provider and refuses everything card related;
 * `CARDS_ALLOW_FAKE=1` (local development only) runs it against the offline
 * fake instead. Without the vault's own client credentials and the bus URL,
 * events wait in the outbox.
 */
export interface Env extends TracingEnv {
  DB: D1Database;
  ISSUER: string;
  /** This service's public origin: checkout URLs are under it. */
  PUBLIC_URL: string;
  AGENTCARD_CLIENT_ID?: string;
  AGENTCARD_CLIENT_SECRET?: string;
  AGENTCARD_WEBHOOK_SECRET?: string;
  /** "1" with production credentials: real cards and money. Anything else is AgentCard's sandbox. */
  AGENTCARD_LIVE?: string;
  /** A redirect URI registered on the AgentCard credentials, where the hosted page's last button goes. */
  AGENTCARD_RETURN_URL?: string;
  /** "1" runs the vault against the offline fake provider. Development only, never deployed. */
  CARDS_ALLOW_FAKE?: string;
  CARDS_CLIENT_ID?: string;
  CARDS_CLIENT_SECRET?: string;
  EVENTS_URL?: string;
  RATE_LIMITER?: DurableObjectNamespace;
}

let fake: CardProvider | undefined;

function providerFor(env: Env): CardProvider | null {
  if (env.AGENTCARD_CLIENT_ID && env.AGENTCARD_CLIENT_SECRET && env.AGENTCARD_WEBHOOK_SECRET) {
    return agentcardProvider({
      clientId: env.AGENTCARD_CLIENT_ID,
      clientSecret: env.AGENTCARD_CLIENT_SECRET,
      webhookSecret: env.AGENTCARD_WEBHOOK_SECRET,
      live: env.AGENTCARD_LIVE === "1",
      ...(env.AGENTCARD_RETURN_URL ? { returnUrl: env.AGENTCARD_RETURN_URL } : {}),
      fetch: outbound,
    });
  }
  if (env.CARDS_ALLOW_FAKE === "1") return (fake ??= fakeProvider());
  return null;
}

function vaultFor(env: Env): Vault {
  const provider = providerFor(env);
  if (!provider) throw new Error("no card provider is configured");
  return { db: env.DB, provider, publicUrl: env.PUBLIC_URL, now: Date.now };
}

function busFor(env: Env): BusPublisher | null {
  if (!env.CARDS_CLIENT_ID || !env.CARDS_CLIENT_SECRET || !env.EVENTS_URL) return null;
  return httpBusPublisher({ issuer: env.ISSUER || ADMETOS_ISSUER, clientId: env.CARDS_CLIENT_ID, clientSecret: env.CARDS_CLIENT_SECRET, eventsUrl: env.EVENTS_URL, fetch: outbound });
}

// One verifier and one limiter per isolate: the JWKS stays cached and the memory fallback counts across requests.
let verifier: { issuer: string; v: ReturnType<typeof admetosVerifier> } | undefined;
function personVerifier(env: Env) {
  if (verifier?.issuer !== env.ISSUER) verifier = { issuer: env.ISSUER, v: admetosVerifier({ issuer: env.ISSUER, audience: CARDS_AUDIENCE }) };
  return verifier.v;
}
let limiter: { bound: boolean; l: RateLimiter } | undefined;
function limiterFor(env: Env): RateLimiter {
  if (!limiter || limiter.bound !== Boolean(env.RATE_LIMITER)) limiter = { bound: Boolean(env.RATE_LIMITER), l: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter() };
  return limiter.l;
}

const handle = withTrace("cards", (request: Request, env: Env, ctx: ExecutionContext) => {
  if (!providerFor(env)) return Response.json({ error: "unavailable", message: "cards are not configured" }, { status: 503 });
  const app = createApp({
    vault: vaultFor(env),
    verifyAgent: (token, mcpRequest) => verifyAgentToken(token, { mcpRequest, issuer: env.ISSUER, audience: CARDS_AUDIENCE, needs: [CARDS_PAY_SCOPE] }),
    verifyPerson: (token, mcpRequest) => personVerifier(env).verifyAccessToken(token, [CARDS_PAY_SCOPE], mcpRequest),
    limiter: limiterFor(env),
  });
  return app.fetch(request, env, ctx);
});

/** Ends grants past their end and payments never sent, reads what the provider may have finished, and publishes events. */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "cards",
    async () => {
      // One indexed batch. Maintenance failure must not block domain work.
      await pruneMcpCommands(env.DB).catch(() => log.warn("MCP command cleanup failed", { event: "mcp.retention_failed" }));
      if (providerFor(env)) {
        const swept = await sweep(vaultFor(env));
        if (swept.grants || swept.payments) log.info("swept", swept);
      }
      const bus = busFor(env);
      if (bus) {
        const sent = await drainOutbox(env.DB, bus, Date.now());
        if (sent) log.info("published events", { events: sent });
        await pruneOutbox(env.DB, Date.now());
      }
    },
    undefined,
    { name: "cards.scheduled" },
  );
}

/**
 * The vault for Accounts, over a service binding (RPC). A named entrypoint,
 * so it has no URL and only a Worker bound to it can call: Accounts, which
 * checked who the person is and what they may do before every call.
 */
export class CardVault extends WorkerEntrypoint<Env> {
  private service() {
    return vaultService(vaultFor(this.env));
  }
  view(owner: CardOwner) {
    return this.service().view(owner);
  }
  startEnrollment(owner: CardOwner, orgId: string, by: string) {
    return this.service().startEnrollment(owner, orgId, by);
  }
  renameCard(owner: CardOwner, cardId: string, nickname: string | null, orgId: string, by: string) {
    return this.service().renameCard(owner, cardId, nickname, orgId, by);
  }
  removeCard(owner: CardOwner, cardId: string, orgId: string, by: string) {
    return this.service().removeCard(owner, cardId, orgId, by);
  }
  grant(owner: CardOwner, input: { cardId: string; orgId: string; agentId: string; limits: GrantLimits }, by: string) {
    return this.service().grant(owner, input, by);
  }
  revokeGrant(owner: CardOwner, grantId: string, by: string) {
    return this.service().revokeGrant(owner, grantId, by);
  }
  async accountsEvent(envelope: unknown) {
    try {
      return await this.service().accountsEvent(envelope);
    } catch (err) {
      // Accounts keeps the event in its outbox and hands it over again.
      log.error("applying a lifecycle event failed", errorFields(err));
      throw err;
    }
  }
}

export default {
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
  scheduled(_controller, env) {
    tracingFromEnv(env);
    return scheduled(env).finally(flushSpans);
  },
} satisfies ExportedHandler<Env>;
