import * as oauth from "oauth4webapi";
import { jwtVerify } from "jose";
import {
  ACCEPT_CREDENTIAL_META, AccessTokenClaims, MemberRole, MCP_AUDIENCE, MCP_CLIENT_SCOPES, MCP_CORS_REQUEST_HEADERS,
  MCP_DPOP_ALGORITHMS, Slug, hasMcpProductClaims, mcpGatewayAudience, mcpGrantKind, mcpMount, type Scope,
} from "@admetos/contracts";
import { issuerKeys } from "./jwks.js";
import { createChangeScope } from "./mcp-change.js";
import { createGatewayClient } from "./mcp-client.js";
import { inventoryFilter } from "./mcp-inventory.js";
import { reviewInventory as compareInventory, type GatewayInventoryReviewInput } from "./mcp-inventory-review.js";
export { validateInventoryReview, INVENTORY_BASELINE_BYTES, type GatewayInventoryReviewInput,
  type GatewayInventoryReview, type GatewayInventoryDifference, type GatewayInventoryBaseline } from "./mcp-inventory-review.js";
import { snapshotReadGroup } from "./mcp-read-group.js";
import { snapshotReadNames, snapshotReads } from "./mcp-reads.js";
import { inspectReadList, inspectTicketPlan, snapshotTicketNames } from "./mcp-read-list.js";
import { createReadPlanScope } from "./mcp-read-plan.js";
import { verifyWorkflow } from "./mcp-workflows.js";
import { createGatewayProofs, generateGatewayProofKey } from "./mcp-proof.js";
import { MAX_REQUEST_BYTES, parseJson, readJson, record, utf8Chunks } from "./mcp-wire.js";

export interface GatewayOAuthOptions {
  /** Operator-approved HTTPS addresses. Include any fixed gateway mount. */
  issuer: string;
  gatewayBase: string;
  workspace: string;
  surface?: "core" | "all";
  client: { name: string; version: string };
  /** Reuse an enrolled public registration. Omit for dynamic registration. */
  clientId?: string;
  /** Optional pins for a host linking an already identified account. */
  expected?: { organizationId: string; subject: string };
  /** Return a session only for verified one-time personal read tickets.
   * This cannot select a consent mode for the person or issue a ticket. */
  requireTickets?: true;
  /** An exact HTTPS callback or HTTP loopback IP and explicit port. */
  redirectUri: string;
  /** Explicit optional permissions. openid is always included. No implicit refresh. */
  scopes: readonly Scope[];
  /** Hold these in a host keystore, never in a plugin manifest. */
  keys?: CryptoKeyPair;
  /** Open a trusted user-agent and return the callback URL once. */
  authorize(input: { url: string; redirectUri: string; signal: AbortSignal }): Promise<string>;
  /** Sign-in only. Each subsequent operation has its own cancellation signal. */
  signal: AbortSignal;
  fetch?: typeof fetch;
}

type Stage = "configuration" | "discovery" | "registration" | "authorization" | "callback" |
  "token" | "tickets" | "refresh" | "not_refreshable" | "expired" | "closed" | "revocation" | "cancelled";
export class GatewayOAuthError extends Error {
  constructor(readonly stage: Stage) {
    // Library exceptions may carry a redirect or token endpoint body.
    super("Admetos OAuth could not continue (" + stage + ")");
    this.name = "GatewayOAuthError";
  }
}

const TIMEOUT = 10_000;
const REQUIRED_ALG = MCP_DPOP_ALGORITHMS[0];
const utc = () => Math.floor(Date.now() / 1000);
const exact = (value: unknown, expected: string) =>
  Array.isArray(value) && value.length === 1 && value[0] === expected;
const offers = (values: unknown, value: string) => Array.isArray(values) && values.includes(value);
function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError("Unexpected Admetos authorization data");
}

export type GatewayRegistrationOptions = Omit<GatewayOAuthOptions, "clientId" | "expected" | "keys" | "authorize" | "requireTickets">;

