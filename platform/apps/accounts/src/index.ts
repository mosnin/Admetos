import { D1Dialect } from "kysely-d1";
import type { Hono } from "hono";
import { createApp } from "./app.js";
import { createAuth } from "./auth.js";

export interface Env {
  DB: D1Database;
  ISSUER: string;
  BETTER_AUTH_SECRET: string;
  OPERATOR_USER_IDS?: string;
}

let cached: { db: D1Database; app: Hono } | undefined;

/** One auth instance per isolate and database binding. */
function appFor(env: Env): Hono {
  if (cached?.db !== env.DB) {
    const auth = createAuth(env, { dialect: new D1Dialect({ database: env.DB }) });
    cached = { db: env.DB, app: createApp(auth, env.ISSUER) };
  }
  return cached.app;
}

export default {
  fetch(request, env, ctx) {
    return appFor(env).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
