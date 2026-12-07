import { D1Dialect } from "kysely-d1";
import type { Hono } from "hono";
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
  /** The MCP gateway's public origin; defaults to https://mcp.admetos.com. */
  MCP_ORIGIN?: string;
}

let cached: { db: D1Database; app: Hono } | undefined;

/** One auth instance per isolate and database binding. */
function appFor(env: Env): Hono {
  if (cached?.db !== env.DB) {
    const mailer = mailerFromEnv(env);
    const auth = createAuth(env, { dialect: new D1Dialect({ database: env.DB }), mailer });
    cached = { db: env.DB, app: createApp(auth, env.ISSUER, { mailer, ...(env.MCP_ORIGIN ? { mcpOrigin: env.MCP_ORIGIN } : {}) }) };
  }
  return cached.app;
}

export default {
  fetch(request, env, ctx) {
    return appFor(env).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