function configuration(o: GatewayRegistrationOptions) {
  const base = mcpMount(o.gatewayBase);
  const auth = mcpMount(o.issuer);
  check(auth.origin === auth.base && auth.base === o.issuer && auth.base.startsWith("https://"));
  check(base.base === o.gatewayBase && base.origin.startsWith("https://") && Slug.safeParse(o.workspace).success);
  check(o.surface === undefined || o.surface === "core" || o.surface === "all");
  const workspaceUrl = base.base + "/" + o.workspace;
  const url = workspaceUrl + (o.surface === "all" ? "/all" : "");
  const redirect = new URL(o.redirectUri);
  const loopback = redirect.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(redirect.hostname) && !!redirect.port;
  check((redirect.protocol === "https:" || loopback) && !redirect.username && !redirect.password &&
    redirect.origin + redirect.pathname === o.redirectUri && o.redirectUri.length <= 2048);
  check(typeof o.client.name === "string" && o.client.name.trim().length > 0 && o.client.name.length <= 100 &&
    typeof o.client.version === "string" && o.client.version.trim().length > 0 && o.client.version.length <= 100 &&
    !/[\x00-\x1f\x7f]/.test(o.client.name + o.client.version));
  check(Array.isArray(o.scopes) && o.scopes.length <= MCP_CLIENT_SCOPES.length &&
    o.scopes.every(s => MCP_CLIENT_SCOPES.includes(s)));
  return {
    issuer: auth.base, url, workspace: o.workspace, redirectUri: o.redirectUri,
    client: { name: o.client.name, version: o.client.version },
    scopes: MCP_CLIENT_SCOPES.filter(s => s === "openid" || o.scopes.includes(s)),
    fetch: o.fetch ?? fetch, signal: o.signal,
  };
}
type Settings = ReturnType<typeof configuration>;

function publicId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 2048 &&
    !/[\s\x00-\x1f\x7f]/.test(value);
}

function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new GatewayOAuthError("cancelled"));
    const clear = () => signal.removeEventListener("abort", cancel);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    work.then(value => { clear(); resolve(value); }, error => { clear(); reject(error); });
  });
}

/** All metadata locations are pinned before use. Even the library fetch
 * hooks cannot send a code, nonce or refresh token to another endpoint. */
function boundedFetch(o: Settings, destination: string, method: "GET" | "POST", parent: AbortSignal) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const signal = AbortSignal.any([parent, ...(init?.signal ? [init.signal] : []), AbortSignal.timeout(TIMEOUT)]);
    signal.throwIfAborted();
    const address = input instanceof Request ? input.url : String(input);
    check(address === destination && (init?.method ?? "GET").toUpperCase() === method);
    const res = await until(o.fetch(destination, {
      ...init, method, signal, credentials: "omit", redirect: "manual", referrerPolicy: "no-referrer", cache: "no-store",
    }), signal);
    const revoking = destination === o.issuer + "/oauth2/revoke";
    if (!res.ok || res.redirected || (res.url && res.url !== destination) || (!revoking &&
        !/^application\/(?:json|jwk-set\+json)(?:\s*;|$)/i.test(res.headers.get("content-type") ?? ""))) {
      void res.body?.cancel().catch(() => undefined);
      throw new Error("Admetos authorization request refused");
    }
    if (revoking) {
      void res.body?.cancel().catch(() => undefined);
      return new Response(null, { status: res.status });
    }
    const body = await until(readJson(res, 128 * 1024, signal), signal);
    check(record(body));
    return Response.json(body, { status: res.status });
  };
}

