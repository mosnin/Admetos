import { pruneMcpCommands } from "@admetos/sdk/mcp";
import { ADMETOS_ISSUER, MESSAGING_APP, MESSAGING_AUDIENCE, type MessagingProvider } from "@admetos/contracts";
import { admetosVerifier, appAudience, verifyAgentToken } from "@admetos/sdk/auth";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { durableObjectLimiter, memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { createApp } from "./app.js";
import { BIRD_PROVIDER, birdProvider, parseBirdLines } from "./bird.js";
import { deleteInstall, installSecrets, type InstallFlow } from "./installs.js";
import { importSealKey } from "./seal.js";
import { SLACK_PROVIDER, slackBotUsers, slackInstallFlow, slackProvider, slackTokens } from "./slack.js";
import { httpApprovalFeed, pumpApprovals } from "./govern.js";
import { messagingManifest } from "./manifest.js";
import { busTokens, drainOutbox, httpBusPublisher, pruneOutbox } from "./outbox.js";
import { parsePhotonLines, photonProvider } from "./photon.js";
import { hostedAgents } from "./hosted.js";
import { httpGraphReader, slackSurfaces, type SlackSurfaces } from "./slack-surfaces.js";
import { deliverDeferred, upkeep, type Core } from "./service.js";

const log = createLogger("messaging");

export { RateLimitCounter } from "@admetos/sdk/ratelimit";
// Outbound calls carry the current trace on (ADR 0021).
const outbound = tracedFetch((i, init) => fetch(i, init));

/**
 * Composition root: the only place, with photon.ts, slack.ts and bird.ts,
 * that knows which providers exist. Each provider is on only when all of its
 * secrets are set; with none, nothing links or sends, and every such call
 * answers `provider_unavailable`. Without the service's own client and
 * EVENTS_URL, events wait in the outbox and no approval prompts go out.
 */
export interface Env extends TracingEnv {
  DB: D1Database;
  ISSUER: string;
  PUBLIC_URL: string;
  ACCOUNTS_URL?: string;
  PHOTON_API_KEY?: string;
  PHOTON_PROJECT_ID?: string;
  PHOTON_WEBHOOK_SECRET?: string;
  PHOTON_BASE_URL?: string;
  /** "true" when the Photon project has shared iMessage lines. */
  PHOTON_IMESSAGE?: string;
  /** JSON, channel to `{user, address}` for SMS, WhatsApp, Telegram and email. */
  PHOTON_LINES?: string;
  /** Slack: the app's signing secret, OAuth client, and id (for the link that opens a direct message with the bot). */
  SLACK_SIGNING_SECRET?: string;
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  SLACK_APP_ID?: string;
  SLACK_BASE_URL?: string;
  /** Bird: an access key, the workspace, the webhook signing key, and the channels it carries. */
  BIRD_ACCESS_KEY?: string;
  BIRD_WORKSPACE_ID?: string;
  BIRD_SIGNING_KEY?: string;
  /** JSON, `sms` and or `whatsapp` to `{channelId, address}`. */
  BIRD_CHANNELS?: string;
  BIRD_BASE_URL?: string;
  /** Which provider serves a channel more than one carries: names, most preferred first. Default `photon,bird,slack`. */
  MESSAGING_PROVIDERS?: string;
  /** base64, 32 bytes: seals the credentials of installed lines (Slack bot tokens). Without it nothing can be installed. */
  MESSAGING_SEAL_KEY?: string;
  MESSAGING_CLIENT_ID?: string;
  MESSAGING_CLIENT_SECRET?: string;
  EVENTS_URL?: string;
  /** Rate limits (ADR 0062): counters per address shared by every isolate. Unbound, each isolate counts alone. */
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

const sealKeys = new Map<string, Promise<CryptoKey | null>>();
/** The seal key, imported once per isolate. Null when it is not set or not valid: installs are off. */
function sealKeyFor(env: Env): Promise<CryptoKey | null> {
  const raw = env.MESSAGING_SEAL_KEY ?? "";
  let k = sealKeys.get(raw);
  if (!k) {
    k = raw
      ? importSealKey(raw).catch((err: unknown) => {
          log.error("MESSAGING_SEAL_KEY is not usable; nothing can be installed", { reason: err instanceof Error ? err.message : "invalid" });
          return null;
        })
      : Promise.resolve(null);
    sealKeys.set(raw, k);
  }
  return k;
}

const publicUrl = (env: Env) => (env.PUBLIC_URL || "https://messaging.admetos.org").replace(/\/+$/, "");
const accountsUrlOf = (env: Env) => (env.ACCOUNTS_URL || env.ISSUER || ADMETOS_ISSUER).replace(/\/+$/, "");

async function providersFor(env: Env, sealKey: CryptoKey | null): Promise<MessagingProvider[]> {
  const all: MessagingProvider[] = [];
  if (env.PHOTON_API_KEY && env.PHOTON_PROJECT_ID && env.PHOTON_WEBHOOK_SECRET) {
    all.push(
      photonProvider({
        apiKey: env.PHOTON_API_KEY,
        projectId: env.PHOTON_PROJECT_ID,
        webhookSecret: env.PHOTON_WEBHOOK_SECRET,
        imessage: env.PHOTON_IMESSAGE === "true",
        lines: parsePhotonLines(env.PHOTON_LINES),
        ...(env.PHOTON_BASE_URL ? { baseUrl: env.PHOTON_BASE_URL } : {}),
        fetch: outbound,
      }),
    );
  }
  if (env.BIRD_ACCESS_KEY && env.BIRD_WORKSPACE_ID && env.BIRD_SIGNING_KEY) {
    all.push(
      birdProvider({
        accessKey: env.BIRD_ACCESS_KEY,
        workspaceId: env.BIRD_WORKSPACE_ID,
        signingKey: env.BIRD_SIGNING_KEY,
        webhookUrl: `${publicUrl(env)}/v1/inbound/${BIRD_PROVIDER}`,
        lines: parseBirdLines(env.BIRD_CHANNELS),
        ...(env.BIRD_BASE_URL ? { baseUrl: env.BIRD_BASE_URL } : {}),
        fetch: outbound,
      }),
    );
  }
  // Slack needs somewhere to keep each workspace's bot token: no seal key, no Slack.
  if (env.SLACK_SIGNING_SECRET && sealKey) {
    all.push(
      slackProvider({
        signingSecret: env.SLACK_SIGNING_SECRET,
        token: slackTokens(env.DB, sealKey),
        botUser: slackBotUsers(env.DB, sealKey),
        uninstalled: async (team) => {
          await deleteInstall(env.DB, SLACK_PROVIDER, team);
        },
        ...(env.SLACK_APP_ID ? { appId: env.SLACK_APP_ID } : {}),
        ...(env.SLACK_BASE_URL ? { baseUrl: env.SLACK_BASE_URL } : {}),
        fetch: outbound,
      }),
    );
  }
  const order = (env.MESSAGING_PROVIDERS || "photon,bird,slack").split(",").map((s) => s.trim());
  const rank = (p: MessagingProvider) => (order.indexOf(p.name) < 0 ? order.length : order.indexOf(p.name));
  return all.filter((p) => p.channels().length > 0).sort((a, b) => rank(a) - rank(b));
}

// The service's machine tokens, one cache per isolate so a token is reused until it nearly expires.
let tokens: { key: string; get: ReturnType<typeof busTokens> } | undefined;
function tokensFor(env: Env): ReturnType<typeof busTokens> | null {
  if (!env.MESSAGING_CLIENT_ID || !env.MESSAGING_CLIENT_SECRET) return null;
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  const key = `${issuer} ${env.MESSAGING_CLIENT_ID}`;
  if (tokens?.key !== key) tokens = { key, get: busTokens({ issuer, clientId: env.MESSAGING_CLIENT_ID, clientSecret: env.MESSAGING_CLIENT_SECRET, fetch: outbound }) };
  return tokens.get;
}

async function coreFor(env: Env): Promise<{ core: Core; installs: InstallFlow[]; slack?: SlackSurfaces }> {
  const sealKey = await sealKeyFor(env);
  // What no message may carry (ADR 0075): the workspace's installed lines' credentials, then the service's own.
  const own = [env.SLACK_CLIENT_SECRET, env.SLACK_SIGNING_SECRET, env.PHOTON_API_KEY, env.PHOTON_WEBHOOK_SECRET, env.BIRD_ACCESS_KEY, env.BIRD_SIGNING_KEY, env.MESSAGING_CLIENT_SECRET, env.MESSAGING_SEAL_KEY].filter(
    (v): v is string => typeof v === "string",
  );
  const secrets = async (orgId: string) => [...(sealKey ? await installSecrets(env.DB, sealKey, orgId) : []), ...own];
  const core: Core = { db: env.DB, providers: await providersFor(env, sealKey), now: Date.now, accountsUrl: accountsUrlOf(env), publicUrl: publicUrl(env), secrets };
  // Which agents the agent layer hosts (ADR 0076), from the bus's graph: without the bus its routes serve none.
  const busToken = tokensFor(env);
  if (busToken && env.EVENTS_URL) core.hosted = hostedAgents({ eventsUrl: env.EVENTS_URL, token: busToken, fetch: outbound });
  const installs: InstallFlow[] = [];
  if (sealKey && env.SLACK_SIGNING_SECRET && env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET) {
    installs.push(
      slackInstallFlow({
        db: env.DB,
        sealKey,
        clientId: env.SLACK_CLIENT_ID,
        clientSecret: env.SLACK_CLIENT_SECRET,
        publicUrl: publicUrl(env),
        accountsUrl: core.accountsUrl,
        now: Date.now,
        ...(env.SLACK_BASE_URL ? { baseUrl: env.SLACK_BASE_URL } : {}),
        fetch: outbound,
      }),
    );
  }
  // Slack's command, Home tab and unfurls (ADR 0070); the Graph's reads need the service's client and the bus.
  let slack: SlackSurfaces | undefined;
  if (sealKey && env.SLACK_SIGNING_SECRET) {
    const token = tokensFor(env);
    slack = slackSurfaces({
      core,
      signingSecret: env.SLACK_SIGNING_SECRET,
      token: slackTokens(env.DB, sealKey),
      graph: token && env.EVENTS_URL ? httpGraphReader({ eventsUrl: env.EVENTS_URL, token, fetch: outbound }) : undefined,
      ...(env.SLACK_BASE_URL ? { baseUrl: env.SLACK_BASE_URL } : {}),
      fetch: outbound,
    });
  }
  return { core, installs, ...(slack ? { slack } : {}) };
}

// One verifier per isolate so the remote JWKS is cached between requests.
let verifiers: { issuer: string; service: ReturnType<typeof admetosVerifier>; person: ReturnType<typeof admetosVerifier> } | undefined;
function verifiersFor(env: Env) {
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  if (verifiers?.issuer !== issuer) {
    verifiers = {
      issuer,
      service: admetosVerifier({ issuer, audience: MESSAGING_AUDIENCE }),
      person: admetosVerifier({ issuer, audience: appAudience(MESSAGING_APP) }),
    };
  }
  return verifiers;
}

const handle = withTrace("messaging", async (request: Request, env: Env, ctx: ExecutionContext) => {
  const v = verifiersFor(env);
  const { core, installs, slack } = await coreFor(env);
  const app = createApp({
    core,
    installs,
    ...(slack ? { slack } : {}),
    defer: (work) => ctx.waitUntil(work),
    limiter: limiterFor(env),
    verify: (t) => v.service.verifyAccessToken(t),
    verifyPerson: (t, mcpRequest) => v.person.verifyAccessToken(t, [], mcpRequest),
    verifyAgent: (t, mcpRequest) => verifyAgentToken(t, { mcpRequest, issuer: v.issuer, audience: appAudience(MESSAGING_APP) }),
    manifest: messagingManifest(env.PUBLIC_URL),
  });
  return app.fetch(request, env, ctx);
});

/** Send what quiet hours held, prompt for held calls, expire and prune, and publish events. */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "messaging",
    async () => {
      // One indexed batch. Maintenance failure must not block domain work.
      await pruneMcpCommands(env.DB).catch(() => log.warn("MCP command cleanup failed", { event: "mcp.retention_failed" }));
      const { core } = await coreFor(env);
      const deferred = await deliverDeferred(core);
      const { expired } = await upkeep(core);
      if (deferred || expired) log.info("upkeep", { deferred, expired });
      const token = tokensFor(env);
      if (token && env.EVENTS_URL) {
        const prompted = await pumpApprovals(core, httpApprovalFeed({ eventsUrl: env.EVENTS_URL, token, fetch: outbound }));
        const sent = await drainOutbox(env.DB, httpBusPublisher({ eventsUrl: env.EVENTS_URL, token, fetch: outbound }), Date.now());
        if (prompted || sent) log.info("bus", { approvalEvents: prompted, published: sent });
        await pruneOutbox(env.DB, Date.now());
      }
    },
    undefined,
    { name: "messaging.scheduled" },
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
