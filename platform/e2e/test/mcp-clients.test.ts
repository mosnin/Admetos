import { beforeAll, describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { formatUrn, MCP_AUDIENCE, MCP_ORIGIN } from "@admetos/contracts";
import { CLIENT_PROFILE_RULES, CLIENT_PROFILES, authorizationResponseProblems, checkMcpClient, type ClientProfileId, type McpClientProfile, type McpEndpoint } from "@admetos/conformance";
import { pkcePair } from "@admetos/sdk";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { ISSUER, consent, follow, manifest, operatorBrowser, org, person, registerThroughPage, setup, type Browser } from "@admetos/accounts/test/helpers.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { activeInstallation } from "@admetos/accounts/src/installations.js";
import { bumpMembershipVersion, currentMembershipVersion } from "@admetos/accounts/src/security.js";
import { memoryStore } from "@admetos/sdk/storage";
import { connectGateway } from "@admetos/sdk/gateway";
import { saveNote } from "../../packages/conformance/templates/notes/src/client.js";
import { exerciseNotes } from "../../packages/conformance/templates/notes/src/checks.js";
import { notes } from "../../packages/conformance/templates/notes/src/contract.js";
import { createService, registry } from "../../packages/conformance/templates/notes/src/server.js";

/**
 * "Any AI connects once" (ADR 0058): every major client, as a profile, adds
 * the gateway as a remote connector against the real Accounts and the real
 * gateway, in process. For each one: the 401 and its resource metadata,
 * Accounts' two discovery documents, dynamic registration with the client's
 * own redirect URI, the code flow with PKCE S256 and `resource` (the person
 * accepting on the real consent page), the token's audience, and then
 * initialize, tools/list and one tool call as that client sends them
 * (`checkMcpClient`, the same check the conformance kit runs on a product's
 * own endpoint). ChatGPT is also run naming itself by a client ID metadata
 * document, which Accounts reads from a fake chatgpt.com host, and Grok with
 * an MCP access key a person minted on the console (ADR 0059). Nothing
 * leaves the process.
 */

/** Where the ChatGPT profile's client ID metadata document lives; Accounts reads it through its guarded fetch. */
const CIMD_URL = "https://chatgpt.com/oauth/admetos-conformance/client.json";

type World = Awaited<ReturnType<typeof world>>;

async function world(modern = false) {
  const cimdReads: string[] = [];
  const env = await setup({
    clientMetadataFetcher: {
      resolve: async (host) => (host === "chatgpt.com" ? ["104.18.32.47"] : []),
      fetch: (async (input: RequestInfo | URL) => {
        cimdReads.push(String(input));
        if (String(input) !== CIMD_URL) throw new TypeError(`no route to ${String(input)}`);
        const p = CLIENT_PROFILES["chatgpt-cimd"];
        return Response.json({ client_id: CIMD_URL, client_name: "ChatGPT", redirect_uris: [p.redirectUri], token_endpoint_auth_method: "none" }, { headers: { etag: '"1"' } });
      }) as typeof fetch,
    },
  });
  const accountsFetch = ((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(env.app.request(String(input), init))) as typeof fetch;
  const jwks = createLocalJWKSet((await (await env.app.request(`${ISSUER}/.well-known/jwks.json`)).json()) as JSONWebKeySet);
  const operator = await operatorBrowser(env);
  const client = await registerThroughPage(env, { ...(manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }) as object), name: "Admetos MCP" }, { browser: operator });
  const acme = await org(env, "acme");
  const applications = new Map<string, (request: Request) => Promise<Response>>();
  const gateway = createGateway({
    ...(modern ? { mcp: mcp20260728 } : {}),
    origin: MCP_ORIGIN,
    issuer: ISSUER,
    verify: gatewayTokenVerifier({ issuer: ISSUER, jwks }),
    accounts: httpAccounts({ issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!, fetch: accountsFetch }),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const dispatch = applications.get(request.url);
      if (!dispatch) throw new TypeError("Unexpected product URL");
      return dispatch(request);
    }) as typeof fetch,
    resolve: async () => ["93.184.216.34"],
    policy: memoryPolicy(),
    log: () => undefined,
  });

  let clients = 0;
  /** The network a client sees: the gateway and Accounts, and the person on the consent page. Each client calls from its own address, as each would. */
  function network(browser: Browser, consented: string[]) {
    const address = `198.51.${++clients}.7`;
    let ip = 0;
    return async (req: Request): Promise<Response> => {
      const url = new URL(req.url);
      if (url.origin === MCP_ORIGIN) {
        const headers = new Headers(req.headers);
        headers.set("cf-connecting-ip", address);
        return gateway.fetch(new Request(req, { headers }));
      }
      if (url.origin !== ISSUER) throw new TypeError(`no route to ${req.url}`);
      if (url.pathname === "/oauth2/authorize" && req.method === "GET") {
        const step = await follow(browser, req.url);
        expect(new URL(step.url).pathname).toBe("/consent");
        const callback = await consent(browser, step.url);
        consented.push(callback);
        return new Response(null, { status: 302, headers: { location: callback } });
      }
      // Accounts counts registrations per address; each client here registers from its own.
      if (url.pathname === "/oauth2/register") {
        const headers = new Headers(req.headers);
        headers.set("cf-connecting-ip", `203.0.${clients}.${++ip}`);
        return env.app.request(new Request(req, { headers }));
      }
      return env.app.request(req);
    };
  }

  return { env, acme, network, cimdReads, applications, jwks };
}

