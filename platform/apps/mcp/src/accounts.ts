import { base64url, decodeJwt, type JWTPayload } from "jose";
import {
  ACCESS_TOKEN_TYPE, AccessTokenClaims, MCP_GRAPH_AUDIENCE, mcpGraphAuthority, EXCHANGED_TOKEN_TTL_SECONDS, MCP_ACCESS_KEY_GRANT, MCP_ACCESS_VERSION,
  MCP_CALL_TTL_SECONDS, MCP_ACCESS_KEY_CLIENT, MCP_AGENT_READ_AUDIENCE, MCP_DISCOVERY_RESOURCE, MCP_DISCOVERY_TYPE, MCP_DISCOVERY_WIDTH,
  MCP_DIRECTORY_SELECTION_VERSION, MCP_CATALOG_PAGE_BYTES, McpDirectorySelection, mcpGrantTicketNonce,
  MCP_BUDGET_REQUEST_BYTES, McpReadBudgetRequest, McpReadBudgetReply, mcpDigest, mcpReadTargets,
  McpTicketPlanRequest, McpTicketPlanReply, type McpBudgetRequest,
  McpDiscoveryEnvelope, McpDiscoveryRequest, TOKEN_EXCHANGE_GRANT, canonicalJson, mcpListRequest,
  currentMcpProduct, mcpExchangeTools, mcpIssuedPermit, mcpListSelectionSize, type McpExchangePermit, type PolicyEffect,
} from "@admetos/contracts";
import { appAudience, exchangeToken, TokenRequestError } from "@admetos/sdk/auth";
import { privateGroupGrants } from "./group-grants.js";
import { privateReadResolution } from "./read-resolution.js";
import { ONLY_READS } from "./catalog.js";
import type { CheckListing } from "./definitions.js";
import { MCP_DIRECTORY_ACCEPT, MCP_DIRECTORY_TYPE, parseJson, readJson, readMcpDirectory, record } from "@admetos/sdk/mcp-wire";
import { decodeDirectory, type PageRequest } from "./issuer-directory.js";
import type { Accounts, CatalogApp, CatalogWorkspace, ProductToken } from "./gateway.js";

/**
 * Accounts over HTTP. The caller's gateway token goes only here, to its
 * issuer: as the subject of a private directory lookup (or unbound
 * bearer in standalone development), and as the RFC 8693 subject token,
 * with the gateway's own client credentials, of each exchange.
 */