async function discover(o: Settings) {
  const { issuer, url, signal } = o;
  const resource = new URL(url);
  const wellKnown = resource.origin + "/.well-known/oauth-protected-resource" + resource.pathname;
  const [rs, as] = await Promise.all([
    oauth.resourceDiscoveryRequest(resource, { signal, [oauth.customFetch]: boundedFetch(o, wellKnown, "GET", signal) })
      .then(res => oauth.processResourceDiscoveryResponse(resource, res)),
    oauth.discoveryRequest(new URL(issuer), {
      algorithm: "oauth2", signal,
      [oauth.customFetch]: boundedFetch(o, issuer + "/.well-known/oauth-authorization-server", "GET", signal),
    }).then(res => oauth.processDiscoveryResponse(new URL(issuer), res)),
  ]);
  check(rs.resource === url && exact(rs.authorization_servers, issuer) &&
    offers(rs.dpop_signing_alg_values_supported, REQUIRED_ALG) && o.scopes.every(s => offers(rs.scopes_supported, s)));
  check(as.issuer === issuer && as.authorization_endpoint === issuer + "/oauth2/authorize" &&
    as.token_endpoint === issuer + "/oauth2/token" && as.registration_endpoint === issuer + "/oauth2/register" &&
    as.revocation_endpoint === issuer + "/oauth2/revoke" && as.jwks_uri === issuer + "/.well-known/jwks.json" &&
    as.authorization_response_iss_parameter_supported === true && offers(as.code_challenge_methods_supported, "S256") &&
    offers(as.dpop_signing_alg_values_supported, REQUIRED_ALG));
  return as;
}

async function register(o: Settings) {
  const endpoint = o.issuer + "/oauth2/register";
  const response = await boundedFetch(o, endpoint, "POST", o.signal)(endpoint, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: o.client.name, redirect_uris: [o.redirectUri], token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], dpop_bound_access_tokens: true,
    }),
  });
  const data: unknown = await response.json();
  check(record(data) && publicId(data.client_id) && !("client_secret" in data) &&
    data.dpop_bound_access_tokens === true && data.token_endpoint_auth_method === "none" &&
    exact(data.redirect_uris, o.redirectUri));
  return data.client_id;
}

function validateCallback(o: Settings, as: oauth.AuthorizationServer, client: oauth.Client, callback: string, state: string) {
  check(typeof callback === "string" && callback.length <= 16_384);
  const url = new URL(callback);
  check(url.origin + url.pathname === o.redirectUri && !url.username && !url.password && !url.hash);
  const p = url.searchParams;
  check(["state", "iss", "code"].every(k => p.getAll(k).length === 1 && p.get(k)) &&
    !["access_token", "id_token", "refresh_token", "error"].some(k => p.has(k)));
  return oauth.validateAuthResponse(as, client, url, state);
}
interface Credential {
  access: string;
  refresh?: string;
  exp: number;
  scopes: Scope[];
  subject: string;
  organization: string;
  role: string;
  membership?: number;
  grant: string;
}

/** Enroll a public, proof-bound client once. This never opens a browser
 * or grants a permission. Keep the public id and callback together. */
export async function registerGatewayOAuth(options: GatewayRegistrationOptions) {
  let stage: Stage = "configuration";
  try {
    const o = configuration(options);
    o.signal.throwIfAborted();
    stage = "discovery";
    await discover(o);
    stage = "registration";
    const clientId = await register(o);
    return { clientId, redirectUri: o.redirectUri, url: o.url };
  } catch {
    throw new GatewayOAuthError(options.signal?.aborted ? "cancelled" : stage);
  }
}

