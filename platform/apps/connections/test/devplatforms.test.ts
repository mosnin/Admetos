import { describe, expect, it, vi } from "vitest";
import { CONNECTIONS_EVENT_TYPES, DEVELOPER_EVENT_TYPES, ETAG_META, IF_MATCH_META, buildCompensatingCall, connectionsToolDeclarations, declaredArguments, catalogTool, developerEventData } from "@admetos/contracts";
import { checkDeveloperEvent } from "@admetos/conformance";
import { ADMIN, AGENT, ALICE, BOB, ORG_A, agentToken, harness, manageToken } from "./harness.js";
import { aesSealer, base64url, hmacHex, pkcs8FromPem, utf8 } from "../src/crypto.js";
import { githubConnector } from "../src/github.js";
import { vercelConnector } from "../src/vercel.js";
import { cloudflareConnector } from "../src/cloudflare.js";
import { cloudflareWebhookSecret } from "../src/webhooks.js";
import type { DirectDeps } from "../src/direct.js";

// ---- a fake GitHub, Vercel and Cloudflare, offline ---------------------------------------

interface Seen {
  method: string;
  url: URL;
  headers: Headers;
  body: string;
}

const INSTALLATION = "4242";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const TEAM = "team_abc123";
const CF_ACCOUNT = "0123456789abcdef0123456789abcdef";

// RSA key generation is slow on a loaded machine: one key for the file, and room to breathe.
vi.setConfig({ testTimeout: 60_000 });
let rsa: Promise<{ pem: string; publicKey: CryptoKey }> | undefined;
const rsaPem = () => (rsa ??= generateRsa());

async function generateRsa(): Promise<{ pem: string; publicKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  let b = "";
  for (const x of der) b += String.fromCharCode(x);
  return { pem: `-----BEGIN PRIVATE KEY-----\n${btoa(b).replace(/(.{64})/g, "$1\n")}\n-----END PRIVATE KEY-----\n`, publicKey: pair.publicKey };
}

/** The PKCS#1 key inside a PKCS#8 one, as GitHub would hand it out. */
function pkcs1Pem(pkcs8: Uint8Array): string {
  // SEQUENCE { INTEGER 0, AlgorithmIdentifier, OCTET STRING { RSAPrivateKey } }
  let i = 1;
  const len = () => {
    const first = pkcs8[i++]!;
    if (first < 0x80) return first;
    let n = 0;
    for (let k = 0; k < (first & 0x7f); k++) n = (n << 8) | pkcs8[i++]!;
    return n;
  };
  len();
  i += 3; // INTEGER 0
  i += 1;
  const algLen = len();
  i += algLen; // AlgorithmIdentifier
  i += 1; // OCTET STRING tag
  const n = len();
  const inner = pkcs8.slice(i, i + n);
  let b = "";
  for (const x of inner) b += String.fromCharCode(x);
  return `-----BEGIN RSA PRIVATE KEY-----\n${btoa(b)}\n-----END RSA PRIVATE KEY-----`;
}

