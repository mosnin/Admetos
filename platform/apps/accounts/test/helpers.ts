import Database from "better-sqlite3";
import { SqliteDialect } from "kysely";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { ADMETOS_ISSUER } from "@admetos/contracts";
import { admetosVerifier, authorizeUrl, pkcePair } from "@admetos/sdk/auth";
import init from "../migrations/0001_init.sql?raw";
import deviceCode from "../migrations/0002_device_code.sql?raw";
import appInstallation from "../migrations/0003_app_installation.sql?raw";
import agentPrincipal from "../migrations/0004_agent_principal.sql?raw";
import type { ActivityOptions } from "../src/activity.js";
import { createApp } from "../src/app.js";
import { createAuth } from "../src/auth.js";
import { appAudience } from "../src/apps.js";
import { registerAppFromManifest, type RegisteredApp } from "../src/clients.js";
import { recordingMailer } from "../src/mailer.js";
import type { ManifestFetcher } from "../src/operator.js";

export const ISSUER = ADMETOS_ISSUER;

/** Every file in migrations/, in order, as wrangler applies them. */
export const MIGRATIONS = [init, deviceCode, appInstallation, agentPrincipal];

export async function setup(opts: { activity?: ActivityOptions; manifestFetcher?: ManifestFetcher } = {}) {
  const sqlite = new Database(":memory:");
  for (const sql of MIGRATIONS) sqlite.exec(sql);
  const deliveries: { uri: string; token: string }[] = [];
  const mailer = recordingMailer();
  const env = { ISSUER, BETTER_AUTH_SECRET: "test-only-secret-not-for-production-use-000", OPERATOR_USER_IDS: "" };
  const auth = createAuth(
    env,
    {
      dialect: new SqliteDialect({ database: sqlite }),
      deliverLogout: async (uri, token) => {
        deliveries.push({ uri, token });
      },
      mailer,
    },
  );
  const app = createApp(auth, ISSUER, { mailer, forgotFloorMs: 0, operators: env, ...opts });

  // A platform operator, the only principal allowed to register apps.
  const { headers, response } = await auth.api.signUpEmail({
    body: { name: "Operator", email: "operator@example.com", password: "operator password 1" },
    returnHeaders: true,
  });
  env.OPERATOR_USER_IDS = response.user.id;
  const operator = new Headers({ cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
  return { auth, app, sqlite, deliveries, operator, mail: mailer.sent, config: env };
}

export type Env = Awaited<ReturnType<typeof setup>>;

export function register(env: Env, input: unknown): Promise<RegisteredApp> {
  return registerAppFromManifest(env.auth, input, { headers: env.operator });
}

export function manifest(overrides: Partial<{ id: string; firstParty: boolean; scopes: string[]; backchannel: boolean; agentScopes: string[] }> = {}): unknown {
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
      ...(overrides.agentScopes ? { agents: { scopes: overrides.agentScopes } } : {}),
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
  nonce: string;
  app: RegisteredApp;
}

/** The link in the newest email to `to` (optionally with a tag). */
export function lastLink(env: Env, to: string, tag?: string): string {
  const mail = [...env.mail].reverse().find((m) => m.to === to && (!tag || m.tag === tag));
  if (!mail) throw new Error(`no mail to ${to}`);
  const link = /https?:\/\/\S+/.exec(mail.text)?.[0];
  if (!link) throw new Error("mail has no link");
  return link;
}

/** Mark an address verified directly, for tests about something else. */
export function markVerified(env: Env, email: string) {
  env.sqlite.prepare(`update "user" set "emailVerified" = 1 where "email" = ?`).run(email);
}

export async function startAuthorize(app: RegisteredApp, opts: { scopes?: string[]; orgHint?: string; redirectUri?: string } = {}): Promise<Pending> {
  const { verifier, challenge } = await pkcePair();
  const state = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  const url = authorizeUrl({
    issuer: ISSUER,
    clientId: app.clientId,
    redirectUri: opts.redirectUri ?? `https://${app.appId}.example.com/callback`,
    scopes: (opts.scopes ?? ["openid", "profile", "email", "org:read"]) as never,
    state,
    nonce,
    codeChallenge: challenge,
    ...(opts.orgHint ? { orgHint: opts.orgHint } : {}),
  });
  return { url, verifier, state, nonce, app };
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

/**
 * Sign up a new user, verify the address from the emailed link, and create an
 * org through the real pages, ending at consent or the callback.
 */
export async function signUpThroughPages(env: Env, browser: Browser, pending: Pending, user: { email: string; org: string }) {
  const login = await follow(browser, pending.url);
  if (!new URL(login.url).pathname.startsWith("/login")) throw new Error(`expected login, got ${login.url}`);
  const afterLogin = await browser.post("/login", {
    mode: "sign-up",
    name: "Ada",
    email: user.email,
    password: "correct horse battery",
    oauth_query: queryOf(login.url),
  });
  const check = await follow(browser, location(afterLogin));
  if (new URL(check.url).pathname !== "/verify") throw new Error(`expected /verify, got ${check.url}`);
  const selectOrg = await follow(browser, lastLink(env, user.email, "verify-email"));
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

/** A verified user signed in through /login, with a browser holding the session. */
export async function person(env: Env, email: string, opts: { verified?: boolean } = {}) {
  const password = "correct horse battery";
  const { user } = await env.auth.api.signUpEmail({ body: { name: email.split("@")[0]!, email, password } });
  if (opts.verified !== false) markVerified(env, email);
  const browser = new Browser(env);
  const res = await browser.post("/login", { mode: "sign-in", email, password });
  if (res.status !== 303) throw new Error(`sign-in failed: ${res.status}`);
  return { id: user.id, email, browser, headers: new Headers({ cookie: browser.cookieHeader() }) };
}

/** An org owned by `owner`, with `member` added as a plain member. */
export async function org(env: Env, slug: string) {
  const owner = await person(env, `owner@${slug}.example`);
  const created = await env.auth.api.createOrganization({ headers: owner.headers, body: { name: slug.toUpperCase(), slug } });
  const member = await person(env, `member@${slug}.example`);
  await env.auth.api.addMember({ body: { userId: member.id, organizationId: created!.id, role: "member" } });
  return { id: created!.id, slug, owner, member };
}

const OPERATOR = { email: "operator@example.com", password: "operator password 1" };

/** The operator from `setup`, signed in through /login with a verified address. */
export async function operatorBrowser(env: Env): Promise<Browser> {
  markVerified(env, OPERATOR.email);
  const browser = new Browser(env);
  const res = await browser.post("/login", { mode: "sign-in", ...OPERATOR });
  if (res.status !== 303) throw new Error(`operator sign-in failed: ${res.status}`);
  return browser;
}

function unescapeHtml(value: string): string {
  return value.replace(/&(quot|amp|lt|gt|#39);/g, (_, e: string) => ({ quot: '"', amp: "&", lt: "<", gt: ">", "#39": "'" })[e] ?? "");
}

/** The text of the element with this id on a page, if any. */
export function textById(html: string, id: string): string | undefined {
  const m = new RegExp(`id="${id}">([^<]*)<`).exec(html);
  return m ? unescapeHtml(m[1]!) : undefined;
}

/**
 * Register or update an app as an operator does in production: paste the
 * manifest on /operator/apps, review, confirm, and read the result page.
 */
export async function registerThroughPage(
  env: Env,
  input: unknown,
  opts: { browser?: Browser; rotate?: boolean; move?: boolean } = {},
): Promise<{ appId: string; clientId: string; clientSecret?: string; nativeClientId?: string; page: string }> {
  const browser = opts.browser ?? (await operatorBrowser(env));
  const review = await browser.post("/operator/apps/review", { manifest: JSON.stringify(input) });
  const reviewed = await review.text();
  if (review.status !== 200) throw new Error(`review refused (${review.status}): ${reviewed}`);
  const manifest = /name="manifest" value="([^"]*)"/.exec(reviewed)?.[1];
  if (!manifest) throw new Error("review page carries no manifest");
  const done = await browser.post("/operator/apps", { manifest: unescapeHtml(manifest), ...(opts.rotate ? { rotate: "true" } : {}), ...(opts.move ? { move: "true" } : {}) });
  const page = await done.text();
  const clientId = textById(page, "client-id");
  if (done.status !== 200 || !clientId) throw new Error(`registration failed (${done.status}): ${page}`);
  const clientSecret = textById(page, "client-secret");
  const nativeClientId = textById(page, "native-client-id");
  return {
    appId: (JSON.parse(unescapeHtml(manifest)) as { id: string }).id,
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    ...(nativeClientId ? { nativeClientId } : {}),
    page,
  };
}
