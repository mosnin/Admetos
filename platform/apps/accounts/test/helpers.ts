import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import Database from "better-sqlite3";
import { SqliteDialect } from "kysely";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { ADMETOS_ISSUER } from "@admetos/contracts";
import { admetosVerifier, authorizeUrl, pkcePair } from "@admetos/sdk/auth";
import init from "../migrations/0001_init.sql?raw";
import deviceCode from "../migrations/0002_device_code.sql?raw";
import appInstallation from "../migrations/0003_app_installation.sql?raw";
import agentPrincipal from "../migrations/0004_agent_principal.sql?raw";
import twoFactor from "../migrations/0005_two_factor.sql?raw";
import personalWorkspaceName from "../migrations/0006_personal_workspace_name.sql?raw";
import installationSubscribes from "../migrations/0007_installation_subscribes.sql?raw";
import security from "../migrations/0008_security.sql?raw";
import dataRights from "../migrations/0009_data_rights.sql?raw";
import installationTools from "../migrations/0010_installation_tools.sql?raw";
import signingKeyRetirement from "../migrations/0011_signing_key_retirement.sql?raw";
import membershipVersion from "../migrations/0012_membership_version.sql?raw";
import teams from "../migrations/0013_teams.sql?raw";
import mcpAccess from "../migrations/0014_mcp_access.sql?raw";
import workspaceSetup from "../migrations/0015_workspace_setup.sql?raw";
import approvalRequester from "../migrations/0016_approval_requester.sql?raw";
import agentColor from "../migrations/0017_agent_color.sql?raw";
import mcpBoundaries from "../migrations/0018_mcp_boundaries.sql?raw";
import mcpGrant from "../migrations/0019_mcp_grant.sql?raw";
import mcpDirectory from "../migrations/0020_mcp_directory.sql?raw";
import mcpTargets from "../migrations/0021_mcp_targets.sql?raw";
import mcpClients from "../migrations/0022_mcp_clients.sql?raw";
import mcpKeySelection from "../migrations/0023_mcp_key_selection.sql?raw";
import mcpKeyActivity from "../migrations/0024_mcp_key_activity.sql?raw";
import mcpReceipts from "../migrations/0025_mcp_revision_receipts.sql?raw";
import mcpReadGrants from "../migrations/0029_mcp_read_grants.sql?raw";
import mcpConsentReads from "../migrations/0030_mcp_consent_reads.sql?raw";
import mcpKeySlots from "../migrations/0038_mcp_key_slots.sql?raw";
import mcpDisconnect from "../migrations/0041_mcp_disconnect.sql?raw";
import mcpIssueTogether from "../migrations/0042_mcp_issue_together.sql?raw";
import mcpPersonalTickets from "../migrations/0040_mcp_personal_tickets.sql?raw";
import mcpOAuthTickets from "../migrations/0039_mcp_oauth_tickets.sql?raw";
import mcpAgentRequirements from "../migrations/0037_mcp_agent_requirements.sql?raw";
import mcpAgentSpend from "../migrations/0036_mcp_agent_spend.sql?raw";
import mcpAgentReads from "../migrations/0035_mcp_agent_reads.sql?raw";
import mcpInputs from "../migrations/0034_mcp_input_limits.sql?raw";
import mcpApproval from "../migrations/0033_mcp_change_approval.sql?raw";
import mcpReview from "../migrations/0032_mcp_change_review.sql?raw";
import mcpSafety from "../migrations/0031_mcp_safety.sql?raw";
import mcpFixedReads from "../migrations/0028_mcp_fixed_reads.sql?raw";
import mcpProofs from "../migrations/0027_mcp_proofs.sql?raw";
import mcpConsent from "../migrations/0026_mcp_consent.sql?raw";
import type { ActivityOptions } from "../src/activity.js";
import { createApp, type AppOptions } from "../src/app.js";
import { createAuth, type AuthDeps } from "../src/auth.js";
import { appAudience } from "../src/apps.js";
import { registerAppFromManifest, type RegisteredApp } from "../src/clients.js";
import { recordingMailer } from "../src/mailer.js";
import type { ManifestFetcher } from "../src/operator.js";
import type { GoogleConfig } from "../src/google.js";

export const ISSUER = ADMETOS_ISSUER;

