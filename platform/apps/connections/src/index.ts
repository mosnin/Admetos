import { pruneMcpCommands } from "@admetos/sdk/mcp";
import { ADMETOS_ISSUER, CONNECTIONS_APP, CONNECTIONS_AUDIENCE } from "@admetos/contracts";
import { admetosVerifier, appAudience, verifyAgentToken } from "@admetos/sdk/auth";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { durableObjectLimiter, memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { createApp } from "./app.js";
import { composioProvider } from "./composio.js";
import { cloudflareConnector } from "./cloudflare.js";
import { aesSealer, type Sealer } from "./crypto.js";
import { pruneDeliveries, pruneLinkStates, type DirectDeps } from "./direct.js";
import { githubConnector } from "./github.js";
import { vercelConnector } from "./vercel.js";
import { connectionsManifest } from "./manifest.js";
import { drainOutbox, httpBusPublisher, pruneOutbox } from "./outbox.js";
import { expirePending, pruneLifecycle, removeRevoked, type Core } from "./service.js";
import { recheckSlackChoices } from "./slack.js";
import { httpWallet } from "./wallet.js";

const log = createLogger("connections");

export { RateLimitCounter } from "@admetos/sdk/ratelimit";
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
  // ---- developer platforms (ADR 0045, 0046). Each is on only when all of its values are set. ----
  /** base64, 32 bytes: seals Vercel and Cloudflare credentials at rest. */
  CONNECTIONS_SEAL_KEY?: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  /** PEM, as GitHub issues it. */
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_APP_WEBHOOK_SECRET?: string;
  /** https://vercel.com/integrations/<slug>/new */
  VERCEL_INTEGRATION_INSTALL_URL?: string;
  VERCEL_CLIENT_ID?: string;
  /** Also what Vercel signs webhooks with. */
  VERCEL_CLIENT_SECRET?: string;
  /** The Sign in with Vercel app that proves the installer (ADR 0045). Without it Vercel is not offered. */
  VERCEL_SIGNIN_CLIENT_ID?: string;
  VERCEL_SIGNIN_CLIENT_SECRET?: string;
  CLOUDFLARE_CLIENT_ID?: string;
  CLOUDFLARE_CLIENT_SECRET?: string;
  /** Space-separated Cloudflare OAuth scopes. */
  CLOUDFLARE_SCOPES?: string;
  /** Derives each Cloudflare connection's webhook secret. */
  CLOUDFLARE_WEBHOOK_KEY?: string;
  /** Durable Object namespace of `RateLimitCounter` (ADR 0062). Unset (a bare local run): each isolate counts alone. */
  RATE_LIMITER?: DurableObjectNamespace;
}