/**
 * What an OAuth client does once it has the 401: read the resource metadata,
 * the authorization server's metadata, register (RFC 7591), send the person
 * to authorize with PKCE and `resource`, and redeem the code. Resolves the
 * access token and what each step said.
 */
async function signIn(fetch: (req: Request) => Promise<Response>, profile: McpClientProfile, resource: string, opts: { stripIss?: boolean } = {}) {
  const origin: Record<string, string> = profile.origin ? { origin: profile.origin } : {};
  const challenge = await fetch(new Request(resource, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...origin }, body: "{}" }));
  const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge.headers.get("www-authenticate") ?? "")![1]!;
  const prm = (await (await fetch(new Request(prmUrl, { headers: origin }))).json()) as { resource: string; authorization_servers: string[] };
  const as = (await (await fetch(new Request(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`, { headers: origin }))).json()) as Record<string, string>;
  let client_id: string;
  if (profile.registration === "metadata-document") {
    // No registration: the client's id is its document's URL, which Accounts reads.
    expect(as.client_id_metadata_document_supported, `${profile.id}: metadata documents advertised`).toBe(true);
    client_id = CIMD_URL;
  } else {
    const reg = await fetch(
      new Request(as.registration_endpoint!, {
        method: "POST",
        headers: { "content-type": "application/json", ...origin },
        body: JSON.stringify({ client_name: profile.name, redirect_uris: [profile.redirectUri], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "none" }),
      }),
    );
    expect(reg.status, `${profile.id} registration`).toBe(201);
    client_id = ((await reg.json()) as { client_id: string }).client_id;
  }
  const { verifier, challenge: codeChallenge } = await pkcePair();
  const authorize = new URL(as.authorization_endpoint!);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: profile.redirectUri!,
    scope: "openid offline_access org:read context:read",
    state: `st-${profile.id}`,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    resource: prm.resource,
  }).toString();
  const back = new URL((await fetch(new Request(authorize.toString()))).headers.get("location")!);
  if (opts.stripIss) back.searchParams.delete("iss");
  expect(back.searchParams.get("state")).toBe(`st-${profile.id}`);
  // As the client checks the response: ChatGPT refuses one without a matching iss once the server advertises it.
  const refused = authorizationResponseProblems(profile, as, back.toString(), ISSUER);
  if (refused.length) return { refused };
  expect(back.searchParams.get("iss"), "RFC 9207 iss on the redirect").toBe(ISSUER);
  const token = await fetch(
    new Request(as.token_endpoint!, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...origin },
      body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: profile.redirectUri!, client_id, code_verifier: verifier, resource: prm.resource }).toString(),
    }),
  );
  if (profile.origin) expect(token.headers.get("access-control-allow-origin")).toBe(profile.origin);
  const body = (await token.json()) as { access_token?: string; refresh_token?: string };
  expect(!!body.access_token, `${profile.id} token`).toBe(true);
  return { accessToken: body.access_token!, refreshToken: body.refresh_token, clientId: client_id, refused: [] as string[] };
}

/** A key minted on the console, as a person does for Grok; resolves what they paste as Grok's `authorization`. */
async function mintKey(browser: Browser, slug: string, seed = false): Promise<string> {
  const body = new URLSearchParams({ name: seed ? "Seed sample" : "Grok", org: slug, days: "30" });
  if (seed) body.append("scope", "context:write");
  for (const s of ["org:read", "context:read"]) body.append("scope", s);
  const res = await browser.fetch("/mcp-keys", { method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
  expect(res.status).toBe(200);
  const key = /value="(amk_[A-Za-z0-9]+)"/.exec(await res.text())?.[1];
  expect(key).toBeTruthy();
  return key!;
}

/** The gateway as one client meets it: signed in through OAuth, or with a token the person pasted. */
function endpoint(w: World, browser: Browser, url: string, pasted?: () => Promise<string>) {
  const consented: string[] = [];
  const fetch = w.network(browser, consented);
  const tokens: { accessToken: string; refreshToken?: string }[] = [];
  const ep: McpEndpoint = {
    url,
    fetch,
    authorizationServer: true,
    async token(profile) {
      if (profile.auth === "bearer") return pasted!();
      const t = await signIn(fetch, profile, url);
      expect(t.refused, `${profile.id} refused the authorization response`).toEqual([]);
      tokens.push(t as { accessToken: string; refreshToken?: string });
      return (t as { accessToken: string }).accessToken;
    },
  };
  return { ep, consented, tokens };
}

let w: World;
beforeAll(async () => {
  w = await world();
}, 120_000);

describe("any AI connects once: the client matrix against the gateway", () => {
  const ids = Object.keys(CLIENT_PROFILES) as ClientProfileId[];

  it("proves one installed Field Notes read through each profile during a stateful app review", { timeout: 180_000 }, async () => {
    const local = await world(true);
    const { env, acme, applications, jwks } = local;
    try {
      const { owner, id: orgId } = acme;
      const appId = notes.manifest.id;
      await registerThroughPage(env, notes.manifest, { browser: await operatorBrowser(env) });
      const page = await owner.browser.fetch("/install?app=" + appId);
      const reviewedGrant = /name="reviewedGrant" value="([^"]+)"/.exec(await page.text())?.[1];
      expect(reviewedGrant).toBeTruthy();
      expect((await owner.browser.post("/install", { app: appId, organizationId: orgId, reviewedGrant: reviewedGrant! })).status).toBe(303);
      const grant = await activeInstallation((await env.auth.$context).adapter, orgId, appId);
      const membershipVersion = await currentMembershipVersion(env.auth.security.db, orgId, owner.id);
      const store = memoryStore();
      store.transaction(tx => {
        registry.install(tx, { orgId, accountsId: grant!.id, accountsGeneration: grant!.generation, scopes: grant!.scopes, expectedRevision: 0 });
        expect(registry.enroll(tx, { orgId, userId: owner.id, role: "owner", membershipVersion })).toBe(true);
      });
      const urn = formatUrn(appId, "note", "sample");
      const content = "Profile integration";
      let seeding = true;
      const app = createService({
        issuer: ISSUER, jwks, store, lookup: () => null, mcp: mcp20260728,
        permit: (_tx, { principal, action }) =>
          principal.kind === "person" && principal.id === owner.id && principal.org.id === orgId &&
          (!action || (action.target === urn && ((action.effect === "read" && action.tool === "get") ||
            (seeding && action.effect === "write" && action.tool === "save")))),
      });
      const reads: string[] = [];
      const refusals: number[] = [];
      let productRequests = 0;
      let current = "";
      applications.set(notes.manifest.mcp.url, async request => {
        productRequests++;
        const rpc = await request.clone().json() as { method: string; params?: { name?: string } };
        const reply = await app.fetch(request);
        if (!reply.ok) refusals.push(reply.status);
        if (current && rpc.method === "tools/call" && rpc.params?.name === "get") {
          const body = await reply.clone().json() as { result?: { structuredContent?: unknown; isError?: boolean } };
          const data = notes.tools.get.output.safeParse(body.result?.structuredContent);
          if (reply.ok && !body.result?.isError && data.success && data.data.version === 1 &&
              data.data.value?.text === content) reads.push(current);
        }
        return reply;
      });
      // Write a nonempty value before any read. A schema-valid empty record must not count.
      const writerNetwork = local.network(owner.browser, []);
      const writer = await connectGateway({
        slug: "acme", mode: "all", token: await mintKey(owner.browser, "acme", true),
        fetch: async (input, init) => writerNetwork(new Request(input, init)),
      });
      const caller = { principal: { kind: "person" as const, id: owner.id }, orgId, store: memoryStore() };
      expect(await saveNote(writer, caller, urn, content, "profile-seed")).toMatchObject({
        kind: "result", value: { version: 1, subject: urn, orgId, principal: caller.principal },
      });
      seeding = false;
      const pasted = async () => `Bearer ${await mintKey(owner.browser, "acme")}`;
      const { ep, tokens } = endpoint(local, owner.browser, MCP_ORIGIN + "/acme/all", pasted);
      const { review, delivery } = await exerciseNotes({
        ...ep, call: { name: appId + "_get", arguments: { urn } },
        async token(profile) {
          current = profile.id;
          return ep.token(profile);
        },
      });
      expect(delivery.filter(r => !r.ok).map(r => r.id)).toEqual([]);
      expect(review).toMatchObject({
        appId, readyForReview: true, problems: [], missingSubscriptions: [], unproven: [], failed: [],
      });
      expect(review.passed).toEqual(expect.arrayContaining([...CLIENT_PROFILE_RULES]));
      expect(reads.sort()).toEqual([...ids].sort());
      current = "";
      expect(await writer.call(notes, "get", { urn })).toMatchObject({
        kind: "result", value: { version: 1, value: { text: content } },
      });
      expect(refusals).toEqual([]);
      const reader = await connectGateway({
        slug: "acme", token: tokens[0]!.accessToken, mcp: mcp20260728,
        fetch: async (input, init) => writerNetwork(new Request(input, init)),
      });
      expect(await reader.call(notes, "get", { urn })).toMatchObject({ kind: "result", value: { version: 1 } });
      store.transaction(tx => registry.install(tx, {
        orgId, accountsId: grant!.id, accountsGeneration: grant!.generation,
        scopes: grant!.scopes.filter(scope => scope !== "context:read"), expectedRevision: 1,
      }));
      // The gateway sanitizes the product's empty HTTP 403 into a generic tool error.
      const refusal = await writer.call(notes, "get", { urn });
      expect(refusal.kind).toBe("tool_error");
      expect(JSON.stringify(refusal)).not.toContain(content);
      expect(refusals).toEqual([403]);

      // A role or team change advances the membership. Even warm sessions
      // must check live authority before making a request to the product.
      const before = productRequests;
      await bumpMembershipVersion(env.auth.security.db, orgId, owner.id);
      for (const client of [reader, writer]) {
        expect(await client.call(notes, "get", { urn })).toMatchObject({ kind: "refused", code: 401 });
        expect(productRequests).toBe(before);
      }
    } finally {
      env.sqlite.close();
    }
  });

  it("uses per-request metadata end to end after the same browser consent flow", { timeout: 60_000 }, async () => {
    const dual = await world(true);
    const { ep, tokens, consented } = endpoint(dual, dual.acme.owner.browser, `${MCP_ORIGIN}/acme`);
    const wire = ep.fetch;
    const methods: string[] = [];
    ep.fetch = async req => {
      if (new URL(req.url).origin === MCP_ORIGIN && req.method === "POST") {
        const msg = await req.clone().json() as { method: string };
        expect(mcp20260728.inspect(msg, req.headers)).toEqual({ kind: "accept", method: msg.method });
        if (req.headers.has("authorization")) methods.push(msg.method);
      }
      return wire(req);
    };
    expect(await checkMcpClient({ ...CLIENT_PROFILES.modern, origin: CLIENT_PROFILES.browser.origin }, ep)).toEqual([]);
    expect(methods).toEqual(["server/discover", "tools/list", "tools/call"]);
    expect(consented).toHaveLength(1);
    expect(tokens).toHaveLength(1);
    expect(decodeJwt(tokens[0]!.accessToken).org).toMatchObject({ slug: "acme" });
  });

  it.each(ids)("%s connects, signs in, lists and calls", { timeout: 60_000 }, async (id) => {
    const profile: McpClientProfile = CLIENT_PROFILES[id];
    // What Grok is given: an MCP access key the person minted on the console, pasted as `authorization` (ADR 0059).
    const pasted = async () => `Bearer ${await mintKey(w.acme.owner.browser, "acme")}`;
    const { ep, consented, tokens } = endpoint(w, w.acme.owner.browser, `${MCP_ORIGIN}/acme`, pasted);
    expect(await checkMcpClient(profile, ep)).toEqual([]);
    if (profile.auth === "oauth") {
      expect(consented).toHaveLength(1);
      const claims = decodeJwt(tokens[0]!.accessToken);
      expect(claims.aud === MCP_AUDIENCE || (Array.isArray(claims.aud) && claims.aud.includes(MCP_AUDIENCE))).toBe(true);
      expect((claims.org as { slug?: string }).slug).toBe("acme");
      expect(tokens[0]!.refreshToken, "offline_access gives a refresh token").toBeTruthy();
    }
  });

  it("ChatGPT names itself by its metadata document, which Accounts reads once", { timeout: 60_000 }, async () => {
    expect(w.cimdReads).toEqual([CIMD_URL]);
  });

  it("ChatGPT refuses a redirect without iss when the issuer advertises it", { timeout: 60_000 }, async () => {
    const out = await signIn(w.network(w.acme.owner.browser, []), CLIENT_PROFILES.chatgpt, `${MCP_ORIGIN}/acme`, { stripIss: true });
    expect(out.refused).toEqual(["the authorization response carries no iss although the server advertises it"]);
  });

  it("Grok's key stops at once when the person revokes it", { timeout: 60_000 }, async () => {
    const key = await mintKey(w.acme.owner.browser, "acme");
    const { ep } = endpoint(w, w.acme.owner.browser, `${MCP_ORIGIN}/acme`, async () => `Bearer ${key}`);
    expect(await checkMcpClient(CLIENT_PROFILES.grok, ep)).toEqual([]);
    const id = (w.env.sqlite.prepare(`select "id" from "mcpAccessKey" order by "createdAt" desc, "rowid" desc limit 1`).get() as { id: string }).id;
    expect((await w.acme.owner.browser.post("/mcp-keys/revoke", { key: id })).status).toBe(303);
    const res = await ep.fetch(
      new Request(`${MCP_ORIGIN}/acme`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("also connects at /<slug>/all, every federated tool", { timeout: 60_000 }, async () => {
    const { ep } = endpoint(w, w.acme.owner.browser, `${MCP_ORIGIN}/acme/all`);
    expect(await checkMcpClient(CLIENT_PROFILES.chatgpt, ep)).toEqual([]);
  });

  it("connects a person with no company, at their personal space's address", { timeout: 60_000 }, async () => {
    const solo = await person(w.env, "solo@example.com");
    const row = w.env.sqlite
      .prepare(`select o.slug as slug from organization o join member m on m."organizationId" = o.id where m."userId" = ?`)
      .get(solo.id) as { slug: string } | undefined;
    expect(row?.slug, "every account has a personal space").toBeTruthy();
    const { ep, tokens } = endpoint(w, solo.browser, `${MCP_ORIGIN}/${row!.slug}`);
    expect(await checkMcpClient(CLIENT_PROFILES.claude, ep)).toEqual([]);
    expect((decodeJwt(tokens[0]!.accessToken).org as { slug?: string }).slug).toBe(row!.slug);
  });

  it("refuses one workspace's token at another's address", { timeout: 60_000 }, async () => {
    const globex = await org(w.env, "globex");
    const { ep } = endpoint(w, globex.owner.browser, `${MCP_ORIGIN}/globex`);
    const token = await ep.token(CLIENT_PROFILES.claude);
    const res = await ep.fetch(
      new Request(`${MCP_ORIGIN}/acme`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(res.status).toBe(403);
  });
});
