import { ADMETOS_ISSUER, MESSAGING_APP, MESSAGING_AUDIENCE } from "@admetos/contracts";
import { admetosVerifier, appAudience, verifyAgentToken } from "@admetos/sdk/auth";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { createApp } from "./app.js";
import { httpApprovalFeed, pumpApprovals } from "./govern.js";
import { messagingManifest } from "./manifest.js";
import { busTokens, drainOutbox, httpBusPublisher, pruneOutbox } from "./outbox.js";
import { parsePhotonLines, photonProvider } from "./photon.js";
import { deliverDeferred, upkeep, type Core } from "./service.js";

const log = createLogger("messaging");
// Outbound calls carry the current trace on (ADR 0021).
const outbound = tracedFetch((i, init) => fetch(i, init));

/**
 * Composition root: the only place, with photon.ts, that knows the provider
 * is Photon. Without PHOTON_API_KEY, PHOTON_PROJECT_ID and
 * PHOTON_WEBHOOK_SECRET nothing links or sends, and every such call answers
 * `provider_unavailable`; without the service's own client and EVENTS_URL,
 * events wait in the outbox and no approval prompts go out.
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
  MESSAGING_CLIENT_ID?: string;
  MESSAGING_CLIENT_SECRET?: string;
  EVENTS_URL?: string;
}

function coreFor(env: Env): Core {
  const configured = env.PHOTON_API_KEY && env.PHOTON_PROJECT_ID && env.PHOTON_WEBHOOK_SECRET;
  return {
    db: env.DB,
    provider: configured
      ? photonProvider({
          apiKey: env.PHOTON_API_KEY!,
          projectId: env.PHOTON_PROJECT_ID!,
          webhookSecret: env.PHOTON_WEBHOOK_SECRET!,
          imessage: env.PHOTON_IMESSAGE === "true",
          lines: parsePhotonLines(env.PHOTON_LINES),
          ...(env.PHOTON_BASE_URL ? { baseUrl: env.PHOTON_BASE_URL } : {}),
          fetch: outbound,
        })
      : null,
    now: Date.now,
    accountsUrl: (env.ACCOUNTS_URL || env.ISSUER || ADMETOS_ISSUER).replace(/\/+$/, ""),
  };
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

const handle = withTrace("messaging", (request: Request, env: Env, ctx: ExecutionContext) => {
  const v = verifiersFor(env);
  const app = createApp({
    core: coreFor(env),
    verify: (t) => v.service.verifyAccessToken(t),
    verifyPerson: (t) => v.person.verifyAccessToken(t),
    verifyAgent: (t) => verifyAgentToken(t, { issuer: v.issuer, audience: appAudience(MESSAGING_APP) }),
    manifest: messagingManifest(env.PUBLIC_URL),
  });
  return app.fetch(request, env, ctx);
});

/** Send what quiet hours held, prompt for held calls, expire and prune, and publish events. */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "messaging",
    async () => {
      const core = coreFor(env);
      const deferred = await deliverDeferred(core);
      const { expired } = await upkeep(core);
      if (deferred || expired) log.info("upkeep", { deferred, expired });
      if (env.MESSAGING_CLIENT_ID && env.MESSAGING_CLIENT_SECRET && env.EVENTS_URL) {
        const token = busTokens({ issuer: env.ISSUER || ADMETOS_ISSUER, clientId: env.MESSAGING_CLIENT_ID, clientSecret: env.MESSAGING_CLIENT_SECRET, fetch: outbound });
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
