import { ADMETOS_ISSUER, CONNECTIONS_APP, CONNECTIONS_AUDIENCE } from "@admetos/contracts";
import { admetosVerifier, appAudience, verifyAgentToken } from "@admetos/sdk/auth";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { createApp } from "./app.js";
import { composioProvider } from "./composio.js";
import { connectionsManifest } from "./manifest.js";
import { drainOutbox, httpBusPublisher, pruneOutbox } from "./outbox.js";
import { expirePending, pruneLifecycle, removeRevoked, type Core } from "./service.js";
import { httpWallet } from "./wallet.js";

const log = createLogger("connections");
// Outbound calls carry the current trace on (ADR 0021).
const outbound = tracedFetch((i, init) => fetch(i, init));

/**
 * Composition root: the only place, with composio.ts, that knows the
 * provider is Composio. Without COMPOSIO_API_KEY nothing connects and every
 * call answers `provider_unavailable`; without the service's own client and
 * BILLING_URL, Instant answers `wallet_unavailable`; without EVENTS_URL,
 * events wait in the outbox.
 */
export interface Env extends TracingEnv {
  DB: D1Database;
  ISSUER: string;
  PUBLIC_URL: string;
  COMPOSIO_API_KEY?: string;
  COMPOSIO_BASE_URL?: string;
  /** JSON, toolkit slug to auth config id. */
  COMPOSIO_AUTH_CONFIGS?: string;
  CONNECTIONS_CLIENT_ID?: string;
  CONNECTIONS_CLIENT_SECRET?: string;
  BILLING_URL?: string;
  EVENTS_URL?: string;
}

function authConfigs(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch (err) {
    log.error("COMPOSIO_AUTH_CONFIGS is malformed; nothing can be connected", errorFields(err));
    return {};
  }
}

function coreFor(env: Env): Core {
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  const client = env.CONNECTIONS_CLIENT_ID && env.CONNECTIONS_CLIENT_SECRET ? { clientId: env.CONNECTIONS_CLIENT_ID, clientSecret: env.CONNECTIONS_CLIENT_SECRET } : null;
  return {
    db: env.DB,
    provider: env.COMPOSIO_API_KEY
      ? composioProvider({ apiKey: env.COMPOSIO_API_KEY, ...(env.COMPOSIO_BASE_URL ? { baseUrl: env.COMPOSIO_BASE_URL } : {}), authConfigs: authConfigs(env.COMPOSIO_AUTH_CONFIGS), fetch: outbound })
      : null,
    wallet: client && env.BILLING_URL ? httpWallet({ issuer, ...client, billingUrl: env.BILLING_URL, fetch: outbound }) : null,
    now: Date.now,
  };
}

// One verifier per isolate so the remote JWKS is cached between requests.
let verifiers: { issuer: string; service: ReturnType<typeof admetosVerifier>; person: ReturnType<typeof admetosVerifier> } | undefined;
function verifiersFor(env: Env) {
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  if (verifiers?.issuer !== issuer) {
    verifiers = {
      issuer,
      service: admetosVerifier({ issuer, audience: CONNECTIONS_AUDIENCE }),
      person: admetosVerifier({ issuer, audience: appAudience(CONNECTIONS_APP) }),
    };
  }
  return verifiers;
}

const handle = withTrace("connections", (request: Request, env: Env, ctx: ExecutionContext) => {
  const v = verifiersFor(env);
  const app = createApp({
    core: coreFor(env),
    verify: (t) => v.service.verifyAccessToken(t),
    verifyPerson: (t) => v.person.verifyAccessToken(t),
    verifyAgent: (t) => verifyAgentToken(t, { issuer: v.issuer, audience: appAudience(CONNECTIONS_APP) }),
    manifest: connectionsManifest(env.PUBLIC_URL),
  });
  return app.fetch(request, env, ctx);
});

/** Expire abandoned connections, finish provider removals, prune, and publish events. */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "connections",
    async () => {
      const core = coreFor(env);
      const expired = await expirePending(core);
      const removed = await removeRevoked(core);
      if (expired || removed) log.info("upkeep", { expired, removed });
      await pruneLifecycle(core);
      if (env.CONNECTIONS_CLIENT_ID && env.CONNECTIONS_CLIENT_SECRET && env.EVENTS_URL) {
        const bus = httpBusPublisher({ issuer: env.ISSUER || ADMETOS_ISSUER, clientId: env.CONNECTIONS_CLIENT_ID, clientSecret: env.CONNECTIONS_CLIENT_SECRET, eventsUrl: env.EVENTS_URL, fetch: outbound });
        const sent = await drainOutbox(env.DB, bus, Date.now());
        if (sent) log.info("published events", { events: sent });
        await pruneOutbox(env.DB, Date.now());
      }
    },
    undefined,
    { name: "connections.scheduled" },
  );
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