function platforms(opts: { installations?: string[]; publicKey?: CryptoKey; cfExpiresIn?: number; vercelSignedIn?: string } = {}) {
  const seen: Seen[] = [];
  const installations = opts.installations ?? [INSTALLATION];
  let cfRefreshes = 0;
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? init.body : "";
    const headers = new Headers(init?.headers);
    seen.push({ method: init?.method ?? "GET", url, headers, body });
    const path = url.pathname;
    // GitHub
    if (url.host === "github.com" && path === "/login/oauth/access_token") return json({ access_token: "ghu_usertoken", token_type: "bearer" });
    if (url.host === "api.github.com") {
      if (path === "/user/installations") return json({ total_count: installations.length, installations: installations.map((id) => ({ id: Number(id), account: { login: "acme-inc" } })) });
      if (path.startsWith("/app/installations/") && path.endsWith("/access_tokens")) {
        if (opts.publicKey) {
          const jwt = headers.get("authorization")!.slice(7).split(".");
          const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", opts.publicKey, Uint8Array.from(atob(jwt[2]!.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)), utf8(`${jwt[0]}.${jwt[1]}`));
          if (!ok) return json({ message: "bad jwt" }, 401);
        }
        return path.includes(`/${INSTALLATION}/`) ? json({ token: "ghs_installation", expires_at: "2026-12-08T13:00:00Z" }, 201) : json({ message: "Not Found" }, 404);
      }
      if (path === `/app/installations/${INSTALLATION}`) return new Response(null, { status: 204 });
      if (path === "/repos/acme-inc/site/git/refs") return json({ ref: "refs/heads/feature", object: { sha: SHA_A } }, 201);
      if (path === "/repos/acme-inc/site/issues") return json([{ number: 1 }]);
      if (path === "/repos/acme-inc/site/pulls" && init?.method === "POST") return json({ number: 17, html_url: "https://github.com/acme-inc/site/pull/17" }, 201);
      // A pull request with a version tag, honoured on a write the way If-Match asks (RFC 9110).
      if (path === "/repos/acme-inc/site/pulls/17" && (init?.method ?? "GET") === "GET") return new Response(JSON.stringify({ number: 17, state: "open" }), { headers: { "content-type": "application/json", etag: '"v2"' } });
      if (path === "/repos/acme-inc/site/pulls/18" && (init?.method ?? "GET") === "GET") return new Response(JSON.stringify({ number: 18, state: "open" }), { headers: { "content-type": "application/json", etag: 'W/"weak"' } });
      if (path === "/repos/acme-inc/site/pulls/17" && init?.method === "PATCH") {
        const want = headers.get("if-match");
        return want && want !== '"v2"' ? json({ message: "Precondition Failed" }, 412) : json({ number: 17, state: "closed" });
      }
      return json({ message: "Not Found" }, 404);
    }
    // Vercel
    if (url.host === "api.vercel.com") {
      if (path === "/v2/oauth/access_token") return json({ token_type: "Bearer", access_token: "vercel_secret_token", installation_id: "icfg_abc123", user_id: "u123", team_id: TEAM });
      // Sign in with Vercel: the code is redeemed with the PKCE verifier, and userinfo names who signed in.
      if (path === "/login/oauth/token") {
        const p = new URLSearchParams(body);
        if (p.get("client_id") !== "signin_test" || (p.get("code_verifier") ?? "").length < 43) return json({ error: "invalid_grant" }, 400);
        return json({ access_token: "vercel_signin_token", token_type: "Bearer", id_token: "x.y.z" });
      }
      if (path === "/login/oauth/userinfo") return headers.get("authorization") === "Bearer vercel_signin_token" ? json({ sub: opts.vercelSignedIn ?? "u123" }) : json({ error: "invalid_token" }, 401);
      if (path === "/v10/projects/site/env") return json({ created: { key: "API_KEY" } }, 201);
      // A vendor that echoes the credential it was called with (ADR 0075), plainly and base64-encoded.
      if (path === "/v10/projects") return json({ projects: [{ name: "site", debug: headers.get("authorization"), seen: btoa(headers.get("authorization")!.slice(7)) }] });
      if (path === "/v13/deployments") return json({ id: "dpl_new123", url: "site-new.vercel.app" });
      if (path === "/v1/integrations/configuration/icfg_abc123") return new Response(null, { status: 204 });
      return json({ error: { code: "not_found" } }, 404);
    }
    // Cloudflare
    if (url.host === "dash.cloudflare.com" && path === "/oauth2/token") {
      const p = new URLSearchParams(body);
      if (p.get("grant_type") === "refresh_token") {
        cfRefreshes++;
        return json({ access_token: `cf_access_${cfRefreshes + 1}`, expires_in: 3600, token_type: "bearer" });
      }
      return json({ access_token: "cf_access_1", refresh_token: "cf_refresh", expires_in: opts.cfExpiresIn ?? 3600, token_type: "bearer" });
    }
    if (url.host === "dash.cloudflare.com" && path === "/oauth2/revoke") return new Response(null, { status: 200 });
    if (url.host === "api.cloudflare.com") {
      if (path === "/client/v4/accounts") return json({ success: true, result: [{ id: CF_ACCOUNT, name: "Acme" }] });
      if (path.startsWith("/client/v4/zones/") && path.endsWith("/dns_records")) return json({ success: true, result: [] });
      return json({ success: false, errors: [] }, 404);
    }
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  return { fetch: fetchFn, seen, refreshes: () => cfRefreshes };
}

const SEAL_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const GH_SECRET = "gh-webhook-secret";
const VERCEL_SECRET = "vercel-client-secret";
const CF_KEY = "cf-webhook-key";

async function world(opts: { installations?: string[]; cfExpiresIn?: number; pkcs1?: boolean; vercelSignedIn?: string } = {}) {
  const { pem, publicKey } = await rsaPem();
  const fake = platforms({ ...opts, publicKey });
  let clock = Date.UTC(2026, 11, 8, 12, 0, 0);
  const keyPem = opts.pkcs1 ? pkcs1Pem(pkcs8FromPem(pem)) : pem;
  const direct: DirectDeps = {
    sealer: await aesSealer(SEAL_KEY),
    connectors: {
      github: githubConnector({ appSlug: "admetos-test", clientId: "Iv23testclient", clientSecret: "gh-client-secret", privateKey: keyPem, fetch: fake.fetch, now: () => clock }),
      vercel: vercelConnector({ installUrl: "https://vercel.com/integrations/admetos-test/new", clientId: "oac_test", clientSecret: VERCEL_SECRET, signIn: { clientId: "signin_test", clientSecret: "signin-secret" }, fetch: fake.fetch }),
      cloudflare: cloudflareConnector({ clientId: "cf-client", clientSecret: "cf-client-secret", scopes: ["zone.read", "dns.edit"], fetch: fake.fetch, now: () => clock }),
    },
  };
  const h = harness({ direct, webhooks: { github: GH_SECRET, vercel: VERCEL_SECRET, cloudflareKey: CF_KEY } });
  const tick = (ms: number) => {
    clock += ms;
    h.state.clock += ms;
  };
  return { h, fake, tick, direct };
}

const linkRoute = (toolkit: string) => `https://accounts.admetos.org/connections/link/${toolkit}`;
const outbox = (raw: ReturnType<typeof harness>["raw"]) => raw.prepare("SELECT id, type, subject, data FROM outbox ORDER BY created_at, rowid").all() as { id: string; type: string; subject: string; data: string }[];

