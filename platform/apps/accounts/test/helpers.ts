import Database from "better-sqlite3";
import { SqliteDialect } from "kysely";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { ADMETOS_ISSUER } from "@admetos/contracts";
import { admetosVerifier, authorizeUrl, pkcePair } from "@admetos/sdk/auth";
import migration from "../migrations/0001_init.sql?raw";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/auth.js";
import { appAudience } from "../src/apps.js";
import { registerAppFromManifest, type RegisteredApp } from "../src/clients.js";

export const ISSUER = ADMETOS_ISSUER;

export async function setup() {
  const sqlite = new Database(":memory:");
  sqlite.exec(migration);
  const deliveries: { uri: string; token: string }[] = [];
  const env = { ISSUER, BETTER_AUTH_SECRET: "test-only-secret-not-for-production-use-000", OPERATOR_USER_IDS: "" };
  const auth = createAuth(
    env,
    {
      dialect: new SqliteDialect({ database: sqlite }),
      deliverLogout: async (uri, token) => {
        deliveries.push({ uri, token });
      },
    },
  );
  const app = createApp(auth, ISSUER);

  // A platform operator, the only principal allowed to register apps.
  const { headers, response } = await auth.api.signUpEmail({
    body: { name: "Operator", email: "operator@example.com", password: "operator password 1" },
    returnHeaders: true,
  });
  env.OPERATOR_USER_IDS = response.user.id;
  const operator = new Headers({ cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
  return { auth, app, sqlite, deliveries, operator };
}

export type Env = Awaited<ReturnType<typeof setup>>;

export function register(env: Env, input: unknown): Promise<RegisteredApp> {
  return registerAppFromManifest(env.auth, input, { headers: env.operator });
}

export function manifest(overrides: Partial<{ id: string; firstParty: boolean; scopes: string[]; backchannel: boolean }> = {}): unknown {
  const id = overrides.id ?? "notes";
  return {
    manifestVersion: 1,
    id,
    name: "Notes",
    description: "Shared notes",
    homepage: `https://${id}.example.com`,
    publisher: { name: "Example", url: "https://example.com", firstParty: overrides.firstParty ?? false },
    auth: {
      redirectUris: [`https://${id}.example.com/callback`],
      postLogoutRedirectUris: [`https://${id}.example.com/`],
      ...(overrides.backchannel === false ? {} : { backchannelLogoutUri: `https://${id}.example.com/backchannel-logout` }),
      scopes: overrides.scopes ?? ["openid", "profile", "email", "offline_access", "org:read"],
    },
  };
}

/** A browser: a cookie jar over the app, redirects followed by hand. */
export class Browser {
  private jar = new Map<string, string>();
  constructor(private env: Env) {}

  cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.jar.size) headers.set("cookie", this.cookieHeader());
    const res = await this.env.app.request(new URL(url, ISSUER).toString(), { ...init, headers });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const eq = pair!.indexOf("=");
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      if (!value || /max-age=0/i.test(sc)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return res;
  }

  post(path: string, form: Record<string, string>): Promise<Response> {
    return this.fetch(path, {
      method: "POST",
      headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
  }
}

export function location(res: Response): string {
  const loc = res.headers.get("location");
  if (!loc) throw new Error(`expected a redirect, got ${res.status}: ${res.statusText}`);
  return new URL(loc, ISSUER).toString();
}

export function queryOf(url: string): string {
  return new URL(url).search.slice(1);
}

export interface Pending {
  url: string;
  verifier: string;
  state: string;
  app: RegisteredApp;
}

export async function startAuthorize(app: RegisteredApp, opts: { scopes?: string[]; orgHint?: string; redirectUri?: string } = {}): Promise<Pending> {
  const { verifier, challenge } = await pkcePair();
  const state = crypto.randomUUID();
  const url = authorizeUrl({
    issuer: ISSUER,
    clientId: app.clientId,
    redirectUri: opts.redirectUri ?? `https://${app.appId}.example.com/callback`,
    scopes: (opts.scopes ?? ["openid", "profile", "email", "org:read"]) as never,
    state,
    nonce: crypto.randomUUID(),
    codeChallenge: challenge,
    ...(opts.orgHint ? { orgHint: opts.orgHint } : {}),
  });
  return { url, verifier, state, app };
}

/** Follow GET redirects until leaving the issuer or reaching a page. */
export async function follow(browser: Browser, url: string): Promise<{ url: string; res: Response }> {
  let current = url;
  for (let i = 0; i < 10; i++) {
    if (!current.startsWith(ISSUER)) return { url: current, res: new Response(null) };
    const res = await browser.fetch(current);
    if (res.status < 300 || res.status >= 400) return { url: current, res };
    current = location(res);
  }
  throw new Error("redirect loop");
}

/** Sign up a new user and create an org through the real pages, ending at consent or the callback. */
export async function signUpThroughPages(browser: Browser, pending: Pending, user: { email: string; org: string }) {
  const login = await follow(browser, pending.url);
  if (!new URL(login.url).pathname.startsWith("/login")) throw new Error(`expected login, got ${login.url}`);
  const afterLogin = await browser.post("/login", {
    mode: "sign-up",
    name: "Ada",
    email: user.email,
    password: "correct horse battery",
    oauth_query: queryOf(login.url),
  });
  const selectOrg = await follow(browser, location(afterLogin));
  if (!new URL(selectOrg.url).pathname.startsWith("/select-org")) throw new Error(`expected select-org, got ${selectOrg.url}`);
  const afterOrg = await browser.post("/select-org", { name: user.org, slug: user.org, oauth_query: queryOf(selectOrg.url) });
  return follow(browser, location(afterOrg));
}

export async function consent(browser: Browser, consentUrl: string, accept = true): Promise<string> {
  const res = await browser.post("/consent", { accept: String(accept), oauth_query: queryOf(consentUrl) });
  return location(res);
}

export async function exchange(env: Env, app: RegisteredApp, code: string, verifier: string | undefined, redirectUri = `https://${app.appId}.example.com/callback`) {
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
  if (verifier !== undefined) body.set("code_verifier", verifier);
  return tokenRequest(env, app, body);
}

export async function tokenRequest(env: Env, app: RegisteredApp, body: URLSearchParams) {
  const res = await env.app.request(`${ISSUER}/oauth2/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${btoa(`${app.clientId}:${app.clientSecret ?? ""}`)}`,
    },
    body: body.toString(),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

export async function verifier(env: Env, audience: string) {
  const res = await env.app.request(`${ISSUER}/.well-known/jwks.json`);
  const jwks = (await res.json()) as JSONWebKeySet;
  return admetosVerifier({ issuer: ISSUER, audience, jwks: createLocalJWKSet(jwks) });
}

export { appAudience };
