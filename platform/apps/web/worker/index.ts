// The app's Worker (ADR 0050): serves the SPA from static assets and is its only backend. It is the
// OAuth client (code + PKCE, confidential), keeps each person's tokens in a session vault (a Durable
// Object per Accounts session), and answers /api with the app's shapes (src/client/types.ts) by calling
// the platform with per-audience tokens. The browser holds one sealed, httpOnly cookie naming its vault.
import { DurableObject } from "cloudflare:workers";
import { FilePush, type FilePushEnv } from "./file-push";
import { desktopManage, desktopRequest } from "./file-desktop";
import { checkFilesContext, currentFilesIdentity, filesContext, staleContext } from "./files-identity";
import { driveCallerOf } from "./shapes";
import { type Client, discover, exchangeCode, refresher, revoke, verifyIdToken, verifyLogoutToken } from "./oidc";
import { cookie, open, randomToken, readCookie, seal, sealKey, sha256url } from "./seal";
import { type SessionRecord, Vault, type VaultStorage } from "./vault";
import { FileMeetingLookup, fileMeetingReply } from "@admetos/contracts";
import { ObjectCard, parseUrn, ACCOUNTS_AUDIENCE, AgentColorState, colorOrb, type DriveService, type FileRecipient, type FilesPickerAnswer, orbColor, orgEventsChannel, PersonConnections, SlackChannelsPageView, SlackChoiceView, WorkspaceAudit, WorkspaceMembers } from "@admetos/contracts";
import { ablyBrowserFeed } from "@admetos/sdk/realtime";
import { returnPath } from "./paths";
import type { CollabBinding } from "./collab-binding";
import { driveApi, requestApi } from "./drive";
import { collabPrincipalOf, peopleNames, toConnections, toMembers, toSetupResult, toWallet, toWorkPage, viewerOf } from "./shapes";
import type { SetupInput, SetupState } from "../src/client/types";

export interface Env extends FilePushEnv {
  /** Emergency switch for new and existing read-only desktop connections. */
  FILES_DESKTOP?: string;
  ASSETS: Fetcher;
  VAULT: DurableObjectNamespace<SessionVault>;
  ISSUER: string;
  APP_ORIGIN: string;
  ACCOUNTS?: Fetcher;
  EVENTS?: Fetcher;
  DASHBOARD_BASE?: string;
  CLIENT_ID: string;
  EVENTS_URL: string;
  BILLING_URL: string;
  /** Drive's `DriveStore` entrypoint (ADR 0053), over RPC: no token leaves this Worker for it. Absent: Drive is pending. */
  DRIVE?: DriveService;
  FILES_IDENTITY?: import("@admetos/contracts").FilesIdentityBinding;
  /** The collab service's `CollabService` entrypoint (apps/collab, ADR 0064), over RPC. Absent: collab is off. */
  COLLAB?: CollabBinding;
  /** "ably" to hand the browser an SSE URL; anything else and the app polls every 15 seconds. */
  REALTIME_FEED: string;
  /** Secrets (wrangler secret put). */
  CLIENT_SECRET: string;
  SESSION_KEY: string;
}

export type { CollabBinding } from "./collab-binding";

export const SESSION_COOKIE = "__Host-admetos";
const FLOW_COOKIE = "__Host-admetos-flow";
const SESSION_TTL_S = 60 * 60 * 24 * 30;
const FLOW_TTL_S = 600;
const SCOPES = "openid profile email offline_access org:read events:read realtime:subscribe wallet:read connections:read";
export const AUDIENCE = { events: "urn:admetos:events", billing: "urn:admetos:billing", accounts: ACCOUNTS_AUDIENCE } as const;

/** Surfaces without a person-facing platform API yet (src/client/port.ts SURFACES): 501 names what they wait on. */
const PENDING: [RegExp, string][] = [
  [/^\/api\/agents\/[^/]+\/(pause|resume)$/, "Govern per-agent pause for a person token (ADR 0051)"],
  [/^\/api\/approvals\/[^/]+\/votes$/, "Govern vote for a person token (ADR 0026, 0051)"],
  [/^\/api\/mandates\/[^/]+\/revoke$/, "mandate revoke for a person token (ADR 0040, 0051)"],
  [/^\/api\/chat\/[^/]+$/, "agent layer conversation (ADR 0027, 0054)"],
];