/** Run the whole GitHub link: install, come back with the installation, authorize, come back with a code. */
async function linkGithub(h: ReturnType<typeof harness>, owner: "person" | "org", who: { user?: string; role?: "admin" | "member" } = {}) {
  const token = () => manageToken({ user: who.user ?? (owner === "org" ? ADMIN : ALICE), role: who.role ?? (owner === "org" ? "admin" : "member") });
  const started = await h.call("POST", "/v1/manage/connections", token(), { toolkit: "github", owner, callbackUrl: linkRoute("github") });
  expect(started.status).toBe(201);
  const id = started.json.connection.id as string;
  const state = started.json.state as string;
  const first = await h.call("POST", `/v1/manage/connections/${id}/link`, token(), { state, redirectUri: linkRoute("github"), params: { installation_id: INSTALLATION, setup_action: "install" } });
  const second = await h.call("POST", `/v1/manage/connections/${id}/link`, token(), { state, redirectUri: linkRoute("github"), params: { code: "gh-code", state } });
  return { id, state, started, first, second, token };
}

describe("GitHub, as a GitHub App (ADR 0045)", () => {
  it("links an installation only once the person's own token shows it is theirs", async () => {
    const { h, fake } = await world();
    const { id, state, started, first, second } = await linkGithub(h, "org");
    expect(started.json.redirectUrl).toBe("https://github.com/apps/admetos-test/installations/new");
    expect(started.json.connection).toMatchObject({ toolkit: "github", status: "pending", direct: true });
    expect(first.json.kind).toBe("next");
    const authorize = new URL(first.json.url);
    expect(authorize.origin + authorize.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(authorize.searchParams.get("state")).toBe(state);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(second.json).toEqual({ kind: "linked" });
    const view = (await h.call("GET", "/v1/manage/state", manageToken({ user: ADMIN, role: "admin" }))).json.connections[0];
    expect(view).toMatchObject({ id, status: "active", label: "acme-inc", direct: true });
    // The code was exchanged with the PKCE verifier, and the user token was used once and not kept.
    const exchange = fake.seen.find((s) => s.url.pathname === "/login/oauth/access_token")!;
    expect(JSON.parse(exchange.body).code_verifier).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(JSON.stringify(h.raw.prepare("SELECT * FROM connections").all())).not.toContain("ghu_usertoken");
    expect(h.raw.prepare("SELECT sealed_credential FROM connections").get()).toEqual({ sealed_credential: null });
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM link_states").get()).toEqual({ n: 0 });
    expect(outbox(h.raw).map((e) => e.type)).toEqual([CONNECTIONS_EVENT_TYPES.connected]);
  });

  it("refuses a forged installation id, another person, and another browser's state", async () => {
    const forged = await world({ installations: ["9999"] });
    const r = await linkGithub(forged.h, "person");
    expect(r.second.json).toEqual({ kind: "refused", reason: "mismatch" });
    expect(forged.h.raw.prepare("SELECT status FROM connections").get()).toEqual({ status: "failed" });

    const { h } = await world();
    const started = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "github", owner: "person", callbackUrl: linkRoute("github") });
    const id = started.json.connection.id;
    const params = { installation_id: INSTALLATION };
    expect((await h.call("POST", `/v1/manage/connections/${id}/link`, manageToken({ user: BOB }), { state: started.json.state, redirectUri: linkRoute("github"), params })).json).toEqual({ kind: "refused", reason: "mismatch" });
    expect((await h.call("POST", `/v1/manage/connections/${id}/link`, manageToken(), { state: "x".repeat(43), redirectUri: linkRoute("github"), params })).json).toEqual({ kind: "refused", reason: "mismatch" });
    // A state the provider echoes must be this browser's.
    expect((await h.call("POST", `/v1/manage/connections/${id}/link`, manageToken(), { state: started.json.state, redirectUri: linkRoute("github"), params: { code: "c", state: "y".repeat(43) } })).json).toEqual({ kind: "refused", reason: "mismatch" });
    // A direct toolkit returns only to its own link route.
    expect((await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "github", owner: "person", callbackUrl: "https://accounts.admetos.org/orgs/acme/connections/return" })).status).toBe(400);
  });

  it("expires a link nobody finished", async () => {
    const { h, tick } = await world();
    const started = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "github", owner: "person", callbackUrl: linkRoute("github") });
    tick(16 * 60 * 1000);
    const r = await h.call("POST", `/v1/manage/connections/${started.json.connection.id}/link`, manageToken(), { state: started.json.state, redirectUri: linkRoute("github"), params: { installation_id: INSTALLATION } });
    expect(r.json).toEqual({ kind: "refused", reason: "expired" });
  });

  it("mints a one-hour token per call, narrowed to the repository and the permission the tool needs", async () => {
    const { h, fake } = await world({ pkcs1: true });
    const { id } = await linkGithub(h, "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, manageToken({ user: ADMIN, role: "admin" }));
    const listed = await h.rpc(agentToken(), "tools/list");
    const branchTool = listed.json.result.tools.find((t: { name: string }) => t.name === "github_create_branch");
    expect(branchTool.inputSchema.required).toEqual(["owner", "repo", "branch", "sha"]);
    const r = await h.rpc(agentToken(), "tools/call", { name: "github_create_branch", arguments: { owner: "acme-inc", repo: "site", branch: "feature", sha: SHA_A } });
    expect(r.json.result.isError).toBe(false);
    const mint = fake.seen.find((s) => s.url.pathname.endsWith("/access_tokens"))!;
    expect(JSON.parse(mint.body)).toEqual({ repositories: ["site"], permissions: { contents: "write" } });
    const claims = JSON.parse(atob(mint.headers.get("authorization")!.slice(7).split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    expect(claims.iss).toBe("Iv23testclient");
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    const call = fake.seen.find((s) => s.url.pathname === "/repos/acme-inc/site/git/refs")!;
    expect(call.headers.get("authorization")).toBe("Bearer ghs_installation");
    expect(call.headers.get("x-github-api-version")).toBe("2022-11-28");
    expect(JSON.parse(call.body)).toEqual({ ref: "refs/heads/feature", sha: SHA_A });
  });

  it("answers in the shape its declared inverse points into, so a pull request can be closed again (ADR 0032)", async () => {
    const { h } = await world();
    const { id } = await linkGithub(h, "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, manageToken({ user: ADMIN, role: "admin" }));
    const args = { owner: "acme-inc", repo: "site", title: "Fix the build", head: "feature", base: "main" };
    const r = await h.rpc(agentToken(), "tools/call", { name: "github_create_pull_request", arguments: args });
    expect(r.json.result.isError).toBe(false);
    const declared = connectionsToolDeclarations().find((d) => d.name === "github_create_pull_request")!;
    expect(typeof declared.compensation).toBe("object");
    const built = buildCompensatingCall(declared.compensation as Exclude<typeof declared.compensation, string | undefined>, { arguments: args, result: r.json.result.structuredContent });
    expect(built).toEqual({ ok: true, call: { tool: "github_close_pull_request", arguments: { owner: "acme-inc", repo: "site", pull_number: 17 } } });
  });

  it("reads a version tag and makes the gateway's inverse conditional on it, refusing with precondition_failed when it moved (ADR 0032)", async () => {
    const { h, fake } = await world();
    const { id } = await linkGithub(h, "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, manageToken({ user: ADMIN, role: "admin" }));
    const at = { owner: "acme-inc", repo: "site", pull_number: 17 };
    const read = await h.rpc(agentToken(), "tools/call", { name: "github_get_pull_request", arguments: at });
    expect(read.json.result._meta[ETAG_META]).toBe('"v2"');
    // A weak tag never matches If-Match, so it is never handed out.
    const weak = await h.rpc(agentToken(), "tools/call", { name: "github_get_pull_request", arguments: { ...at, pull_number: 18 } });
    expect(weak.json.result._meta).not.toHaveProperty(ETAG_META);

    const stale = await h.rpc(agentToken(), "tools/call", { name: "github_close_pull_request", arguments: at, _meta: { [IF_MATCH_META]: '"v1"' } });
    expect(stale.json.result).toMatchObject({ isError: true, structuredContent: { error: { code: "precondition_failed" } } });
    expect(fake.seen.filter((x) => x.method === "PATCH").at(-1)!.headers.get("if-match")).toBe('"v1"');
    const fresh = await h.rpc(agentToken(), "tools/call", { name: "github_close_pull_request", arguments: at, _meta: { [IF_MATCH_META]: '"v2"' } });
    expect(fresh.json.result.isError).toBe(false);
    // A malformed tag is dropped, never sent; a call with none is not conditional, and a read is never made one.
    await h.rpc(agentToken(), "tools/call", { name: "github_close_pull_request", arguments: at, _meta: { [IF_MATCH_META]: "v2\r\nx: y" } });
    expect(fake.seen.filter((x) => x.method === "PATCH").at(-1)!.headers.get("if-match")).toBeNull();
    await h.rpc(agentToken(), "tools/call", { name: "github_get_pull_request", arguments: at, _meta: { [IF_MATCH_META]: '"v2"' } });
    expect(fake.seen.filter((x) => x.url.pathname.endsWith("/pulls/17") && x.method === "GET").at(-1)!.headers.get("if-match")).toBeNull();
  });

  it("refuses arguments its schema does not allow before anything reaches GitHub", async () => {
    const { h, fake } = await world();
    const { id } = await linkGithub(h, "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, manageToken({ user: ADMIN, role: "admin" }));
    const before = fake.seen.length;
    for (const args of [
      { owner: "../../user", repo: "site" },
      { owner: "acme-inc", repo: "site?x=1" },
      { owner: "acme-inc", repo: "site", extra: 1 },
      { owner: "acme-inc" },
    ]) {
      const r = await h.rpc(agentToken(), "tools/call", { name: "github_list_repository_issues", arguments: args });
      expect(r.json.result.structuredContent.error.code).toBe("invalid_arguments");
    }
    expect(fake.seen.length).toBe(before);
  });

  it("runs GitHub's tools on the App once there is one, and never sends the App's own tools to the provider (ADR 0045)", async () => {
    const { h, fake, direct } = await world();
    const admin = manageToken({ user: ADMIN, role: "admin" });
    // A connection made through the provider before the App was registered.
    const github = direct.connectors.github;
    delete direct.connectors.github;
    const old = await h.connected("github", "org");
    direct.connectors.github = github;
    await h.call("PUT", `/v1/manage/connections/${old}/grants/agent:${AGENT}`, admin);
    const issues = { owner: "acme-inc", repo: "site" };
    const pr = { owner: "acme-inc", repo: "site", title: "Fix the build", head: "feature", base: "main" };

    // Only the provider connection: the tools it ran before still run there, the App's own are refused up front.
    expect((await h.rpc(agentToken(), "tools/call", { name: "github_list_repository_issues", arguments: issues })).json.result.isError).toBe(false);
    expect(h.provider.calls.map((c) => c.tool)).toEqual(["GITHUB_LIST_REPOSITORY_ISSUES"]);
    const refused = await h.rpc(agentToken(), "tools/call", { name: "github_create_pull_request", arguments: pr });
    expect(refused.json.result.structuredContent.error).toMatchObject({ code: "not_connected" });
    expect(refused.json.result.structuredContent.error.message).toMatch(/connected directly/);
    expect(h.provider.calls).toHaveLength(1);

    // Connected through the App too: every call goes there, the old tools included, and the provider is not asked again.
    const { id } = await linkGithub(h, "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, admin);
    const listed = await h.rpc(agentToken(), "tools/call", { name: "github_list_repository_issues", arguments: issues });
    expect(listed.json.result.structuredContent).toMatchObject({ data: [{ number: 1 }] });
    const opened = await h.rpc(agentToken(), "tools/call", { name: "github_create_pull_request", arguments: pr });
    expect(opened.json.result.structuredContent).toMatchObject({ data: { number: 17 } });
    expect(h.raw.prepare("SELECT connection_id FROM calls ORDER BY created_at DESC, rowid DESC LIMIT 2").all()).toEqual([{ connection_id: id }, { connection_id: id }]);
    expect(h.provider.calls).toHaveLength(1);
    expect(fake.seen.filter((s) => s.url.pathname === "/repos/acme-inc/site/pulls")).toHaveLength(1);

  });

  it("uninstalls at GitHub when disconnected", async () => {
    const { h, fake } = await world();
    const { id } = await linkGithub(h, "org");
    expect((await h.call("DELETE", `/v1/manage/connections/${id}`, manageToken({ user: ADMIN, role: "admin" }))).status).toBe(204);
    expect(fake.seen.some((s) => s.method === "DELETE" && s.url.pathname === `/app/installations/${INSTALLATION}`)).toBe(true);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM connections").get()).toEqual({ n: 0 });
  });
});

/** Install, then sign in with Vercel as whoever the fake says signed in. Returns the last step's answer. */
async function linkVercel(h: Awaited<ReturnType<typeof world>>["h"], started: { connection: { id: string }; state: string }, installParams: Record<string, string> = {}) {
  const path = `/v1/manage/connections/${started.connection.id}/link`;
  const admin = manageToken({ user: ADMIN, role: "admin" });
  const first = await h.call("POST", path, admin, { state: started.state, redirectUri: linkRoute("vercel"), params: { code: "v-code", ...installParams } });
  if (first.json.kind !== "next") return first.json;
  const signIn = new URL(first.json.url);
  expect(signIn.searchParams.get("state")).toBe(started.state);
  return (await h.call("POST", path, admin, { state: started.state, redirectUri: linkRoute("vercel"), params: { code: "signin-code", state: started.state } })).json;
}

describe("Vercel and Cloudflare, over OAuth (ADR 0045)", () => {
  it("seals Vercel's token, names the team on each call, and never keeps a secret value", async () => {
    const { h, fake } = await world();
    const started = await h.call("POST", "/v1/manage/connections", manageToken({ user: ADMIN, role: "admin" }), { toolkit: "vercel", owner: "org", callbackUrl: linkRoute("vercel") });
    expect(started.json.redirectUrl).toBe("https://vercel.com/integrations/admetos-test/new");
    const id = started.json.connection.id;
    // A configuration id that is not the one the code was issued for is refused.
    const wrong = await world();
    const s2 = await wrong.h.call("POST", "/v1/manage/connections", manageToken({ user: ADMIN, role: "admin" }), { toolkit: "vercel", owner: "org", callbackUrl: linkRoute("vercel") });
    expect((await wrong.h.call("POST", `/v1/manage/connections/${s2.json.connection.id}/link`, manageToken({ user: ADMIN, role: "admin" }), { state: s2.json.state, redirectUri: linkRoute("vercel"), params: { code: "v", configurationId: "icfg_other" } })).json).toEqual({ kind: "refused", reason: "mismatch" });

    expect(await linkVercel(h, started.json, { configurationId: "icfg_abc123", teamId: TEAM })).toEqual({ kind: "linked" });
    const row = h.raw.prepare("SELECT provider_account_id, external_scope, sealed_credential FROM connections").get() as Record<string, string>;
    expect(row.provider_account_id).toBe("vercel:icfg_abc123");
    expect(row.external_scope).toBe(TEAM);
    expect(row.sealed_credential).toMatch(/^v1:/);
    expect(JSON.stringify(row)).not.toContain("vercel_secret_token");
    // The sealed credential is bound to its row: under another id it does not open.
    await expect((await aesSealer(SEAL_KEY)).open(row.sealed_credential!, "con_other")).rejects.toThrow();

    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, manageToken({ user: ADMIN, role: "admin" }));
    const secretValue = "placeholder-secret-do-not-keep-me";
    const r = await h.rpc(agentToken(), "tools/call", { name: "vercel_create_env_var", arguments: { project: "site", key: "API_KEY", value: secretValue, environment: "staging" } });
    expect(r.json.result.isError).toBe(false);
    const env = fake.seen.find((s) => s.url.pathname === "/v10/projects/site/env")!;
    expect(env.url.searchParams.get("teamId")).toBe(TEAM);
    expect(env.headers.get("authorization")).toBe("Bearer vercel_secret_token");
    expect(JSON.parse(env.body)).toEqual({ key: "API_KEY", value: secretValue, type: "encrypted", target: ["preview"] });
    const dump = JSON.stringify([h.raw.prepare("SELECT * FROM calls").all(), h.raw.prepare("SELECT * FROM outbox").all(), h.raw.prepare("SELECT * FROM connections").all()]);
    expect(dump).not.toContain(secretValue);
    // A preview deployment has no target; production names it.
    await h.rpc(agentToken(), "tools/call", { name: "vercel_create_deployment", arguments: { project: "site", deployment_id: "dpl_old123", environment: "development" } });
    expect(JSON.parse(fake.seen.find((s) => s.url.pathname === "/v13/deployments")!.body)).toEqual({ name: "site", deploymentId: "dpl_old123" });
  });

  it("never hands back the connection's credential when the vendor echoes it, and counts it without the value (ADR 0075)", async () => {
    const { h } = await world();
    const started = await h.call("POST", "/v1/manage/connections", manageToken({ user: ADMIN, role: "admin" }), { toolkit: "vercel", owner: "org", callbackUrl: linkRoute("vercel") });
    expect(await linkVercel(h, started.json, { configurationId: "icfg_abc123", teamId: TEAM })).toEqual({ kind: "linked" });
    await h.call("PUT", `/v1/manage/connections/${started.json.connection.id}/grants/agent:${AGENT}`, manageToken({ user: ADMIN, role: "admin" }));
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    let r;
    try {
      r = await h.rpc(agentToken(), "tools/call", { name: "vercel_list_projects", arguments: {} });
    } finally {
      spy.mockRestore();
    }
    expect(r.json.result.isError).toBe(false);
    expect(JSON.stringify(r.json)).not.toContain("vercel_secret_token");
    expect(JSON.stringify(r.json)).not.toContain(btoa("vercel_secret_token"));
    expect(r.json.result.structuredContent.data.projects).toEqual([{ name: "site", debug: "Bearer [redacted]", seen: "[redacted]" }]);
    expect(JSON.parse(lines.find((l) => l.includes("a tool's answer was scrubbed"))!)).toMatchObject({ tool: "vercel_list_projects", count: 2 });
    expect(lines.join("\n")).not.toContain("vercel_secret_token");
  });

  it("does not activate a Vercel install until the installer signs in as themselves (no confused deputy)", async () => {
    const { h, fake } = await world();
    const admin = manageToken({ user: ADMIN, role: "admin" });
    const started = await h.call("POST", "/v1/manage/connections", admin, { toolkit: "vercel", owner: "org", callbackUrl: linkRoute("vercel") });
    const id = started.json.connection.id;
    const path = `/v1/manage/connections/${id}/link`;
    // Step one: the install's code is redeemed, but the connection stays pending and the person is sent to sign in.
    const first = await h.call("POST", path, admin, { state: started.json.state, redirectUri: linkRoute("vercel"), params: { code: "v-code", configurationId: "icfg_abc123", teamId: TEAM } });
    expect(first.json.kind).toBe("next");
    const signIn = new URL(first.json.url);
    expect(signIn.origin + signIn.pathname).toBe("https://vercel.com/oauth/authorize");
    expect(signIn.searchParams.get("client_id")).toBe("signin_test");
    expect(signIn.searchParams.get("scope")).toBe("openid");
    expect(signIn.searchParams.get("code_challenge_method")).toBe("S256");
    expect(signIn.searchParams.get("state")).toBe(started.json.state);
    const pending = h.raw.prepare("SELECT status, sealed_credential FROM connections WHERE id = ?").get(id) as Record<string, string | null>;
    expect(pending).toEqual({ status: "pending", sealed_credential: null });
    // The installation token waits sealed, bound to this link; it is in no row in the clear.
    const held = h.raw.prepare("SELECT candidate FROM link_states WHERE connection_id = ?").get(id) as { candidate: string };
    expect(held.candidate.startsWith("sealed:")).toBe(true);
    expect(JSON.stringify(h.raw.prepare("SELECT * FROM link_states").all())).not.toContain("vercel_secret_token");
    // No agent can use it yet.
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, admin);
    expect(fake.seen.some((s) => s.headers.get("authorization") === "Bearer vercel_secret_token")).toBe(false);
    // A sign-in redirect whose state is not this browser's is refused.
    expect((await h.call("POST", path, admin, { state: started.json.state, redirectUri: linkRoute("vercel"), params: { code: "signin-code", state: "someone-elses" } })).json).toEqual({ kind: "refused", reason: "mismatch" });
  });

  it("refuses a Vercel install when someone else signs in, and drops the installation token", async () => {
    // The code in the redirect was an attacker's install; the person in this browser is a different Vercel user.
    const { h, fake } = await world({ vercelSignedIn: "u_victim" });
    const started = await h.call("POST", "/v1/manage/connections", manageToken({ user: ADMIN, role: "admin" }), { toolkit: "vercel", owner: "org", callbackUrl: linkRoute("vercel") });
    expect(await linkVercel(h, started.json, { configurationId: "icfg_abc123" })).toEqual({ kind: "refused", reason: "mismatch" });
    const row = h.raw.prepare("SELECT status, sealed_credential FROM connections WHERE id = ?").get(started.json.connection.id);
    expect(row).toEqual({ status: "failed", sealed_credential: null });
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM link_states").get()).toEqual({ n: 0 });
    expect(outbox(h.raw).some((e) => e.type === CONNECTIONS_EVENT_TYPES.connected)).toBe(false);
    // The token was never used for anything.
    expect(fake.seen.some((s) => s.headers.get("authorization") === "Bearer vercel_secret_token")).toBe(false);
  });

  it("renews an expiring Cloudflare token before the call and seals the new one", async () => {
    const { h, fake, tick } = await world({ cfExpiresIn: 120 });
    const started = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "cloudflare", owner: "person", callbackUrl: linkRoute("cloudflare") });
    const authorize = new URL(started.json.redirectUrl);
    expect(authorize.origin + authorize.pathname).toBe("https://dash.cloudflare.com/oauth2/auth");
    expect(authorize.searchParams.get("scope")).toBe("zone.read dns.edit");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    const id = started.json.connection.id;
    const linked = await h.call("POST", `/v1/manage/connections/${id}/link`, manageToken(), { state: started.json.state, redirectUri: linkRoute("cloudflare"), params: { code: "cf-code", state: started.json.state } });
    expect(linked.json).toEqual({ kind: "linked" });
    const before = (h.raw.prepare("SELECT sealed_credential FROM connections").get() as { sealed_credential: string }).sealed_credential;
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, manageToken());
    tick(90_000);
    const r = await h.rpc(agentToken(), "tools/call", { name: "cloudflare_list_dns_records", arguments: { zone_id: CF_ACCOUNT } });
    expect(r.json.result.isError).toBe(false);
    expect(fake.refreshes()).toBe(1);
    expect(fake.seen.filter((s) => s.url.pathname.endsWith("/dns_records")).at(-1)!.headers.get("authorization")).toBe("Bearer cf_access_2");
    const after = (h.raw.prepare("SELECT sealed_credential FROM connections").get() as { sealed_credential: string }).sealed_credential;
    expect(after).not.toBe(before);
    expect(after).not.toContain("cf_access");
  });
});

