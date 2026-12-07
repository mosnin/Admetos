import { WorkerEntrypoint } from "cloudflare:workers";
import { D1Dialect } from "kysely-d1";
import type { InstallationGrant } from "@admetos/contracts";
import type { Hono } from "hono";
import { ablyBrowserFeed } from "@admetos/sdk/realtime";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import type { ActivityOptions } from "./activity.js";
import { createApp } from "./app.js";
import { createAuth, type Auth } from "./auth.js";
import { googleFromEnv } from "./google.js";
import { installationGrant } from "./installations.js";
import { mailerFromEnv } from "./mailer.js";
import { httpBusPublisher, type BusPublisher } from "./outbox.js";

const log = createLogger("accounts");

export interface Env {
  DB: D1Database;
  ISSUER: string;
  BETTER_AUTH_SECRET: string;
  OPERATOR_USER_IDS?: string;
  /** Postmark server token (secret). With MAIL_FROM, enables email. */
  POSTMARK_TOKEN?: string;
  MAIL_FROM?: string;
  /** The MCP gateway's public origin; defaults to https://mcp.admetos.org. */
  MCP_ORIGIN?: string;
  /** The event bus's origin; with it the console's activity page reads the org's events. */
  EVENTS_URL?: string;
  /** How browsers listen for live activity: "ably", or empty to poll. Match the bus's realtime provider. */
  REALTIME_FEED?: string;
  /** Sign in with Google (secrets, both or neither). Without them there is no Google button. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

/** The only place that names the realtime vendor the browser talks to. */
function activityFor(env: Env): ActivityOptions | undefined {
  if (!env.EVENTS_URL) return undefined;
  return { eventsUrl: env.EVENTS_URL, ...(env.REALTIME_FEED === "ably" ? { feed: ablyBrowserFeed() } : {}) };
}

/** Accounts' platform events go to the bus with a token Accounts signs itself (outbox.ts). Without EVENTS_URL they wait. */
function busFor(env: Env, auth: Auth): BusPublisher | undefined {
  if (!env.EVENTS_URL) return undefined;
  return httpBusPublisher({
    eventsUrl: env.EVENTS_URL,
    token: async (org) => (await auth.api.platformBusToken({ body: { org } })).token,
    fetch: tracedFetch(fetch),
  });
}

let cached: { db: D1Database; app: Hono; auth: Auth; bus: BusPublisher | undefined } | undefined;

/** One auth instance per isolate and database binding. */
function appFor(env: Env): Hono {
  return instanceFor(env).app;
}

function instanceFor(env: Env): { app: Hono; auth: Auth; bus: BusPublisher | undefined } {
  if (cached?.db !== env.DB) {
    const mailer = mailerFromEnv(env);
    const activity = activityFor(env);
    const auth = createAuth(env, { dialect: new D1Dialect({ database: env.DB }), mailer });
    const bus = busFor(env, auth);
    const google = googleFromEnv(env);
    cached = {
      db: env.DB,
      auth,
      bus,
      app: createApp(auth, env.ISSUER, {
        mailer,
        operators: env,
        ...(env.MCP_ORIGIN ? { mcpOrigin: env.MCP_ORIGIN } : {}),
        ...(activity ? { activity: { ...activity, fetch: tracedFetch(fetch) } } : {}),
        ...(bus ? { bus } : {}),
        ...(google ? { google: { ...google, fetch: tracedFetch(fetch) } } : {}),
      }),
    };
  }
  return cached;
}

/** The cron: send what the outbox still holds, and delete expired rate-limit rows and old sent events. */
async function scheduled(env: Env): Promise<void> {
  const { auth, bus } = instanceFor(env);
  const { outbox, limits } = auth.security;
  try {
    const sent = bus ? await outbox.drain(bus) : 0;
    const pruned = await limits.prune();
    const old = await outbox.prune();
    log.info("cron", { sent, pruned, old });
  } catch (err) {
    log.error("cron failed", errorFields(err));
  }
}

/**
 * The event bus's question, over a service binding (RPC; specs/events.md
 * "Installations"): is this app installed in this org, and what does that
 * grant on the bus. A named entrypoint, so it has no URL and only a Worker
 * bound to it can ask.
 */
export class InstallationDirectory extends WorkerEntrypoint<Env> {
  async grant(orgId: string, app: string): Promise<InstallationGrant | null> {
    return installationGrant((await instanceFor(this.env).auth.$context).adapter, orgId, app);
  }
}

const handle = withTrace("accounts", (request: Request, env: Env, ctx: ExecutionContext) => appFor(env).fetch(request, env, ctx));

export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(inTrace("accounts", () => scheduled(env)));
  },
} satisfies ExportedHandler<Env>;