export function httpAccounts(opts: {
  groupService?: (id: string) => string | undefined;
  readService?: (id: string) => string | undefined;
  directoryEncoding?: "json" | "compact";
  privateSubjects?: boolean; batchDiscovery?: boolean; requireAccessVersion?: boolean; checkListing?: CheckListing;
  issuer: string; clientId: string; clientSecret: string; fetch?: typeof fetch;
}): Accounts {
  if (opts.privateSubjects && !opts.fetch) throw new Error("Delegated subjects require the private issuer binding");
  if (opts.groupService && (!opts.privateSubjects || !opts.requireAccessVersion || !opts.checkListing)) {
    throw new Error("Grouped read issuance needs reviewed routes and the delegated issuer");
  }
  if (opts.readService && (!opts.privateSubjects || !opts.requireAccessVersion || !opts.checkListing || opts.batchDiscovery === false)) {
    throw new Error("Private read resolution needs reviewed listings and the delegated issuer");
  }
  const compact = opts.directoryEncoding === "compact";
  if ((opts.directoryEncoding !== undefined && !compact && opts.directoryEncoding !== "json") ||
      (compact && (!opts.privateSubjects || !opts.requireAccessVersion))) {
    throw new Error("Compact directories require the private versioned issuer binding");
  }
  const accept = compact ? MCP_DIRECTORY_ACCEPT : "application/json";
  async function directoryReply(res: Response, signal: AbortSignal, limit: number) {
    const type = res.headers.get("content-type");
    if (type === MCP_DIRECTORY_TYPE && compact) {
      const { body } = await readMcpDirectory(res, signal);
      return { body, packed: true };
    }
    if (type === MCP_DIRECTORY_TYPE || (compact && !/^application\/json(?:;\s*charset=utf-8)?$/i.test(type ?? ""))) {
      void res.body?.cancel().catch(() => undefined);
      throw new TokenRequestError("invalid_catalog", "Invalid directory encoding");
    }
    return { body: await readJson(res, limit, signal), packed: false };
  }
  const doFetch = opts.fetch ?? fetch;
  const scheme = opts.privateSubjects ? "Admetos-Subject" : "Bearer";
  const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
  const basic = () => `Basic ${btoa(`${enc(opts.clientId)}:${enc(opts.clientSecret)}`)}`;
  async function directory(callerToken: string, signal: AbortSignal, workspace: CatalogWorkspace, only?: string, page?: PageRequest, targets?: readonly string[]) {
    const query = new URLSearchParams({ access: String(MCP_ACCESS_VERSION) });
    if (only !== undefined) query.set("app", only);
    if (targets) {
      query.set("selection", String(MCP_DIRECTORY_SELECTION_VERSION));
      for (const id of targets) query.append("app", id);
    }
    if (page) {
      query.set("page", "1");
      if (page.after) query.set("after", page.after);
      if (page.view) query.set("view", page.view);
    }
    const res = await doFetch(`${opts.issuer}/mcp/apps?${query}`, {
      headers: { authorization: `${scheme} ${callerToken}`, accept: page?.view === "browse" ? "application/json" : accept, "cache-control": "no-store" },
      redirect: "manual", signal,
    });
    if (!res.ok) throw new TokenRequestError(res.status === 401 ? "invalid_token" : `http_${res.status}`, "Accounts refused the catalog");
    const { body, packed } = await directoryReply(res, signal, targets ? MCP_CATALOG_PAGE_BYTES : 4 * 1024 * 1024);
    // A successful response is still unusable if it belongs to a different
    // workspace. Check even compact views and empty pages before decoding.
    if (opts.requireAccessVersion && (!workspace?.id || !workspace.slug || !record(body) || !record(body.org) ||
        body.org.id !== workspace.id || body.org.slug !== workspace.slug)) {
      throw new TokenRequestError("invalid_catalog", "Invalid directory workspace");
    }
    if (record(body) && body.check !== undefined) throw invalidBinding();
    const decoded = decodeDirectory(body, !!opts.requireAccessVersion, page, targets, undefined, packed);
    if (packed && only !== undefined && decoded.apps.some(app => app.id !== only)) throw invalidBinding();
    return decoded;
  }
  /** Keep approved names and ticket state out of URLs and ordinary
   * catalog responses. No fallback on missing support or stale replies. */
  const budgetSelection = async (token: string, signal: AbortSignal, request: McpBudgetRequest) => {
    const targets = [...mcpReadTargets(request.reads).keys()].sort();
    const message = canonicalJson(request);
    if (new TextEncoder().encode(message).length > MCP_BUDGET_REQUEST_BYTES) throw invalidBinding();
    const [digest, res] = await Promise.all([mcpDigest(request), doFetch(`${opts.issuer}/mcp/apps`, {
      method: "POST", redirect: "manual", signal, body: message,
      headers: { authorization: `${scheme} ${token}`, "cache-control": "no-store", "content-type": "application/json", accept },
    })]);
    if (!res.ok) throw new TokenRequestError(res.status === 401 ? "invalid_token" : `http_${res.status}`, "Accounts refused the read budget");
    const { body, packed } = await directoryReply(res, signal, MCP_CATALOG_PAGE_BYTES);
    if (!record(body) || !record(body.org) || body.org.id !== request.org.id || body.org.slug !== request.org.slug) throw invalidBinding();
    return { body, targets, digest, packed };
  };
  const catalogBudget: NonNullable<Accounts["catalogBudget"]> = async (token, signal, workspace, reads) => {
    const { body, digest, targets, packed } = await budgetSelection(token, signal, McpReadBudgetRequest.parse({
      v: 1, nonce: crypto.randomUUID(), accessVersion: MCP_ACCESS_VERSION, reads,
      org: { id: workspace.id, slug: workspace.slug },
    }));
    const check = McpReadBudgetReply.safeParse(body.check);
    if (!check.success || check.data.request !== digest) throw invalidBinding();
    const { apps } = decodeDirectory(body, true, undefined, targets, undefined, packed);
    return { apps, budget: check.data.budget };
  };
  const catalogTicketPlan: NonNullable<Accounts["catalogTicketPlan"]> = async (token, signal, workspace, reads) => {
    const { body, digest, targets, packed } = await budgetSelection(token, signal, McpTicketPlanRequest.parse({
      v: 2, nonce: crypto.randomUUID(), accessVersion: MCP_ACCESS_VERSION, reads,
      org: { id: workspace.id, slug: workspace.slug },
    }));
    const check = McpTicketPlanReply.safeParse(body.check);
    if (!check.success || check.data.request !== digest) throw invalidBinding();
    const { apps } = decodeDirectory(body, true, undefined, targets, "ticket-plan", packed);
    return { apps, plan: check.data.plan };
  };
  async function exchange(callerToken: string, appId: string, signal: AbortSignal, permit?: McpExchangePermit, product?: CatalogApp) {
    if (!opts.privateSubjects && (product?.inputLimits || (permit && ("approval" in permit || "selection" in permit)))) throw invalidBinding();
    const issued = await exchangeToken({
      issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret,
      subjectToken: callerToken, appId, permit, fetch: doFetch, signal,
    });
    if (permit) {
      if (issued.issued_token_type !== ACCESS_TOKEN_TYPE || issued.token_type !== "Bearer") throw invalidBinding();
      await verifyBinding(issued, appId, permit, decodeJwt(callerToken), product);
    }
    return issued;
  }
  const invalidBinding = () => new TokenRequestError("invalid_response", "Issuer did not bind this exchange");

  /** Consistency check on a trusted Accounts channel. Never forward a row
   * issued for a different request, connection or scope. The product still
   * independently verifies the signature, full request and current ACL. */
  async function verifyBinding(issued: ProductToken, appId: string, permit: McpExchangePermit, caller: JWTPayload, product?: CatalogApp) {
    const claims = decodeJwt(issued.access_token);
    const now = Math.floor(Date.now() / 1000);
    const max = permit.purpose === "list" ? EXCHANGED_TOKEN_TTL_SECONDS : MCP_CALL_TTL_SECONDS;
    const metered = caller.admetos_metered_read === true;
    const consent = typeof caller.mcpGrant === "string" && mcpGrantTicketNonce(caller.mcpGrant);
    if (claims.admetos_oauth_ticket !== (consent && permit.purpose === "call" ? true : undefined)) throw invalidBinding();
    if (consent && (caller.key || caller.act || caller.agent || caller.app || caller.client_id === MCP_ACCESS_KEY_CLIENT ||
        (permit.purpose !== "list" && (permit.purpose !== "call" || permit.effect !== "read" ||
          !("fixedInput" in permit) || permit.fixedInput?.nonce !== consent)))) throw invalidBinding();
    const run = caller.aud === MCP_AGENT_READ_AUDIENCE && record(caller.admetos_agent_reads)
      ? caller.admetos_agent_reads : undefined;
    const agentInput = !!run?.inputs && permit.purpose === "call";
    const once = agentInput && run?.oncePerTool === true;
    if (run && "oncePerTool" in run && (run.oncePerTool !== true || !run.inputs)) throw invalidBinding();
    if (claims.admetos_agent_input !== (once ? "once" : agentInput ? true : undefined) || "admetos_agent_reads" in claims ||
        (agentInput && (permit.purpose !== "call" || !("fixedInput" in permit) || !permit.fixedInput || permit.effect !== "read"))) throw invalidBinding();
    if ("mcpGrant" in claims || "admetos_key_once" in claims || "admetos_metered_read" in claims || "admetos_read_inputs" in claims) throw invalidBinding();
    if ("admetos_key_once" in caller && (caller.admetos_key_once !== true || !metered || !record(caller.admetos_read_inputs) ||
        (permit.purpose !== "list" && (permit.purpose !== "call" || !("fixedInput" in permit) || !permit.fixedInput)))) throw invalidBinding();
    if ("admetos_metered_read" in caller &&
        (!metered || caller.client_id !== MCP_ACCESS_KEY_CLIENT || !caller.key || caller.act || caller.app || caller.agent ||
          (permit.purpose !== "list" && (permit.purpose !== "call" || permit.effect !== "read")))) throw invalidBinding();
    if (claims.aud !== appAudience(appId) || claims.iss !== opts.issuer || claims.scope !== issued.scope ||
        !caller.sub || claims.sub !== caller.sub || !caller.client_id || claims.client_id !== caller.client_id ||
        !record(claims.org) || !record(caller.org) || claims.org.id !== caller.org.id ||
        claims.org.slug !== caller.org.slug || claims.org.role !== caller.org.role ||
        (caller.org.membershipVersion !== undefined && claims.org.membershipVersion !== caller.org.membershipVersion) ||
        !claims.iat || !claims.exp || !caller.exp || !Number.isSafeInteger(claims.exp) || !Number.isSafeInteger(claims.iat) ||
        claims.exp > caller.exp || claims.exp <= now || claims.iat > now + 5 ||
        ("approval" in permit && (!permit.approval || claims.exp > permit.approval.expiresAt)) ||
        claims.exp <= claims.iat || claims.exp - claims.iat > max || issued.expires_in !== claims.exp - claims.iat ||
        canonicalJson(claims.admetos_mcp) !== canonicalJson(mcpIssuedPermit(permit, metered || once || !!consent))) throw invalidBinding();
    if (permit.purpose !== "list" && claims.admetos_mcp_selection !== undefined) throw invalidBinding();
    if (!product) {
      if (opts.requireAccessVersion || "onlyReads" in permit || "onlyChange" in permit) throw invalidBinding();
      return { exp: claims.exp, claims };
    }
    const tools = mcpExchangeTools(product, permit);
    if (!tools) throw invalidBinding();
    const expected = new Set(tools.length && tools.every(t => t.access)
      ? tools.flatMap(t => t.access!.scopes) : product.scopes);
    const actual = issued.scope.split(" ");
    const owned = new Set(String(caller.scope).split(" "));
    if (product.id !== appId || !actual.length || actual.length !== expected.size ||
        new Set(actual).size !== expected.size ||
        actual.some(s => !s || !expected.has(s) || !product.scopes.includes(s) || !owned.has(s))) throw invalidBinding();
    if (permit.purpose === "list" && currentMcpProduct(product)) {
      try {
        if (opts.checkListing) {
          await opts.checkListing(appId, product.mcp, tools.map(t => t.name), claims.admetos_mcp_selection);
        } else if (("onlyReads" in permit || "onlyChange" in permit) && mcpListSelectionSize(claims.admetos_mcp_selection) !== tools.length) {
          throw invalidBinding();
        }
      } catch { throw invalidBinding(); }
    }
    return { exp: claims.exp, claims };
  }

  async function exchangeDiscovery(callerToken: string, apps: CatalogApp[], signal: AbortSignal) {
    if (!apps.length || apps.length > MCP_DISCOVERY_WIDTH) throw new Error("Invalid discovery wave");
    const tokens = new Map<string, ProductToken>();
    if (apps.length === 1) {
      const app = apps[0]!;
      tokens.set(app.id, await exchange(callerToken, app.id, signal, await mcpListRequest(app, app[ONLY_READS]), app));
      return tokens;
    }
    const batch = McpDiscoveryRequest.parse(await Promise.all(apps.map(async app => ({
      app: app.id, permit: await mcpListRequest(app, app[ONLY_READS]),
    }))));
    const response = await doFetch(`${opts.issuer}/oauth2/token`, {
      method: "POST", signal, redirect: "manual", headers: {
        "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basic(),
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT, subject_token: callerToken, subject_token_type: ACCESS_TOKEN_TYPE,
        resource: MCP_DISCOVERY_RESOURCE, requested_token_type: MCP_DISCOVERY_TYPE, admetos_mcp: JSON.stringify(batch),
      }).toString(),
    });
    const invalid = () => new TokenRequestError("invalid_response", "Discovery exchange unavailable");
    const body = await readJson(response, 192 * 1024, signal);
    if (!response.ok || !record(body) || body.issued_token_type !== MCP_DISCOVERY_TYPE || body.token_type !== "N_A" ||
        typeof body.access_token !== "string" || !/^[A-Za-z0-9_-]+$/.test(body.access_token) ||
        typeof body.expires_in !== "number" || !Number.isSafeInteger(body.expires_in) ||
        body.expires_in < 1 || body.expires_in > EXCHANGED_TOKEN_TTL_SECONDS) throw invalid();
    try {
      const wire = new TextDecoder("utf-8", { fatal: true }).decode(base64url.decode(body.access_token));
      const { entries } = McpDiscoveryEnvelope.parse(parseJson(wire));
      const caller = decodeJwt(callerToken);
      const expires = body.expires_in;
      const checked = await Promise.all(entries.map(async row => {
        const match = batch.find(entry => entry.app === row.app);
        if (!match) throw invalid();
        const issued = { access_token: row.access_token, scope: row.scope, expires_in: expires };
        await verifyBinding(issued, row.app, match.permit, caller, apps.find(a => a.id === row.app));
        return [row.app, issued] as const;
      }));
      for (const [app, issued] of checked) tokens.set(app, issued);
    } catch { throw invalid(); }
    return tokens;
  }

  return {
    ...(opts.privateSubjects && opts.requireAccessVersion ? { privateAgentReads: true as const, catalogBudget, catalogTicketPlan } : {}),
    ...(opts.groupService ? { exchangeGroup: privateGroupGrants({
      issuer: opts.issuer, send: doFetch, basic, service: opts.groupService, verify: verifyBinding,
    }) } : {}),
    ...(opts.readService ? privateReadResolution({
      issuer: opts.issuer, send: doFetch, basic, service: opts.readService, verify: verifyBinding,
    }) : {}),
    ...(opts.requireAccessVersion && opts.batchDiscovery !== false ? { exchangeDiscovery } : {}),
    async accessKeyToken(key, signal) {
      // A person's MCP access key (ADR 0059), traded on every request so every use is checked and audited.
      const res = await doFetch(`${opts.issuer}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: basic() },
        body: new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key }).toString(),
        redirect: "manual",
        signal,
      });
      const json = (await readJson(res, 64 * 1024, signal).catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || typeof json.access_token !== "string") {
        throw new TokenRequestError(typeof json.error === "string" ? json.error : `http_${res.status}`, typeof json.error_description === "string" ? json.error_description : "Accounts refused the access key");
      }
      return { access_token: json.access_token };
    },
    async catalog(callerToken, signal, only, workspace) {
      return (await directory(callerToken, signal, workspace, only)).apps;
    },
    ...(opts.requireAccessVersion ? {
      catalogSet: async (callerToken: string, signal: AbortSignal, ids: readonly string[], workspace: CatalogWorkspace) =>
        (await directory(callerToken, signal, workspace, undefined, undefined, McpDirectorySelection.parse(ids))).apps,
      catalogPage: async (callerToken: string, signal: AbortSignal, after: string | undefined, effect: PolicyEffect | undefined, workspace: CatalogWorkspace) => {
        const { apps, next } = await directory(callerToken, signal, workspace, undefined, { after, view: effect });
        return { apps, next };
      },
      browsePage: async (callerToken: string, signal: AbortSignal, after: string | undefined, workspace: CatalogWorkspace) => {
        const { names, next } = await directory(callerToken, signal, workspace, undefined, { after, view: "browse" });
        return { apps: names, next };
      },
    } : {}),
    async exchange(callerToken, appId, signal, permit, product) {
      if (opts.requireAccessVersion && !permit) throw new TokenRequestError("invalid_request", "Unbound exchange");
      return exchange(callerToken, appId, signal, permit, product);
    },
    async graphToken(callerToken, signal, permit) {
      // Require a purpose-bound response before contacting Events.
      const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, "+");
      const res = await doFetch(`${opts.issuer}/oauth2/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
          authorization: `Basic ${btoa(`${enc(opts.clientId)}:${enc(opts.clientSecret)}`)}`,
        },
        body: new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT, subject_token: callerToken, subject_token_type: ACCESS_TOKEN_TYPE,
          resource: MCP_GRAPH_AUDIENCE, admetos_mcp: JSON.stringify(permit) }).toString(),
        redirect: "manual",
        signal,
      });
      const json = (await readJson(res, 64 * 1024, signal).catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || typeof json.access_token !== "string") {
        throw new TokenRequestError(typeof json.error === "string" ? json.error : `http_${res.status}`, typeof json.error_description === "string" ? json.error_description : "Accounts refused the graph token");
      }
      // This verifies correlation with a response from Accounts. Only the
      // Events verifier authenticates the signature and checks the actual GET.
      try {
        const raw = decodeJwt(json.access_token);
        const claims = AccessTokenClaims.parse(raw);
        const bound = mcpGraphAuthority(claims, raw.admetos_mcp);
        const caller = decodeJwt(callerToken);
        if (!bound || bound.tool !== permit.tool || bound.request !== permit.request || claims.iss !== opts.issuer ||
            !record(caller.org) || claims.org.id !== caller.org.id || claims.org.slug !== caller.org.slug ||
            typeof caller.exp !== "number" || claims.exp > caller.exp || json.scope !== "events:read" ||
            json.issued_token_type !== ACCESS_TOKEN_TYPE || json.token_type !== "Bearer") throw Error();
      } catch {
        throw new TokenRequestError("invalid_token", "Invalid graph exchange");
      }
      return { access_token: json.access_token };
    },
  };
}