type Enrollment = Settings & Pick<GatewayOAuthOptions, "expected" | "authorize">;
function issuer(o: Enrollment, as: oauth.AuthorizationServer, clientId: string, keys: CryptoKeyPair, thumbprint: string) {
  const client: oauth.Client = { client_id: clientId, id_token_signed_response_alg: REQUIRED_ALG };
  const proof = oauth.DPoP(client, keys);
  const jwks = issuerKeys(o.issuer, {
    fetch: boundedFetch(o, o.issuer + "/.well-known/jwks.json", "GET", new AbortController().signal),
  });
  const auth = oauth.None();
  function grantOptions(signal: AbortSignal) {
    return { signal, DPoP: proof, additionalParameters: { resource: o.url },
      [oauth.customFetch]: boundedFetch(o, o.issuer + "/oauth2/token", "POST", signal) };
  }

  async function credential(tokens: oauth.TokenEndpointResponse, previous?: Credential): Promise<Credential> {
    check(tokens.token_type.toLowerCase() === "dpop");
    const signed = { issuer: o.issuer, algorithms: [REQUIRED_ALG] };
    const { payload } = await jwtVerify(tokens.access_token, jwks, {
      ...signed, audience: MCP_AUDIENCE, typ: "at+jwt", maxTokenAge: 900,
    });
    const c = AccessTokenClaims.parse(payload);
    check(mcpGatewayAudience(c.aud, o.issuer) && MemberRole.safeParse(c.org.role).success &&
      c.org.slug === o.workspace && c.client_id === clientId && c.exp > c.iat && c.exp - c.iat <= 900 &&
      !hasMcpProductClaims(payload) && !["app", "agent", "key", "act"].some(k => k in payload));
    if (o.expected) check(c.sub === o.expected.subject && c.org.id === o.expected.organizationId);
    check(record(payload.cnf) && Object.keys(payload.cnf).length === 1 && payload.cnf.jkt === thumbprint);
    check(typeof payload.mcpGrant === "string" && mcpGrantKind(payload.mcpGrant) !== undefined);
    const scopes = c.scope.split(" ") as Scope[];
    check(scopes.includes("openid") && new Set(scopes).size === scopes.length &&
      scopes.every(s => (previous?.scopes ?? o.scopes).includes(s)));
    if (tokens.scope !== undefined) {
      const received = new Set(tokens.scope.split(" "));
      check(received.size === scopes.length && scopes.every(s => received.has(s)));
    }
    if (previous) {
      check(previous.subject === c.sub && previous.organization === c.org.id && previous.role === c.org.role &&
        previous.membership === c.org.membershipVersion && previous.grant === payload.mcpGrant);
    }
    if (tokens.id_token) {
      // oauth4webapi already validates the OIDC claims and nonce. Check
      // this signature too, reusing the same issuer key set.
      const verified = await jwtVerify(tokens.id_token, jwks, { ...signed, audience: clientId });
      check(verified.payload.sub === c.sub && oauth.getValidatedIdTokenClaims(tokens)?.sub === c.sub);
    } else check(previous);
    if (tokens.refresh_token !== undefined) {
      check(scopes.includes("offline_access") && !!tokens.refresh_token && tokens.refresh_token !== previous?.refresh);
    }
    return { access: tokens.access_token, refresh: tokens.refresh_token, exp: c.exp, scopes, subject: c.sub,
      organization: c.org.id, role: c.org.role, membership: c.org.membershipVersion, grant: payload.mcpGrant };
  }

  return {
    async signIn(setStage: (stage: Stage) => void) {
      const verifier = oauth.generateRandomCodeVerifier();
      const state = oauth.generateRandomState();
      const nonce = oauth.generateRandomNonce();
      const url = new URL(as.authorization_endpoint!);
      url.search = new URLSearchParams({
        response_type: "code", client_id: clientId, redirect_uri: o.redirectUri, scope: o.scopes.join(" "),
        resource: o.url, prompt: "consent", state, nonce, dpop_jkt: thumbprint,
        code_challenge_method: "S256", code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
      }).toString();
      const signal = AbortSignal.any([o.signal, AbortSignal.timeout(600_000)]);
      signal.throwIfAborted();
      const redirectUri = o.redirectUri;
      const response = await until(o.authorize({ url: url.href, redirectUri, signal }), signal);
      setStage("callback");
      const callback = validateCallback(o, as, client, response, state);
      setStage("token");
      const res = await oauth.authorizationCodeGrantRequest(as, client, auth, callback, redirectUri, verifier, grantOptions(signal));
      const issued = await oauth.processAuthorizationCodeResponse(as, client, res, { expectedNonce: nonce, requireIdToken: true });
      return until(credential(issued), signal);
    },
    async rotate(previous: Credential) {
      check(previous.refresh);
      const signal = AbortSignal.timeout(TIMEOUT);
      const res = await oauth.refreshTokenGrantRequest(as, client, auth, previous.refresh, grantOptions(signal));
      return until(credential(await oauth.processRefreshTokenResponse(as, client, res), previous), signal);
    },
    async revoke(refresh: string, signal: AbortSignal) {
      const res = await oauth.revocationRequest(as, client, auth, refresh, {
        additionalParameters: { token_type_hint: "refresh_token" }, signal,
        [oauth.customFetch]: boundedFetch(o, o.issuer + "/oauth2/revoke", "POST", signal),
      });
      await oauth.processRevocationResponse(res);
    },
  };
}