/** Every file in migrations/, in order, as wrangler applies them. */
export const MIGRATIONS = [init, deviceCode, appInstallation, agentPrincipal, twoFactor, personalWorkspaceName, installationSubscribes, security, dataRights, installationTools, signingKeyRetirement, membershipVersion, teams, mcpAccess, workspaceSetup, approvalRequester, agentColor, mcpBoundaries, mcpGrant, mcpDirectory, mcpTargets, mcpClients, mcpKeySelection, mcpKeyActivity, mcpReceipts, mcpConsent, mcpProofs, mcpFixedReads, mcpReadGrants, mcpConsentReads, mcpSafety, mcpReview, mcpApproval, mcpInputs, mcpAgentReads, mcpAgentSpend, mcpAgentRequirements, mcpKeySlots, mcpOAuthTickets, mcpPersonalTickets, mcpDisconnect, mcpIssueTogether];

/**
 * A real salted hash, without scrypt's cost: for tests whose subject is how
 * many wrong passwords are counted, not how a password is stored.
 */
export const cheapPasswordHasher: NonNullable<AuthDeps["passwordHasher"]> = {
  async hash(password) {
    const salt = randomBytes(16).toString("hex");
    return `${salt}:${createHash("sha256").update(`${salt}:${password}`).digest("hex")}`;
  },
  async verify({ hash, password }) {
    const [salt, digest] = hash.split(":");
    if (!salt || !digest) return false;
    const actual = Buffer.from(createHash("sha256").update(`${salt}:${password}`).digest("hex"));
    const expected = Buffer.from(digest);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  },
};

export async function setup(
  opts: {
    activity?: ActivityOptions;
    manifestFetcher?: ManifestFetcher;
    breachedPasswordCheck?: boolean;
    passwordHasher?: AuthDeps["passwordHasher"];
    clientMetadataFetcher?: AuthDeps["clientMetadataFetcher"];
    google?: GoogleConfig;
    /** Local target rehearsal. Changes the issuer and synthetic browser
     * origin together. No request leaves the in-memory application. */
    rehearsalIssuer?: "https://accounts.admetos.invalid";
    mcpOrigin?: string;
    keyRecheck?: "read" | "compare";
    publicRecheck?: "read" | "compare";
    bus?: AppOptions["bus"];
    later?: AppOptions["later"];
    connections?: AppOptions["connections"];
    autonomy?: AppOptions["autonomy"];
    cards?: AppOptions["cards"];
    wallet?: AppOptions["wallet"];
    messaging?: AppOptions["messaging"];
    humanCheck?: AppOptions["humanCheck"];
  } = {},
) {
  const sqlite = new Database(":memory:");
  for (const sql of MIGRATIONS) sqlite.exec(sql);
  const deliveries: { uri: string; token: string }[] = [];
  const mailer = recordingMailer();
  const env = { ISSUER: opts.rehearsalIssuer ?? ISSUER, MCP_KEY_RECHECK: opts.keyRecheck, MCP_PUBLIC_RECHECK: opts.publicRecheck, BETTER_AUTH_SECRET: "test-only-secret-not-for-production-use-000", OPERATOR_USER_IDS: "" };
  const auth = createAuth(
    env,
    {
      dialect: new SqliteDialect({ database: sqlite }),
      deliverLogout: async (uri, token) => {
        deliveries.push({ uri, token });
      },
      mailer,
      // It calls api.pwnedpasswords.com; tests stay offline (one test stubs fetch and turns it on).
      breachedPasswordCheck: opts.breachedPasswordCheck ?? false,
      ...(opts.passwordHasher ? { passwordHasher: opts.passwordHasher } : {}),
      // Offline: a metadata document is only read when a test supplies a fetcher.
      clientMetadataFetcher: opts.clientMetadataFetcher ?? { fetch: async () => { throw new Error("no network in tests"); }, resolve: async () => [] },
    },
  );
  const { breachedPasswordCheck: _, passwordHasher: _hasher, clientMetadataFetcher: _cimd, rehearsalIssuer: _local, ...appOpts } = opts;
  const app = createApp(auth, env.ISSUER, { mailer, forgotFloorMs: 0, operators: env, ...appOpts });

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

export function manifest(
  overrides: Partial<{ id: string; firstParty: boolean; scopes: string[]; backchannel: boolean; agentScopes: string[]; subscribes: string[] }> = {},
): unknown {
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
    ...(overrides.subscribes ? { events: { subscribes: overrides.subscribes.map((filter) => ({ filter, endpoint: `https://${id}.example.com/events` })) } } : {}),
  };
}

