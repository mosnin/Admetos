import { D1Dialect } from "kysely-d1";
import type { Hono } from "hono";
import { ablyBrowserFeed } from "@admetos/sdk/realtime";
import type { ActivityOptions } from "./activity.js";
import { createApp } from "./app.js";
import { createAuth } from "./auth.js";
import { mailerFromEnv } from "./mailer.js";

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
}

/** The only place that names the realtime vendor the browser talks to. */
function activityFor(env: Env): ActivityOptions | undefined {
  if (!env.EVENTS_URL) return undefined;
  return { eventsUrl: env.EVENTS_URL, ...(env.REALTIME_FEED === "ably" ? { feed: ablyBrowserFeed() } : {}) };
}

let cached: { db: D1Database; app: Hono } | undefined;

/** One auth instance per isolate and database binding. */
function appFor(env: Env): Hono {
  if (cached?.db !== env.DB) {
    const mailer = mailerFromEnv(env);
    const activity = activityFor(env);
    const auth = createAuth(env, { dialect: new D1Dialect({ database: env.DB }), mailer });
    cached = { db: env.DB, app: createApp(auth, env.ISSUER, {
        mailer,
        operators: env,
        ...(env.MCP_ORIGIN ? { mcpOrigin: env.MCP_ORIGIN } : {}),
        ...(activity ? { activity } : {}),
      }) };
  }
  return cached.app;
}

export default {
  fetch(request, env, ctx) {
    return appFor(env).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