const client = (env: Env): Client => ({ issuer: env.ISSUER, clientId: env.CLIENT_ID, clientSecret: env.CLIENT_SECRET,
  ...(env.ACCOUNTS ? { fetch: ((input, init) => env.ACCOUNTS!.fetch(input, init)) as typeof fetch } : {}),
});
const json = (body: unknown, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

import { filesCalculation } from "./files-calculation";
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p.startsWith("/api/files-desktop/")) {
      // No path or credential logging, even when a binding is unavailable.
      return desktopRequest(req,url,env,sid=>vaultFor(env,sid).desktopSession(),readCapped)
        .catch(()=>new Response(null,{status:503,headers:{"cache-control":"no-store"}}));
    }
    try {
      if (p === "/auth/login" && req.method === "GET") return await login(req, env, url);
      if (p === "/auth/callback" && req.method === "GET") return await callback(req, env, url);
      if (p === "/auth/logout" && req.method === "POST") return await logout(req, env);
      if (p === "/auth/backchannel-logout" && req.method === "POST") return await backchannel(req, env);
      if (p.startsWith("/api/requests/")) {
        // A file request's holder is anyone with its link, signed in or not; writes still come only from this origin's page.
        if (req.method !== "GET" && req.headers.get("origin") !== env.APP_ORIGIN) return json({ error: "forbidden" }, 403);
        return (await requestApi(req, env.DRIVE, url, env.SESSION_KEY, req.headers.get("cf-connecting-ip") ?? "")) ?? json({ error: "not_found" }, 404);
      }
      if (p === "/api/drive/file-alerts/open" && req.method === "GET") {
        const s = await sessionOf(req, env);
        const t = url.searchParams.get("ticket");
        const path = s && t && /^[A-Za-z0-9_-]{24}$/.test(t) ? await vaultFor(env, s.sid).fileAlertTarget(s.sub, t) : null;
        return new Response(null, {status:303, headers:{location:path ?? "/files?view=inbox&activity=expired","cache-control":"no-store","referrer-policy":"no-referrer"}});
      }
      // Existing tabs can still ask for a parser at its original path.
      // Both paths terminate at the asset binding, before session lookup.
      if (p.startsWith("/files-readers/") || p.startsWith("/api/drive/calculation/")) return await filesCalculation(req, env.ASSETS);
      if (p.startsWith("/api/")) return await api(req, env, url);
      // The page a file request's link opens: its token is in the path, so nothing it loads may carry it on.
      if (p.startsWith("/r/")) {
        const page = await env.ASSETS.fetch(req);
        const r = new Response(page.body, page);
        r.headers.set("referrer-policy", "no-referrer");
        r.headers.set("cache-control", "no-store");
        r.headers.set("x-robots-tag", "noindex");
        return r;
      }
    } catch (e) {
      // Public links and sealed transfer handles can appear in the path.
      // Keep both the URL and exceptions quoting it out of diagnostic logs.
      if (p.startsWith("/r/") || p.startsWith("/files-readers/") || p.startsWith("/api/requests/") || p === "/api/drive" || p.startsWith("/api/drive/") || p === "/files" || p.startsWith("/files/")) console.error("web: Files request failed");
      else console.error(`web: ${req.method} ${p} failed: ${e instanceof Error ? e.message : "unknown"}`);
      return p.startsWith("/api/") ? json({ error: "unavailable" }, 503) : new Response("Sign-in is unavailable. Try again in a moment.", { status: 503 });
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

async function login(req: Request, env: Env, url: URL): Promise<Response> {
  const meta = await discover(client(env));
  const verifier = randomToken(48);
  const state = randomToken();
  const nonce = randomToken();
  // A switch always starts at the new workspace root. Never carry an
  // object, pending action or old org hint across the choice.
  const switching = url.searchParams.get("switch") === "1";
  const base = env.DASHBOARD_BASE || "";
  const destination = switching ? (base ? "/files" : "/") : returnPath(url.searchParams.get("return_to"));
  const returnTo = base && destination.startsWith(base + "/") ? destination : base + destination;
  const flow = { verifier, state, nonce, returnTo };
  const to = new URL(meta.authorization_endpoint);
  to.search = new URLSearchParams({
    response_type: "code",
    client_id: env.CLIENT_ID,
    redirect_uri: `${env.APP_ORIGIN}/auth/callback`,
    scope: SCOPES,
    state,
    nonce,
    code_challenge: await sha256url(verifier),
    code_challenge_method: "S256",
    ...(switching ? { prompt: "select_account" } : url.searchParams.get("org") ? { org_hint: url.searchParams.get("org")! } : {}),
  }).toString();
  const key = await sealKey(env.SESSION_KEY);
  return new Response(null, { status: 302, headers: { location: to.toString(), "set-cookie": cookie(FLOW_COOKIE, await seal(key, FLOW_COOKIE, flow, FLOW_TTL_S), FLOW_TTL_S), "cache-control": "no-store" } });
}

async function callback(req: Request, env: Env, url: URL): Promise<Response> {
  const key = await sealKey(env.SESSION_KEY);
  const flow = await open<{ verifier: string; state: string; nonce: string; returnTo: string }>(key, FLOW_COOKIE, readCookie(req, FLOW_COOKIE));
  const code = url.searchParams.get("code");
  if (flow && url.searchParams.get("state") === flow.state && !code && url.searchParams.get("error") === "access_denied") {
    // A refusal ends just this sign-in attempt. Never start another authorization
    // automatically or carry OAuth parameters or an untrusted URL to Accounts.
    const account = env.ISSUER === env.APP_ORIGIN && env.DASHBOARD_BASE === "/dashboard" ? "/account" : env.ISSUER + "/";
    return new Response(null, { status: 303, headers: {
      location: account + "?sign_in=cancelled", "cache-control": "no-store",
      "referrer-policy": "no-referrer", "set-cookie": cookie(FLOW_COOKIE, "", 0),
    } });
  }
  if (!flow || !code || url.searchParams.has("error") || url.searchParams.get("state") !== flow.state) {
    return new Response("This sign-in link expired. Start again from the app.", { status: 400, headers: { "cache-control": "no-store" } });
  }
  const c = client(env);
  const tokens = await exchangeCode(c, code, flow.verifier, `${env.APP_ORIGIN}/auth/callback`);
  const claims = await verifyIdToken(c, tokens.idToken, flow.nonce);
  if (!claims.org?.id || !claims.org.slug || !claims.sub || !claims.sid) {
    return new Response("Choose a workspace to continue.", { status: 403, headers: { "cache-control": "no-store" } });
  }
  const record: SessionRecord = {
    context: crypto.randomUUID(),
    sub: claims.sub,
    sid: claims.sid,
    name: claims.name ?? claims.email ?? "",
    email: claims.email ?? "",
    emailVerified:claims.email_verified===true,
    org: { id: claims.org.id, slug: claims.org.slug, name: claims.org.name ?? claims.org.slug, role: claims.org.role ?? "member", personal: claims.org.personal ?? false },
    refreshToken: tokens.refreshToken,
    createdAt: Date.now(),
  };
  await vaultFor(env, record.sid).create(record);
  const headers = new Headers({ location: flow.returnTo, "cache-control": "no-store" });
  headers.append("set-cookie", cookie(SESSION_COOKIE, await seal(key, SESSION_COOKIE, { sid: record.sid, sub: record.sub }, SESSION_TTL_S), SESSION_TTL_S));
  headers.append("set-cookie", cookie(FLOW_COOKIE, "", 0));
  return new Response(null, { status: 302, headers });
}

async function sessionOf(req: Request, env: Env): Promise<{ sid: string; sub: string } | null> {
  return open<{ sid: string; sub: string }>(await sealKey(env.SESSION_KEY), SESSION_COOKIE, readCookie(req, SESSION_COOKIE));
}

async function logout(req: Request, env: Env): Promise<Response> {
  // A cross-site form cannot sign anyone out: the browser must say the request came from this origin.
  if (req.headers.get("origin") !== env.APP_ORIGIN) return new Response(null, { status: 403 });
  const s = await sessionOf(req, env);
  if (s) {
    const refreshToken = await vaultFor(env, s.sid).end();
    if (refreshToken) {
      try {
        await revoke(client(env), refreshToken);
      } catch (error) {
        // Continue to the issuer's own logout even if revocation is unavailable.
        if (!(env.ACCOUNTS && env.ISSUER === env.APP_ORIGIN && env.DASHBOARD_BASE === "/dashboard")) throw error;
        console.warn("Dashboard refresh token revocation failed during logout");
      }
    }
  }
  if (env.ACCOUNTS && env.ISSUER === env.APP_ORIGIN && env.DASHBOARD_BASE === "/dashboard") {
    // Use Accounts' existing same-origin POST. Its public router does not
    // serve the provider's separate end-session confirmation form.
    const signedOut = await env.ACCOUNTS.fetch(env.ISSUER + "/logout", {
      method: "POST", redirect: "manual",
      headers: { origin: env.APP_ORIGIN, cookie: req.headers.get("cookie") ?? "" },
    });
    const result = new Response(signedOut.body, signedOut);
    result.headers.append("set-cookie", cookie(SESSION_COOKIE, "", 0));
    result.headers.set("cache-control", "no-store");
    return result;
  }
  const meta = await discover(client(env)).catch(() => null);
  const to = meta?.end_session_endpoint ? `${meta.end_session_endpoint}?client_id=${encodeURIComponent(env.CLIENT_ID)}&post_logout_redirect_uri=${encodeURIComponent(env.APP_ORIGIN)}` : env.ISSUER;
  return new Response(null, { status: 303, headers: { location: to, "set-cookie": cookie(SESSION_COOKIE, "", 0), "cache-control": "no-store" } });
}

async function backchannel(req: Request, env: Env): Promise<Response> {
  const form = await req.formData().catch(() => null);
  const token = form?.get("logout_token");
  if (typeof token !== "string") return new Response(null, { status: 400 });
  try {
    const { sid } = await verifyLogoutToken(client(env), token);
    await vaultFor(env, sid).end();
    return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
  } catch {
    return new Response(null, { status: 400 });
  }
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const s = await sessionOf(req, env);
  if (!s) return json({ error: "unauthenticated" }, 401);
  const store = vaultFor(env, s.sid);
  let record = await store.session();
  if (!record || record.sub !== s.sub) return json({ error: "unauthenticated" }, 401, { "set-cookie": cookie(SESSION_COOKIE, "", 0) });
  const context = req.headers.get("x-admetos-context");
  if (context && context !== record.context) {
    return json({ error: "workspace_changed" }, 409, { "x-admetos-changed": "1" });
  }
  const scope = record.context;
  const vault: VaultStub = { token: (resource) => store.token(resource, scope) };
  const p = url.pathname;
  const filesPath = p === "/api/drive" || p.startsWith("/api/drive/");
  if (filesPath && !(await checkFilesContext(req, url, record))) return staleContext();
  if (filesPath && env.DRIVE && record.org) {
    if (!env.FILES_IDENTITY) return json({ error: "unavailable" }, 503);
    const linked = p === "/api/drive/workspaces" && req.method === "GET";
    const current = await currentFilesIdentity(env.FILES_IDENTITY, record, linked && !url.searchParams.has("current"));
    if (!current) return json({ error: "forbidden" }, 403, { "x-files-context": "ended" });
    record = current.record;
    if (linked) return json(current.list);
  }
  if (p === "/api/drive/desktop") {
    return desktopManage(req,url,env,record,()=>store.desktopSession(),readCapped)
      .catch(()=>json({error:"unavailable"},503,{"cache-control":"no-store"}));
  }
  if (p === "/api/drive/file-alerts") {
    if (req.method !== "GET" && req.method !== "POST") return json({error:"not_found"},404);
    if (req.method === "POST" && req.headers.get("origin") !== env.APP_ORIGIN) return json({error:"forbidden"},403);
    if (req.method === "GET" && !env.FILES_PUSH_PUBLIC_KEY) return json({available:false});
    let body: unknown;
    if (req.method === "POST") {
      const raw = await readCapped(req,4096);
      if (!raw) return json({error:"invalid"},400);
      try { body=JSON.parse(raw) } catch { return json({error:"invalid"},400) }
    }
    const status = await store.fileDevice(body);
    return status ? json(status) : json({error:"invalid"},400);
  }
  // Accounts' members, asked at most once per request and only by a route that needs them.
  let members: Promise<WorkspaceMembers | Response> | undefined;
  const membersNow = () => (members ??= workspaceMembers(env, vault, record.org?.id, p === "/api/members"));
  const people = async () => {
    const m = await membersNow();
    return m instanceof Response ? null : peopleNames(m);
  };
  // The apps installed in this workspace that open a file of this type (ADR 0053 decision 25), asked as the person.
  const openers = async (urn: string, mediaType: string) => {
    const orgId = record.org?.id;
    if (!orgId) return null;
    const v = await call(env.ISSUER, `/v1/orgs/${encodeURIComponent(orgId)}/openers?${new URLSearchParams({ urn, type: mediaType })}`, vault, AUDIENCE.accounts, env.ACCOUNTS);
    if (v instanceof Response) return null;
    const list = (v as { openers?: unknown }).openers;
    return (Array.isArray(list) ? (list as { app: string; label: string; url: string }[]) : []).filter((o) => typeof o?.url === "string" && o.url.startsWith("https://"));
  };

  const fileCard=async(urn:string)=>{
    // A user's Events grant carries both membership and team audience.
    // Never look up a card with the provider's own (unrestricted) token.
    const record=await call(env.EVENTS_URL,"/v1/objects/"+encodeURIComponent(urn),vault,AUDIENCE.events,env.EVENTS);
    if(record instanceof Response||!record||typeof record!=="object")return null;
    const r=record as Record<string,unknown>,parsed=ObjectCard.safeParse(r.card);
    if(!parsed.success||r.urn!==urn||r.app!==parseUrn(urn)?.app||typeof r.eventId!=="string"||!("title" in parsed.data))return null;
    return {urn,is:parsed.data.is,title:parsed.data.title,event:r.eventId};
  };

  const recipient = async ({ workspace, app, origin, mode }: FileRecipient) => {
    if (!record.org || workspace !== record.org.id) return null;
    const v = await call(env.ISSUER, `/v1/orgs/${encodeURIComponent(workspace)}/files/recipient?${new URLSearchParams({ app, origin, mode })}`, vault, AUDIENCE.accounts, env.ACCOUNTS);
    return v instanceof Response ? null : v as FilesPickerAnswer;
  };

  if (p.startsWith("/api/collab/")) {
    if (req.method !== "GET" && req.headers.get("origin") !== env.APP_ORIGIN) return json({ error: "forbidden" }, 403);
    if (p === "/api/collab/live") return req.method === "POST" ? collabLive(req, env, record) : json({ error: "not_found" }, 404);
    return collab(req, env, record, p.slice("/api/collab".length) + url.search);
  }
  if (req.method === "POST") {
    // Writes come only from this origin's own pages.
    if (req.headers.get("origin") !== env.APP_ORIGIN) return json({ error: "forbidden" }, 403);
    if (p === "/api/drive/meetings") {
      if (!env.DRIVE || !record.org || !record.filesChecked || !req.headers.get("x-files-context")) return json({ error: "forbidden" }, 403);
      const raw = await readCapped(req, 2048);
      if (raw === undefined) return json({ error: "too_large" }, 413);
      let input;
      try {
        input = FileMeetingLookup.parse(JSON.parse(raw));
      } catch {
        return json({ error: "invalid" }, 400);
      }
      const answer = await accountsConnections(env, vault, record.org.id, "POST", `/${input.connection}/files/meetings`, input.day);
      if (answer instanceof Response) return answer;
      const checked = fileMeetingReply(input.day, answer);
      if (!checked) return json({ error: "unavailable" }, 503);
      const still = await store.session();
      if (!still || still.sub !== record.sub || still.org?.id !== record.org.id || still.sid !== record.sid) return staleContext();
      return json(checked);
    }
    const files = await driveApi(req, env.DRIVE, record, url, env.SESSION_KEY, people, openers, recipient,env.COLLAB,fileCard);
    if (files) return files;
    if (p === "/api/realtime") return realtime(env, vault, record.org?.id);
    if (p === "/api/setup") return saveSetup(req, env, vault, record.org?.id);
    const slack = /^\/api\/connections\/([^/]+)\/slack\/channels$/.exec(p);
    if (slack) return CONNECTION_ID.test(slack[1]!) ? chooseSlackChannels(req, env, vault, record.org?.id, slack[1]!) : json({ error: "not_found" }, 404);
    const colour = /^\/api\/agents\/([^/]+)\/color$/.exec(p);
    if (colour) return setAgentColor(req, env, vault, record.org?.id, decodeURIComponent(colour[1]!));
    for (const [re, waitingOn] of PENDING) if (re.test(p)) return json({ error: "pending", waitingOn }, 501);
    return json({ error: "not_found" }, 404);
  }
  if (p === "/api/session") return json({ ...viewerOf(record), ...(env.DRIVE && record.org ? { filesContext: await filesContext(record) } : {}) }, 200, record.context ? { "x-admetos-context": record.context } : {});
  if (p === "/api/work") {
    const r = await call(env.EVENTS_URL, "/v1/activity?limit=100", vault, AUDIENCE.events, env.EVENTS);
    if (r instanceof Response) return r;
    return json(toWorkPage(r as { activity: unknown[] }, url.searchParams.get("filter")));
  }
  if (p === "/api/wallet") {
    const w = await call(env.BILLING_URL, "/v1/wallet", vault, AUDIENCE.billing);
    if (w instanceof Response) return w;
    const l = await call(env.BILLING_URL, "/v1/ledger?limit=20", vault, AUDIENCE.billing);
    if (l instanceof Response) return l;
    return json(toWallet(w as Parameters<typeof toWallet>[0], l as Parameters<typeof toWallet>[1]));
  }
  const files = await driveApi(req, env.DRIVE, record, url, env.SESSION_KEY, people, openers, recipient,env.COLLAB,fileCard);
  if (files) return files;
  if (p === "/api/connections") {
    const r = await accountsConnections(env, vault, record.org?.id, "GET", "");
    if (r instanceof Response) return r;
    const parsed = PersonConnections.safeParse(r);
    return parsed.success ? json(toConnections(parsed.data)) : json({ error: "unavailable" }, 503);
  }
  const channels = /^\/api\/connections\/([^/]+)\/slack\/channels$/.exec(p);
  if (channels) {
    if (!CONNECTION_ID.test(channels[1]!)) return json({ error: "not_found" }, 404);
    const cursor = url.searchParams.get("cursor");
    const r = await accountsConnections(env, vault, record.org?.id, "GET", `/${channels[1]}/slack/channels${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (r instanceof Response) return r;
    const parsed = SlackChannelsPageView.safeParse(r);
    return parsed.success ? json(parsed.data) : json({ error: "unavailable" }, 503);
  }
  if (p === "/api/audit") {
    if (!record.org) return json({ error: "not_found" }, 404);
    const cursor = url.searchParams.get("cursor");
    if (cursor !== null && (!/^[1-9][0-9]{0,15}$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) return json({ error: "invalid" }, 400);
    const path = `/v1/orgs/${encodeURIComponent(record.org.id)}/audit` + (cursor ? "?before=" + cursor : "");
    const result = await call(env.ISSUER, path, vault, AUDIENCE.accounts, env.ACCOUNTS);
    if (result instanceof Response) return result;
    const parsed = WorkspaceAudit.safeParse(result);
    return parsed.success ? json(parsed.data) : json({ error: "unavailable" }, 503);
  }
  if (p === "/api/members") {
    const m = await membersNow();
    return m instanceof Response ? m : json(toMembers(m, record.sub));
  }
  if (p === "/api/setup") {
    if (!record.org) return json({ error: "not_found" }, 404);
    const r = await call(env.ISSUER, setupPath(record.org.id), vault, AUDIENCE.accounts, env.ACCOUNTS);
    return r instanceof Response ? r : json(r);
  }
  return json({ error: "pending", waitingOn: "ADR 0051" }, 501);
}

/** Collab's REST routes run as this person over the service binding; no token reaches the browser or collab. */
async function collab(req: Request, env: Env, record: SessionRecord, path: string): Promise<Response> {
  const principal = collabPrincipalOf(record);
  if (!env.COLLAB || !principal) return json({ error: "pending", waitingOn: "collab service binding (ADR 0064)" }, 501);
  if (!path.startsWith("/v1/") || !["GET", "POST", "PATCH", "PUT", "DELETE"].includes(req.method)) return json({ error: "not_found" }, 404);
  let body: unknown;
  if (req.method !== "GET" && req.method !== "DELETE") {
    const text = await req.text();
    if (text.length > 64_000) return json({ error: "too_large" }, 413);
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      return json({ error: "invalid" }, 400);
    }
  }
  try {
    const r = await env.COLLAB.request(principal, req.method, path, body);
    return json(r.body, r.status);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}

/**
 * The live feed for one room or the person's inbox (specs/collab.md, "Live path"): collab mints a
 * subscribe-only token for that one channel, as this person, and the browser gets an SSE URL. `{url: null}`
 * when realtime is off here or there; the page then polls. Every message is a nudge or a presence hint.
 */
async function collabLive(req: Request, env: Env, record: SessionRecord): Promise<Response> {
  const principal = collabPrincipalOf(record);
  if (!env.COLLAB || !principal) return json({ error: "pending", waitingOn: "collab service binding (ADR 0064)" }, 501);
  if (env.REALTIME_FEED !== "ably") return json({ url: null });
  const body = (await req.json().catch(() => null)) as { room?: unknown; inbox?: unknown } | null;
  const room = typeof body?.room === "string" && /^[a-z0-9_-]{1,64}$/.test(body.room) ? body.room : null;
  if (!room && body?.inbox !== true) return json({ error: "invalid" }, 400);
  try {
    const r = await env.COLLAB.request(principal, "POST", room ? `/v1/rooms/${room}/token` : "/v1/inbox/token", { clientId: principal.id });
    if (r.status === 404) return json({ url: null });
    if (r.status !== 200) return json({ error: r.status === 403 ? "forbidden" : "unavailable" }, r.status === 403 ? 403 : 503);
    const t = r.body as { token?: unknown; channel?: unknown };
    if (typeof t.token !== "string" || typeof t.channel !== "string" || !t.channel.startsWith(`org:${principal.orgId}:collab:`)) return json({ error: "unavailable" }, 503);
    return json({ url: ablyBrowserFeed().url(t.token, [t.channel]) });
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}

const setupPath = (orgId: string) => `/v1/orgs/${encodeURIComponent(orgId)}/setup`;

/** Setup's answers, saved by Accounts as this person once per intent key (ADR 0051), and the ledger of what was done. */
async function saveSetup(req: Request, env: Env, vault: VaultStub, orgId: string | undefined): Promise<Response> {
  if (!orgId) return json({ error: "not_found" }, 404);
  const key = req.headers.get("idempotency-key");
  const input = (await req.json().catch(() => null)) as SetupInput | null;
  if (!key || !input) return json({ error: "invalid_request" }, 400);
  const grant = await vault.token(AUDIENCE.accounts);
  if (!grant) return json({ error: "unauthenticated" }, 401);
  const r = await (env.ACCOUNTS ? env.ACCOUNTS.fetch.bind(env.ACCOUNTS) : fetch)(`${env.ISSUER}${setupPath(orgId)}`, {
    method: "POST",
    headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json", "idempotency-key": key },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  }).catch(() => null);
  if (!r) return json({ error: "unavailable" }, 503);
  if (r.ok) return json(toSetupResult(input, ((await r.json()) as { state: SetupState }).state));
  return json({ error: upstreamError(r.status) }, r.status === 400 || r.status === 403 || r.status === 404 || r.status === 409 ? r.status : 503);
}

/**
 * An agent's colour, saved by Accounts as this person (owner or admin), the one record every surface draws
 * from. The page sends an orb index; Accounts holds the palette name.
 */
async function setAgentColor(req: Request, env: Env, vault: VaultStub, orgId: string | undefined, agentId: string): Promise<Response> {
  if (!orgId) return json({ error: "not_found" }, 404);
  const body = (await req.json().catch(() => null)) as { orb?: unknown } | null;
  const orb = body?.orb;
  if (orb !== null && (typeof orb !== "number" || orbColor(orb) === null)) return json({ error: "invalid_request" }, 400);
  const grant = await vault.token(AUDIENCE.accounts);
  if (!grant) return json({ error: "unauthenticated" }, 401);
  const r = await (env.ACCOUNTS ? env.ACCOUNTS.fetch.bind(env.ACCOUNTS) : fetch)(`${env.ISSUER}/v1/orgs/${encodeURIComponent(orgId)}/agents/${encodeURIComponent(agentId)}/color`, {
    method: "PUT",
    headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ color: orb === null ? null : orbColor(orb) }),
    signal: AbortSignal.timeout(8_000),
    redirect: "error",
  }).catch(() => null);
  if (!r) return json({ error: "unavailable" }, 503);
  if (!r.ok) return json({ error: upstreamError(r.status) }, r.status === 400 || r.status === 403 || r.status === 404 || r.status === 409 ? r.status : 503);
  const state = AgentColorState.safeParse(await r.json().catch(() => null));
  return state.success ? json({ orb: colorOrb(state.data.color) }) : json({ error: "unavailable" }, 503);
}

/**
 * The workspace's people and teams from Accounts, as this person may see them (ADR 0042, 0051). Errors are
 * the closed set, as a Response; a caller that only wants names (Drive's shares) treats any of them as "not known".
 */
async function workspaceMembers(env: Env, vault: VaultStub, orgId: string | undefined, includeAgents = false): Promise<WorkspaceMembers | Response> {
  if (!orgId) return json({ error: "not_found" }, 404);
  try {
    const r = await call(env.ISSUER, `/v1/orgs/${encodeURIComponent(orgId)}/members${includeAgents ? "?include=agents" : ""}`, vault, AUDIENCE.accounts, env.ACCOUNTS);
    if (r instanceof Response) return r;
    const parsed = WorkspaceMembers.safeParse(r);
    return parsed.success ? parsed.data : json({ error: "unavailable" }, 503);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}

const CONNECTION_ID = /^con_[0-9a-z]{26}$/;

/** The most of a body this Worker reads, in either direction, for the connections routes. */
const CONNECTIONS_MAX_BYTES = 256 * 1024;

/** A body as text, or undefined once it passes `max` bytes, declared or read. */
async function readCapped(r: Pick<Request, "headers" | "body">, max: number): Promise<string | undefined> {
  if (Number(r.headers.get("content-length") ?? "0") > max) {
    await r.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (!r.body) return "";
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * One call to Accounts' connections JSON as this person (ADR 0035, 0051, 0069). Accounts calls the
 * connections service with its own credential, for the person its token names; this Worker never calls
 * the service. The answer, or the app's closed set of errors as a Response, never upstream text.
 */
async function accountsConnections(env: Env, vault: VaultStub, orgId: string | undefined, method: "GET" | "PUT" | "POST", path: string, body?: unknown): Promise<unknown> {
  if (!orgId) return json({ error: "not_found" }, 404);
  const grant = await vault.token(AUDIENCE.accounts);
  if (!grant) return json({ error: "unauthenticated" }, 401);
  const r = await (env.ACCOUNTS ? env.ACCOUNTS.fetch.bind(env.ACCOUNTS) : fetch)(`${env.ISSUER}/v1/orgs/${encodeURIComponent(orgId)}/connections${path}`, {
    method,
    headers: { authorization: `Bearer ${grant.token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  }).catch(() => null);
  if (!r) return json({ error: "unavailable" }, 503);
  if (!r.ok) {
    await r.body?.cancel().catch(() => undefined);
    return json({ error: upstreamError(r.status) }, r.status === 400 || r.status === 403 || r.status === 404 || r.status === 409 ? r.status : 503);
  }
  const text = await readCapped(r, CONNECTIONS_MAX_BYTES).catch(() => undefined);
  if (text === undefined) return json({ error: "unavailable" }, 503);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}

/** The person's Slack channel choice, saved through Accounts; the revision they saw goes through unchanged. */
async function chooseSlackChannels(req: Request, env: Env, vault: VaultStub, orgId: string | undefined, id: string): Promise<Response> {
  const text = await readCapped(req, CONNECTIONS_MAX_BYTES);
  if (text === undefined) return json({ error: "too_large" }, 413);
  const input = ((): { channels?: unknown; revision?: unknown } | null => {
    try {
      return JSON.parse(text) as { channels?: unknown; revision?: unknown } | null;
    } catch {
      return null;
    }
  })();
  const channels = input?.channels;
  const revision = input?.revision;
  if (!Array.isArray(channels) || !channels.every((c) => typeof c === "string") || typeof revision !== "number") return json({ error: "invalid_request" }, 400);
  const r = await accountsConnections(env, vault, orgId, "PUT", `/${id}/slack/channels`, { channels, revision });
  if (r instanceof Response) return r;
  const parsed = SlackChoiceView.safeParse(r);
  return parsed.success ? json(parsed.data) : json({ error: "unavailable" }, 503);
}

const upstreamError = (status: number) => (status === 400 ? "invalid_request" : status === 403 ? "forbidden" : status === 404 ? "not_found" : status === 409 ? "conflict" : "unavailable");

/** The most of a platform read's answer this Worker reads. */
const CALL_MAX_BYTES = 1024 * 1024;

/**
 * One platform read with the audience's token. Errors become the app's closed set, never upstream text.
 * A redirect is refused rather than followed (the bearer token goes to the platform's own origin only),
 * and an answer past `CALL_MAX_BYTES`, or one that is not JSON, is `unavailable`.
 */
async function call(base: string, path: string, vault: VaultStub, audience: string, service?: Fetcher): Promise<unknown> {
  const grant = await vault.token(audience);
  if (!grant) return json({ error: "unauthenticated" }, 401);
  let r: Response;
  try {
    r = await (service ? service.fetch.bind(service) : fetch)(`${base}${path}`, { headers: { authorization: `Bearer ${grant.token}`, accept: "application/json" }, signal: AbortSignal.timeout(8_000), redirect: "error" });
  } catch {
    return json({ error: "unavailable" }, 503);
  }
  if (!r.ok) {
    await r.body?.cancel().catch(() => undefined);
    return json({ error: r.status === 403 ? "forbidden" : r.status === 404 ? "not_found" : "unavailable" }, r.status === 403 || r.status === 404 ? r.status : 503);
  }
  const text = await readCapped(r, CALL_MAX_BYTES).catch(() => undefined);
  if (text === undefined) return json({ error: "unavailable" }, 503);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}

/**
 * The browser's realtime URL, as Accounts' activity page makes it: a subscribe-only token for the org's
 * events channel, turned into an SSE URL. Every message is a nudge to refetch through /api. null: poll.
 */
async function realtime(env: Env, vault: VaultStub, orgId: string | undefined): Promise<Response> {
  if (!orgId || env.REALTIME_FEED !== "ably") return json({ url: null });
  const grant = await vault.token(AUDIENCE.events);
  if (!grant) return json({ error: "unauthenticated" }, 401);
  const channel = orgEventsChannel(orgId);
  const r = await fetch(`${env.EVENTS_URL}/v1/realtime/token`, {
    method: "POST",
    headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ channels: [channel] }),
    signal: AbortSignal.timeout(8_000),
    redirect: "error",
  }).catch(() => null);
  if (!r?.ok) return json({ url: null });
  const body = (await r.json().catch(() => ({}))) as { token?: unknown };
  return json({ url: typeof body.token === "string" ? ablyBrowserFeed().url(body.token, [channel]) : null });
}