/** A browser: a cookie jar over the app, redirects followed by hand. Keeps every URL it requested or was sent to. */
export class Browser {
  private jar = new Map<string, string>();
  readonly urls: string[] = [];
  constructor(private env: Env) {}

  cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.jar.size) headers.set("cookie", this.cookieHeader());
    const target = new URL(url, this.env.config.ISSUER).toString();
    this.urls.push(target);
    const res = await this.env.app.request(target, { ...init, headers });
    const loc = res.headers.get("location");
    if (loc) this.urls.push(new URL(loc, this.env.config.ISSUER).toString());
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
      headers: { origin: this.env.config.ISSUER, "content-type": "application/x-www-form-urlencoded" },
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

/** The code in the newest code email to `to`: the first line of its text. */
export function lastCode(env: Env, to: string): string {
  const mail = [...env.mail].reverse().find((m) => m.to === to && m.tag.endsWith("-code"));
  if (!mail) throw new Error(`no code mail to ${to}`);
  const code = /^(\d{6})\n/.exec(mail.text)?.[1];
  if (!code) throw new Error("mail has no code");
  return code;
}

/**
 * Sign in by emailed code through the pages: email, code, and for a new
 * account its name. Returns the response that leaves the sign-in pages (a
 * redirect to where the person was going, or the two-factor page).
 */
export async function signInWithCode(
  env: Env,
  browser: Browser,
  email: string,
  opts: { oauthQuery?: string; next?: string; name?: string } = {},
): Promise<Response> {
  const resume: Record<string, string> = opts.oauthQuery ? { oauth_query: opts.oauthQuery } : opts.next ? { next: opts.next } : {};
  const codePage = await browser.post("/login", { email, ...resume });
  if (codePage.status !== 200) throw new Error(`expected the code page, got ${codePage.status}`);
  const res = await browser.post("/login/code", { email, code: lastCode(env, email), ...resume });
  const to = res.headers.get("location");
  if (res.status !== 303 || !to || new URL(to, ISSUER).pathname !== "/welcome") return res;
  return browser.post("/welcome", { name: opts.name ?? "Ada", next: new URL(to, ISSUER).searchParams.get("next")! });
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
 * Sign up a new user by emailed code through the real pages, starting from an
 * authorization request. With `org`, the person also creates that team from
 * the console before carrying on, and picks it on /select-org (they then have
 * two spaces). Ends at consent or the callback.
 */
export async function signUpThroughPages(env: Env, browser: Browser, pending: Pending, user: { email: string; org?: string }) {
  const login = await follow(browser, pending.url);
  if (!new URL(login.url).pathname.startsWith("/login")) throw new Error(`expected login, got ${login.url}`);
  const signedIn = await signInWithCode(env, browser, user.email, { oauthQuery: queryOf(login.url) });
  const next = location(signedIn);
  if (!user.org) return follow(browser, next);
  const created = await browser.post("/orgs", { name: user.org, slug: user.org });
  if (created.status !== 303) throw new Error(`team not created: ${created.status}`);
  const selectOrg = await follow(browser, next);
  if (!new URL(selectOrg.url).pathname.startsWith("/select-org")) throw new Error(`expected select-org, got ${selectOrg.url}`);
  const orgId = (env.sqlite.prepare(`select "id" from "organization" where "slug" = ?`).get(user.org) as { id: string }).id;
  const afterOrg = await browser.post("/select-org", { organizationId: orgId, oauth_query: queryOf(selectOrg.url) });
  return follow(browser, location(afterOrg));
}

export async function consent(browser: Browser, consentUrl: string, accept = true): Promise<string> {
  const body = new URLSearchParams({ accept: String(accept), oauth_query: queryOf(consentUrl) });
  if (accept && new URL(consentUrl, ISSUER).searchParams.get("resource") === "urn:admetos:mcp") {
    // Simulate a user selecting every optional scope displayed by Accounts.
    const page = await (await browser.fetch(consentUrl)).text();
    const stamp = /name="mcp_review" value="([^"]+)"/.exec(page)?.[1];
    if (!stamp) throw Error("Missing MCP consent review");
    body.set("mcp_review", stamp);
    for (const match of page.matchAll(/name="permission" value="([^"]+)"/g)) body.append("permission", match[1]!);
  }
  const res = await browser.fetch("/consent", {
    method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: body.toString(),
  });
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
  const res = await browser.post("/login/password", { email, password });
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
  const res = await browser.post("/login/password", OPERATOR);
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

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) for a base32 key, as an authenticator app computes it. */
export function totp(key: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of key.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
