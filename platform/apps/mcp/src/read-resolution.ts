import { decodeJwt, type JWTPayload } from "jose";
import {
  ACCESS_TOKEN_TYPE, EXCHANGED_TOKEN_TTL_SECONDS, MCP_ACCESS_VERSION,
  MCP_READ_RESOLUTION_RESOURCE, MCP_READ_RESOLUTION_TYPE,
  MCP_READ_RESOLUTION_REQUEST_BYTES, McpResolutionRequest,
  TOKEN_EXCHANGE_GRANT, canonicalJson, mcpDigest, mcpListRequest, resolvedReadNames, type McpExchangePermit,
} from "@admetos/contracts";
import { TokenRequestError } from "@admetos/sdk/auth";
import { decodeMcpReadResolution, decodeMcpTicketResolution, MAX_RESOLUTION_WIRE, readJson, record } from "@admetos/sdk/mcp-wire";
import { ONLY_READS } from "./catalog.js";
import type { Accounts, CatalogApp, ProductToken } from "./gateway.js";

const invalid = () => new TokenRequestError("invalid_response", "Read resolution unavailable");

/** One fresh authority decision. Only a deployment with a reviewed
 * private service for every requested product can use this path. */
export function privateReadResolution(opts: {
  issuer: string;
  send: typeof fetch;
  basic: () => string;
  service: (id: string) => string | undefined;
  verify: (issued: ProductToken, id: string, permit: McpExchangePermit, caller: JWTPayload, product: CatalogApp) => Promise<{ exp: number }>;
}): Required<Pick<Accounts, "resolveReads" | "resolveTicketPlan">> {
  type Args = Parameters<NonNullable<Accounts["resolveReads"]>>;
  async function resolve(callerToken: string, signal: AbortSignal, workspace: Args[2], targets: Args[3], mode?: true | "plan") {
    const routes = new Map<string, string>();
    for (const id of targets.keys()) {
      const url = opts.service(id);
      if (!url) return undefined; // No transfer yet. Use ordinary selected discovery.
      routes.set(id, url);
    }
    signal.throwIfAborted();
    const request = McpResolutionRequest.parse({
      v: mode === "plan" ? 2 : 1, accessVersion: MCP_ACCESS_VERSION, nonce: crypto.randomUUID(),
      org: { id: workspace.id, slug: workspace.slug },
      ...(mode === true && { checkBudget: true }),
      targets: await Promise.all([...routes.keys()].sort().map(async app => ({
        app, reads: [...targets.get(app)!].sort(), destination: await mcpDigest(routes.get(app)!),
      }))),
    });
    const selection = canonicalJson(request);
    if (new TextEncoder().encode(selection).length > MCP_READ_RESOLUTION_REQUEST_BYTES) throw invalid();
    const [digest, response] = await Promise.all([mcpDigest(request), opts.send(`${opts.issuer}/oauth2/token`, {
      method: "POST", signal, redirect: "manual", headers: {
        "content-type": "application/x-www-form-urlencoded", accept: "application/json",
        authorization: opts.basic(), "cache-control": "no-store",
      },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT, subject_token: callerToken, subject_token_type: ACCESS_TOKEN_TYPE,
        resource: MCP_READ_RESOLUTION_RESOURCE, requested_token_type: MCP_READ_RESOLUTION_TYPE, admetos_mcp: selection,
      }).toString(),
    })]);
    const body = await readJson(response, response.ok ? MAX_RESOLUTION_WIRE + 4096 : 16384, signal);
    if (!response.ok) {
      if (response.status === 400 && record(body) && (body.error === "invalid_grant" || body.error === "invalid_token")) {
        throw new TokenRequestError("invalid_token", "Accounts refused the subject");
      }
      if (response.status === 403) throw new TokenRequestError("http_403", "Accounts refused read resolution");
      throw invalid();
    }
    if (!record(body) || body.issued_token_type !== MCP_READ_RESOLUTION_TYPE || body.token_type !== "N_A" ||
        (body.scope !== undefined && body.scope !== "") || typeof body.access_token !== "string" ||
        typeof body.expires_in !== "number" || !Number.isSafeInteger(body.expires_in) ||
        body.expires_in < 1 || body.expires_in > EXCHANGED_TOKEN_TTL_SECONDS) throw invalid();
    try {
      const envelope = request.v === 2 ? decodeMcpTicketResolution(body.access_token) : decodeMcpReadResolution(body.access_token);
      if (envelope.request !== digest || envelope.org.id !== request.org.id || envelope.org.slug !== request.org.slug ||
          (envelope.v === 1 && !!envelope.budget !== (mode === true))) throw invalid();
      const caller = decodeJwt(callerToken);
      const expires = body.expires_in;
      const checked = await Promise.all(envelope.entries.map(async ({ product, scope, access_token }) => {
        const target = request.targets.find(t => t.app === product.id);
        if (!target || product.mcp !== routes.get(product.id)) throw invalid();
        const names = resolvedReadNames(product.tools, target.reads);
        if (!names.length) throw invalid();
        const permit = await mcpListRequest(product, names);
        const issued = { access_token, scope, expires_in: expires };
        const { exp } = await opts.verify(issued, product.id, permit, caller, product);
        return [product.id, { product, names, issued, exp }] as const;
      }));
      signal.throwIfAborted();
      // Keep credentials off directory entries, metadata and cache keys.
      // The gateway can decorate an entry but cannot swap the grant or
      // change the selected names. Release at most once per product.
      const grants = new Map(checked);
      return {
        apps: envelope.entries.map(entry => entry.product),
        ...(envelope.v === 2 ? { plan: envelope.plan } : { budget: envelope.budget }),
        async listing(app: CatalogApp) {
          const row = grants.get(app.id);
          grants.delete(app.id);
          const names = app[ONLY_READS];
          if (!row || !names || names.length !== row.names.length || !row.names.every((n, i) => n === names[i]) ||
              app.mcp !== row.product.mcp || app.protocolVersion !== row.product.protocolVersion ||
              app.scopes !== row.product.scopes || app.tools !== row.product.tools ||
              app.requireChangeReview !== row.product.requireChangeReview || app.changeApproval !== row.product.changeApproval ||
              app.inputLimits !== row.product.inputLimits ||
              row.exp <= Math.floor(Date.now() / 1000)) throw invalid();
          return row.issued;
        },
      };
    } catch { throw invalid(); }
  }
  return {
    resolveReads: resolve,
    async resolveTicketPlan(token, signal, workspace, targets) {
      const row = await resolve(token, signal, workspace, targets, "plan");
      if (!row) return;
      if (!("plan" in row)) throw invalid();
      return row;
    },
  };
}