type VaultStub = Pick<Vault, "token">;
type SessionStore = Pick<Vault, "session" | "token" | "end" | "create"> & Pick<SessionVault,"fileDevice"|"fileAlertTarget"|"desktopSession">;

function vaultFor(env: Env, sid: string): SessionStore {
  return env.VAULT.get(env.VAULT.idFromName(sid)) as unknown as SessionStore;
}

/** One vault per Accounts session: strongly consistent storage, and every refresh for it runs here, in order. */
export class SessionVault extends DurableObject<Env> {
  private vault: Vault;
  private filePush: FilePush;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const storage: VaultStorage = { get: (k) => ctx.storage.get(k), put: (k, v) => ctx.storage.put(k, v), deleteAll: () => ctx.storage.deleteAll() };
    this.vault = new Vault(storage, refresher(client(env)));
    this.filePush = new FilePush(ctx.storage, env, () => this.vault.session(), async (s) => {
      const roster = await workspaceMembers(env, this, s.org?.id);
      if (roster instanceof Response) return [401,403,404].includes(roster.status) ? "gone" : "retry";
      return roster.members.find(m=>m.userId===s.sub)?.role ?? "gone";
    });
  }
  async fileAlertTarget(sub:string,ticket:string) {
    return (await this.vault.session())?.sub===sub ? this.filePush.target(ticket) : null;
  }
  fileDevice(input?:unknown) {
    return this.filePush.device(input);
  }
  async alarm() {
    // A retry is already scheduled. Never log a provider endpoint or key.
    await this.filePush.alarm().catch(()=>undefined);
  }
  async create(record: SessionRecord) {
    await this.ctx.storage.deleteAlarm();
    return this.vault.create(record);
  }
  session() {
    return this.vault.session();
  }
  async desktopSession(): Promise<import("@admetos/contracts").DriveCaller|null> {
    const session = await this.vault.session();
    if (!session?.org) return null;
    if (this.env.FILES_IDENTITY) {
      const checked = await currentFilesIdentity(this.env.FILES_IDENTITY, session);
      const after = await this.vault.session();
      if (!checked || after?.sid!==session.sid || after.sub!==session.sub || after.org?.id!==session.org.id) return null;
      return driveCallerOf(checked.record);
    }
    const current = driveCallerOf(session);
    if (!current) return null;
    const roster = await workspaceMembers(this.env,this,session.org.id);
    if (roster instanceof Response) {
      if ([401,403,404].includes(roster.status)) return null;
      throw new Error("Accounts unavailable");
    }
    const member = roster.members.find(row=>row.userId===session.sub);
    const after = await this.vault.session();
    if (!member || after?.sid!==session.sid || after.sub!==session.sub || after.org?.id!==session.org.id) return null;
    return {...current, role: member.role};
  }
  token(resource: string, context?: string) {
    return this.vault.token(resource, context);
  }
  async end() {
    await this.ctx.storage.deleteAlarm();
    return this.vault.end();
  }
}