type Client = ReturnType<typeof createGatewayClient>;
type Input<K extends Exclude<keyof Client, "pages">> = Omit<Parameters<Client[K]>[0], "token">;
type Proofs = Awaited<ReturnType<typeof createGatewayProofs>>;

function session(o: Settings, clientId: string, manager: ReturnType<typeof issuer>, proofs: Proofs, initial: Credential) {
  const lifetime = new AbortController();
  const plans = createReadPlanScope();
  let current: Credential | undefined = initial;
  let pending: Promise<Credential> | undefined;
  let revoking: Promise<void> | undefined;

  // One in-flight rotation per connection. A cancelled waiter cannot
  // invalidate the refresh token for every other request. Losing a refresh
  // response is terminal. Never redeem that token a second time.
  async function token(signal: AbortSignal, force = false) {
    if (!current || lifetime.signal.aborted) throw new GatewayOAuthError("closed");
    if (signal.aborted) throw new GatewayOAuthError("cancelled");
    let c = current;
    if (!pending && (force || c.exp - utc() <= 30) && c.refresh) {
      pending = manager.rotate(c).then(next => {
        if (!lifetime.signal.aborted) current = next;
        return next;
      }, () => {
        current = undefined;
        lifetime.abort();
        throw new GatewayOAuthError("refresh");
      }).finally(() => { pending = undefined; });
    }
    if (pending) c = await until(pending, signal);
    else if (c.exp <= utc()) throw new GatewayOAuthError("expired");
    else if (force) throw new GatewayOAuthError("not_refreshable");
    if (lifetime.signal.aborted) throw new GatewayOAuthError("closed");
    return c.access;
  }

  // The protected endpoint is fixed. A transport error after a POST
  // cannot prove the application did nothing. Never retry on 401 or 5xx.
  async function send(address: string, init: RequestInit) {
    if (lifetime.signal.aborted) throw new GatewayOAuthError("closed");
    try {
      const signal = init.signal ? AbortSignal.any([init.signal, lifetime.signal]) : lifetime.signal;
      signal.throwIfAborted();
      return await o.fetch(address, { ...init, signal, redirect: "manual", credentials: "omit",
        referrerPolicy: "no-referrer", cache: "no-store" });
    } catch {
      throw new Error("Gateway outcome unconfirmed");
    }
  }
  const api = createGatewayClient({ client: o.client, url: o.url, proofs, fetch: async (input, init) => {
    check(input === o.url && init?.method === "POST");
    return send(o.url, init);
  } });
  async function bind<T extends { signal: AbortSignal }>(input: T) {
    const copy = { ...input };
    const access = await token(copy.signal);
    return { ...copy, token: access };
  }

  const changes = createChangeScope(o.url, async ({ signal }, params) => {
    const request = await bind({ signal, method: "tools/call" as const, id: 1, params });
    return api.request(request);
  }, lifetime.signal);

  /** A transport for trusted MCP hosts. Accept only bounded JSON-RPC
   * POSTs at the configured resource. Never forward a caller's credentials,
   * cookies or arbitrary headers. */
  async function transport(input: RequestInfo | URL, init?: RequestInit) {
    const req = new Request(input, init);
    if (lifetime.signal.aborted) throw new GatewayOAuthError("closed");
    const signal = AbortSignal.any([req.signal, lifetime.signal]);
    check(req.url === o.url && req.method === "POST" && !req.headers.has("authorization") &&
      !req.headers.has("cookie") && !req.headers.has("dpop") &&
      /^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type") ?? ""));
    const headers = new Headers();
    for (const name of MCP_CORS_REQUEST_HEADERS) {
      const value = req.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    let body = "";
    for await (const chunk of utf8Chunks(req, MAX_REQUEST_BYTES, signal)) body += chunk;
    const message = parseJson(body);
    check(record(message) && message.jsonrpc === "2.0" && typeof message.method === "string" &&
      (message.params === undefined || record(message.params)));
    if (message.method === "tools/call" && record(message.params)) {
      // A generic SDK transport has no privileged channel for a secret.
      // Refuse opt-in even if the RPC was assembled outside this SDK.
      const meta = message.params._meta;
      check(meta === undefined || (record(meta) && (meta[ACCEPT_CREDENTIAL_META] === undefined ||
        meta[ACCEPT_CREDENTIAL_META] === false)));
    }
    const access = await token(req.signal);
    headers.set("authorization", "DPoP " + access);
    headers.set("dpop", await proofs.resourceProof(access));
    return send(o.url, { method: "POST", body, headers, signal: req.signal });
  }
  function info() {
    if (!current || lifetime.signal.aborted) throw new GatewayOAuthError("closed");
    return { workspace: o.workspace, scopes: [...current.scopes], expiresAt: current.exp, refreshable: !!current.refresh };
  }
  function close() {
    current = undefined;
    lifetime.abort();
  }
  return Object.freeze({
    url: o.url, clientId, info, close,
    async refresh(signal: AbortSignal) { await token(signal, true); return info(); },
    /** Close this session now and revoke its refresh credential, if any.
     * Removing consent entirely is a separate operation in Accounts. */
    async disconnect(signal: AbortSignal) {
      if (!revoking) {
        const closing = pending ?? current;
        close();
        if (!closing) return;
        revoking = Promise.resolve(closing).then(async last => {
          if (last.refresh) await manager.revoke(last.refresh, signal);
        });
      }
      try { await until(revoking, signal); }
      catch { throw new GatewayOAuthError("revocation"); }
    },
    fetch: transport,
    async request(input: Input<"request">) { return api.request(await bind(input)); },
    async inventory(input: Input<"inventory">) {
      const options = inventoryFilter(input);
      return api.inventory(await bind({ ...options, signal: AbortSignal.any([options.signal, lifetime.signal]) }));
    },
    async reviewInventory(input: GatewayInventoryReviewInput) {
      if (!current || lifetime.signal.aborted) throw new GatewayOAuthError("closed");
      const identity = { issuer: o.issuer, url: o.url, clientId, organization: current.organization, subject: current.subject };
      const signal = AbortSignal.any([input.signal, lifetime.signal]);
      return compareInventory({ ...input, signal }, identity, async query => api.inventory(await bind(query)));
    },
    async search(input: Input<"search">) { return api.search(await bind(input)); },
    async checkReads(input: Input<"checkReads">) {
      return api.checkReads(await bind({ signal: input.signal, names: snapshotReadNames(input.names) }));
    },
    async checkReadBudget(input: Input<"checkReadBudget">) {
      return api.checkReadBudget(await bind({ signal: input.signal, names: snapshotReadNames(input.names) }));
    },
    async prepareReads(input: Input<"prepareReads">) {
      return api.prepareReads(await bind({ signal: input.signal, names: snapshotReadNames(input.names) }));
    },
    async prepareReadList(input: Input<"prepareReadList"> & { principal: "person" }) {
      const { signal, principal, list } = input;
      if (principal !== "person") throw new TypeError("Use a personal read list for OAuth");
      return plans.remember(await inspectReadList({ signal, principal, list }, async names => api.prepareReads(await bind({ signal, names }))));
    },
    async prepareTicketList(input: Input<"prepareTicketList"> & { principal: "person" }) {
      const { signal, principal, list } = input;
      if (principal !== "person") throw new TypeError("Use a personal read list for OAuth");
      return plans.remember(await inspectReadList({ signal, principal, list }, async names =>
        api.checkReadBudget(await bind({ signal, names })), true));
    },
    async checkTicketPlan(input: Input<"checkTicketPlan">) {
      return api.checkTicketPlan(await bind({ signal: input.signal, names: snapshotTicketNames(input.names) }));
    },
    async prepareTicketPlan(input: Input<"prepareTicketPlan"> & { principal: "person" }) {
      const { signal, principal, list } = input;
      if (principal !== "person") throw new TypeError("Use a personal read list for OAuth");
      return plans.remember(await inspectTicketPlan({ signal, principal, list }, async names =>
        api.checkTicketPlan(await bind({ signal, names }))));
    },
    async checkWorkflow(input: Input<"checkWorkflow">) {
      const { signal } = input;
      return verifyWorkflow(o.url, input, async names => api.checkReads(await bind({ signal, names })));
    },
    async prepareWorkflow(input: Input<"prepareWorkflow">) {
      const { signal } = input;
      return verifyWorkflow(o.url, input, async names => api.prepareReads(await bind({ signal, names })));
    },
    async readMany(input: Input<"readMany">) { return api.readMany(await bind(snapshotReads(input, false))); },
    async readPrepared(input: Input<"readPrepared">) { return api.readPrepared(await bind(snapshotReads(input, true))); },
    async readGroup(input: Input<"readGroup">) { return api.readGroup(await bind(snapshotReadGroup(input))); },
    discardChange: changes.discard,
    discardApproval: changes.discardApproval,
    inspectApproval(input: Input<"inspectApproval">) { return changes.inspectApproval(input); },
    resumeChange(input: Input<"resumeChange">) { return changes.resumeChange(input); },
    reviewChange(input: Input<"reviewChange">) { return changes.review(input); },
    submitChange(input: Input<"submitChange">) { return changes.submit(input); },
    reviewReadPlan: plans.reviewReadPlan,
    runReadPlan(input: Input<"runReadPlan">) {
      return plans.run(input, async args => api.readGroup(await bind(args)), lifetime.signal);
    },
    async readGuide(input: Input<"readGuide">) { return api.readGuide(await bind(input)); },
    async inspectOperation(input: Input<"inspectOperation">) { return api.inspectOperation(await bind(input)); },
    async *pages(signal: AbortSignal) { yield* api.pages(await token(signal), signal); },
    async approval(handle: string, signal: AbortSignal) {
      const access = await token(signal);
      const req = await proofs.approval(access, handle);
      return send(req.url, { method: "GET", headers: { authorization: "DPoP " + access, dpop: req.proof }, signal });
    },
  });
}
export type GatewayOAuthSession = ReturnType<typeof session>;

/** A public, proof-bound OAuth client for one Admetos workspace.
 * Credentials stay in memory. A host owns callback delivery and consent.
 * No background timer, persistent session, automatic re-login or RPC retry. */
export async function connectGatewayOAuth(options: GatewayOAuthOptions): Promise<GatewayOAuthSession> {
  let stage: Stage = "configuration";
  try {
    const { clientId, authorize, expected, keys: existing, requireTickets } = options;
    check(requireTickets === undefined || requireTickets === true);
    check(typeof authorize === "function" && (clientId === undefined || publicId(clientId)));
    check(!expected || (publicId(expected.organizationId) && publicId(expected.subject)));
    const o = { ...configuration(options), authorize, expected: expected && { ...expected } };
    o.signal.throwIfAborted();
    stage = "discovery";
    const as = await discover(o);
    const keys = existing ?? await generateGatewayProofKey();
    const proofs = await createGatewayProofs({ issuer: o.issuer, url: o.url, keys });
    stage = "registration";
    const id = clientId ?? await register(o);
    const manager = issuer(o, as, id, keys, proofs.thumbprint);
    stage = "authorization";
    const signedIn = await manager.signIn(value => { stage = value; });
    // Evaluate only a verified response. An ordinary sign-in or a fixed
    // read list cannot substitute for the one-time issuer lineage.
    // Rotation independently requires the entire original grant id.
    if (requireTickets && mcpGrantKind(signedIn.grant) !== "tickets") {
      if (signedIn.refresh) {
        stage = "revocation";
        await manager.revoke(signedIn.refresh, AbortSignal.timeout(TIMEOUT));
      }
      stage = "tickets";
      throw new GatewayOAuthError(stage);
    }
    o.signal.throwIfAborted();
    return session(o, id, manager, proofs, signedIn);
  } catch {
    throw new GatewayOAuthError(options.signal?.aborted ? "cancelled" : stage);
  }
}