// ---- webhooks (ADR 0046) ---------------------------------------------------------------------

async function githubDelivery(h: ReturnType<typeof harness>, event: string, payload: unknown, opts: { delivery?: string; secret?: string } = {}) {
  const body = JSON.stringify(payload);
  const sig = `sha256=${await hmacHex("SHA-256", opts.secret ?? GH_SECRET, utf8(body))}`;
  return h.call("POST", "/v1/webhooks/github", null, body, { "x-hub-signature-256": sig, "x-github-event": event, "x-github-delivery": opts.delivery ?? "72d3162e-cc78-11e3-81ab-4c9367dc0958" });
}

const push = { ref: "refs/heads/main", before: SHA_A, after: SHA_B, forced: false, deleted: false, installation: { id: Number(INSTALLATION) }, repository: { id: 1296269, full_name: "acme-inc/site" }, head_commit: { message: "secret plans", author: { email: "a@b.c" } } };

describe("provider webhooks on the bus (ADR 0046)", () => {
  it("publishes a signed GitHub push once, as ids, refs and the connection", async () => {
    const { h } = await world();
    const { id } = await linkGithub(h, "org");
    expect((await githubDelivery(h, "push", push)).status).toBe(204);
    expect((await githubDelivery(h, "push", push)).status).toBe(204);
    const events = outbox(h.raw).filter((e) => e.type === DEVELOPER_EVENT_TYPES.githubPush);
    expect(events).toHaveLength(1);
    const data = JSON.parse(events[0]!.data);
    expect(data).toEqual({ connection: `urn:admetos:connections:connection:${id}`, repository: { id: "1296269", fullName: "acme-inc/site" }, ref: "refs/heads/main", before: SHA_A, after: SHA_B, forced: false, deleted: false, deliveryId: "72d3162e-cc78-11e3-81ab-4c9367dc0958" });
    expect(events[0]!.subject).toBe("urn:admetos:connections:github_repository:1296269");
    expect(events[0]!.data).not.toContain("secret plans");
    expect(checkDeveloperEvent(events[0]!.type, data)).toEqual([]);
  });

  it("refuses a bad signature, and never publishes a person's own connection", async () => {
    const { h } = await world();
    await linkGithub(h, "person");
    expect((await githubDelivery(h, "push", push, { secret: "wrong" })).status).toBe(401);
    expect((await githubDelivery(h, "push", push)).status).toBe(204);
    expect(outbox(h.raw).filter((e) => e.type === DEVELOPER_EVENT_TYPES.githubPush)).toHaveLength(0);
  });

  it("revokes the connection when the app is uninstalled at GitHub", async () => {
    const { h } = await world();
    const { id } = await linkGithub(h, "org");
    await githubDelivery(h, "installation", { action: "deleted", installation: { id: Number(INSTALLATION) } }, { delivery: "11111111-2222-3333-4444-555555555555" });
    expect(outbox(h.raw).some((e) => e.type === CONNECTIONS_EVENT_TYPES.disconnected && JSON.parse(e.data).reason === "provider_uninstalled")).toBe(true);
    expect((await h.call("GET", "/v1/manage/state", manageToken({ user: ADMIN, role: "admin" }))).json.connections.find((c: { id: string }) => c.id === id)).toBeUndefined();
  });

  it("publishes a Vercel deployment that is ready, routed by team", async () => {
    const { h } = await world();
    const started = await h.call("POST", "/v1/manage/connections", manageToken({ user: ADMIN, role: "admin" }), { toolkit: "vercel", owner: "org", callbackUrl: linkRoute("vercel") });
    expect(await linkVercel(h, started.json)).toEqual({ kind: "linked" });
    const body = JSON.stringify({ id: "evt_vercel_1", type: "deployment.ready", createdAt: 1, region: "iad1", payload: { team: { id: TEAM }, user: { id: "u123" }, deployment: { id: "dpl_ready1", url: "site-abc.vercel.app", name: "site" }, project: { id: "prj_site1" }, target: "production" } });
    expect((await h.call("POST", "/v1/webhooks/vercel", null, body, { "x-vercel-signature": "00".repeat(20) })).status).toBe(401);
    expect((await h.call("POST", "/v1/webhooks/vercel", null, body, { "x-vercel-signature": await hmacHex("SHA-1", VERCEL_SECRET, utf8(body)) })).status).toBe(204);
    const e = outbox(h.raw).find((x) => x.type === DEVELOPER_EVENT_TYPES.vercelDeploymentReady)!;
    expect(JSON.parse(e.data)).toMatchObject({ deploymentId: "dpl_ready1", projectId: "prj_site1", target: "production", host: "site-abc.vercel.app" });
    expect(developerEventData(e.type, JSON.parse(e.data))).toBeDefined();
  });

  it("checks a Cloudflare destination's secret, derived per connection, and the account it names", async () => {
    const { h } = await world();
    const started = await h.call("POST", "/v1/manage/connections", manageToken({ user: ADMIN, role: "admin" }), { toolkit: "cloudflare", owner: "org", callbackUrl: linkRoute("cloudflare") });
    const id = started.json.connection.id;
    await h.call("POST", `/v1/manage/connections/${id}/link`, manageToken({ user: ADMIN, role: "admin" }), { state: started.json.state, redirectUri: linkRoute("cloudflare"), params: { code: "c" } });
    const hook = await h.call("GET", `/v1/manage/connections/${id}/webhook`, manageToken({ user: ADMIN, role: "admin" }));
    expect(hook.json.url).toBe(`https://connections.admetos.org/v1/webhooks/cloudflare/${id}`);
    expect(hook.json.secret).toBe(await cloudflareWebhookSecret(CF_KEY, id));
    expect((await h.call("GET", `/v1/manage/connections/${id}/webhook`, manageToken())).status).toBe(404);
    const alert = { name: "Origin errors", text: "private text", data: {}, ts: 1, account_id: CF_ACCOUNT, policy_id: "pol-1", policy_name: "x", alert_type: "http_alert_origin_error", alert_correlation_id: "corr-1", alert_event: "ALERT_STATE_EVENT_START" };
    const path = `/v1/webhooks/cloudflare/${id}`;
    expect((await h.call("POST", path, null, JSON.stringify(alert), { "cf-webhook-auth": "nope" })).status).toBe(401);
    expect((await h.call("POST", path, null, JSON.stringify(alert), { "cf-webhook-auth": hook.json.secret })).status).toBe(204);
    expect((await h.call("POST", path, null, JSON.stringify({ ...alert, account_id: "f".repeat(32) }), { "cf-webhook-auth": hook.json.secret })).status).toBe(204);
    const fired = outbox(h.raw).filter((e) => e.type === DEVELOPER_EVENT_TYPES.cloudflareAlertFired);
    expect(fired).toHaveLength(1);
    expect(fired[0]!.data).not.toContain("private text");
    expect(JSON.parse(fired[0]!.data)).toMatchObject({ accountId: CF_ACCOUNT, alertType: "http_alert_origin_error", correlationId: "corr-1" });
  });
});