// One limiter per isolate, rebuilt only if the binding appears or goes.
let limiting: { bound: boolean; limiter: RateLimiter } | undefined;
function limiterFor(env: Env): RateLimiter {
  if (!limiting || limiting.bound !== Boolean(env.RATE_LIMITER)) {
    limiting = { bound: Boolean(env.RATE_LIMITER), limiter: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter() };
  }
  return limiting.limiter;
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

// One sealer per isolate; a malformed key is logged once and leaves the sealing connectors off.
let sealer: { raw: string; value: Promise<Sealer | null> } | undefined;
function sealerFor(env: Env): Promise<Sealer | null> {
  const raw = env.CONNECTIONS_SEAL_KEY ?? "";
  if (sealer?.raw !== raw) {
    sealer = {
      raw,
      value: raw
        ? aesSealer(raw).catch((err) => {
            log.error("CONNECTIONS_SEAL_KEY is malformed; Vercel and Cloudflare stay off", errorFields(err));
            return null;
          })
        : Promise.resolve(null),
    };
  }
  return sealer.value;
}

/** The direct connectors whose settings are all present. Vercel and Cloudflare also need the sealer. */
async function directFor(env: Env): Promise<DirectDeps> {
  const seal = await sealerFor(env);
  const connectors: DirectDeps["connectors"] = {};
  if (env.GITHUB_APP_SLUG && env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET && env.GITHUB_APP_PRIVATE_KEY) {
    connectors.github = githubConnector({ appSlug: env.GITHUB_APP_SLUG, clientId: env.GITHUB_APP_CLIENT_ID, clientSecret: env.GITHUB_APP_CLIENT_SECRET, privateKey: env.GITHUB_APP_PRIVATE_KEY, fetch: outbound });
  }
  if (seal && env.VERCEL_INTEGRATION_INSTALL_URL && env.VERCEL_CLIENT_ID && env.VERCEL_CLIENT_SECRET && env.VERCEL_SIGNIN_CLIENT_ID && env.VERCEL_SIGNIN_CLIENT_SECRET) {
    connectors.vercel = vercelConnector({
      installUrl: env.VERCEL_INTEGRATION_INSTALL_URL,
      clientId: env.VERCEL_CLIENT_ID,
      clientSecret: env.VERCEL_CLIENT_SECRET,
      signIn: { clientId: env.VERCEL_SIGNIN_CLIENT_ID, clientSecret: env.VERCEL_SIGNIN_CLIENT_SECRET },
      fetch: outbound,
    });
  }
  if (seal && env.CLOUDFLARE_CLIENT_ID && env.CLOUDFLARE_CLIENT_SECRET && env.CLOUDFLARE_SCOPES) {
    connectors.cloudflare = cloudflareConnector({ clientId: env.CLOUDFLARE_CLIENT_ID, clientSecret: env.CLOUDFLARE_CLIENT_SECRET, scopes: env.CLOUDFLARE_SCOPES.split(/\s+/).filter(Boolean), fetch: outbound });
  }
  return { connectors, sealer: seal };
}

// Keep short-lived schema caches scoped to the provider configuration.
const providers = new WeakMap<Env, ReturnType<typeof composioProvider>>();
function providerFor(env: Env) {
  if (!env.COMPOSIO_API_KEY) return null;
  let provider = providers.get(env);
  if (!provider) {
    provider = composioProvider({ apiKey: env.COMPOSIO_API_KEY, ...(env.COMPOSIO_BASE_URL ? { baseUrl: env.COMPOSIO_BASE_URL } : {}),
      authConfigs: authConfigs(env.COMPOSIO_AUTH_CONFIGS), fetch: outbound });
    providers.set(env, provider);
  }
  return provider;
}

function coreFor(env: Env, direct?: DirectDeps): Core {
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  const client = env.CONNECTIONS_CLIENT_ID && env.CONNECTIONS_CLIENT_SECRET ? { clientId: env.CONNECTIONS_CLIENT_ID, clientSecret: env.CONNECTIONS_CLIENT_SECRET } : null;
  return {
    db: env.DB,
    provider: providerFor(env),
    wallet: client && env.BILLING_URL ? httpWallet({ issuer, ...client, billingUrl: env.BILLING_URL, fetch: outbound }) : null,
    ...(direct ? { direct } : {}),
    // What no tool answer may carry (ADR 0075): the service's own keys and app secrets.
    secrets: [
      env.COMPOSIO_API_KEY,
      env.CONNECTIONS_CLIENT_SECRET,
      env.CONNECTIONS_SEAL_KEY,
      env.GITHUB_APP_CLIENT_SECRET,
      env.GITHUB_APP_PRIVATE_KEY,
      env.GITHUB_APP_WEBHOOK_SECRET,
      env.VERCEL_CLIENT_SECRET,
      env.VERCEL_SIGNIN_CLIENT_SECRET,
      env.CLOUDFLARE_CLIENT_SECRET,
      env.CLOUDFLARE_WEBHOOK_KEY,
    ].filter((v): v is string => typeof v === "string"),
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

const handle = withTrace("connections", async (request: Request, env: Env, ctx: ExecutionContext) => {
  const v = verifiersFor(env);
  const app = createApp({
    core: coreFor(env, await directFor(env)),
    verify: (t) => v.service.verifyAccessToken(t),
    verifyPerson: (t, mcpRequest) => v.person.verifyAccessToken(t, [], mcpRequest),
    verifyAgent: (t, mcpRequest) => verifyAgentToken(t, { mcpRequest, issuer: v.issuer, audience: appAudience(CONNECTIONS_APP) }),
    manifest: connectionsManifest(env.PUBLIC_URL),
    publicUrl: env.PUBLIC_URL,
    limiter: limiterFor(env),
    webhooks: {
      ...(env.GITHUB_APP_WEBHOOK_SECRET ? { github: env.GITHUB_APP_WEBHOOK_SECRET } : {}),
      ...(env.VERCEL_CLIENT_SECRET ? { vercel: env.VERCEL_CLIENT_SECRET } : {}),
      ...(env.CLOUDFLARE_WEBHOOK_KEY ? { cloudflareKey: env.CLOUDFLARE_WEBHOOK_KEY } : {}),
    },
  });
  return app.fetch(request, env, ctx);
});

/** Expire abandoned connections, finish provider removals, prune, and publish events. */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "connections",
    async () => {
      // One indexed batch. Maintenance failure must not block domain work.
      await pruneMcpCommands(env.DB).catch(() => log.warn("MCP command cleanup failed", { event: "mcp.retention_failed" }));
      const core = coreFor(env, await directFor(env));
      const expired = await expirePending(core);
      const removed = await removeRevoked(core);
      if (expired || removed) log.info("upkeep", { expired, removed });
      // Which chosen Slack channels each owner can still read (ADR 0069): a few links a run.
      await recheckSlackChoices(core).catch((err) => log.warn("rechecking slack channels failed", errorFields(err)));
      await pruneLifecycle(core);
      await pruneLinkStates(env.DB, Date.now());
      await pruneDeliveries(env.DB, Date.now());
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
