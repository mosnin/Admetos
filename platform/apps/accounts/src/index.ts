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
}

let cached: { db: D1Database; app: Hono } | undefined;

/** One auth instance per isolate and database binding. */
function appFor(env: Env): Hono {
  if (cached?.db !== env.DB) {
    const auth = createAuth(env, { dialect: new D1Dialect({ database: env.DB }), mailer: mailerFromEnv(env) });
    cached = { db: env.DB, app: createApp(auth, env.ISSUER) };
  }
  return cached.app;
}

export default {
  fetch(request, env, ctx) {
    return appFor(env).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