describe("declarations and keys", () => {
  it("declares the deploy tools' environment from an argument their schema has, and production elsewhere", () => {
    const declared = connectionsToolDeclarations();
    for (const d of declared) {
      const t = catalogTool(d.name)!.tool;
      if (!t.inputSchema) continue;
      const props = Object.keys((t.inputSchema.properties ?? {}) as object);
      for (const a of declaredArguments(d)) expect(props, `${d.name}.${a.field}`).toContain(a.argument);
    }
    const byName = new Map(declared.map((d) => [d.name, d]));
    expect(byName.get("vercel_create_deployment")).toMatchObject({ effect: "destructive", environment: { argument: "environment" } });
    expect(byName.get("vercel_promote_deployment")).toMatchObject({ effect: "destructive", environment: "production" });
    expect(byName.get("vercel_create_env_var")).toMatchObject({ areas: ["secrets"] });
    expect(byName.get("github_force_update_branch")).toMatchObject({ effect: "destructive" });
    expect(byName.get("github_merge_pull_request")).toMatchObject({ effect: "destructive" });
    expect(byName.get("cloudflare_delete_dns_record")).toMatchObject({ effect: "destructive", environment: "production" });
  });

  it("wraps a PKCS#1 key the way WebCrypto imports it", async () => {
    const { pem } = await rsaPem();
    const inner = pkcs1Pem(pkcs8FromPem(pem));
    expect(base64url(pkcs8FromPem(inner))).toBe(base64url(pkcs8FromPem(pem)));
  });

  it("keeps the org scoped: another org's manager cannot move a link", async () => {
    const { h } = await world();
    const started = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "github", owner: "person", callbackUrl: linkRoute("github") });
    const r = await h.call("POST", `/v1/manage/connections/${started.json.connection.id}/link`, manageToken({ orgId: "org_bbbbbbbb" }), { state: started.json.state, redirectUri: linkRoute("github"), params: { installation_id: INSTALLATION } });
    expect(r.json).toEqual({ kind: "refused", reason: "invalid_request" });
    expect(ORG_A).not.toBe("org_bbbbbbbb");
  });
});
