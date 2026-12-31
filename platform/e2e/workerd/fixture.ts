import { issueFixedReads } from "../test/mcp-fixed-read-fixture.js";
import { createLocalJWKSet, type JSONWebKeySet } from "jose";
import { createMcpPolicyHandler } from "@admetos/sdk/mcp-policy";
import { ApprovalOpen, ApprovalOutcome, PolicyRequest } from "@admetos/contracts";
import type { Browser, Env } from "@admetos/accounts/test/helpers.js";
import type { RegisteredApp } from "@admetos/accounts/src/clients.js";
import { memoryApprovals } from "@admetos/mcp/src/govern.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { start, type OwnerFixtures } from "./stack.mjs";

/** Real Worker code and ephemeral Accounts credentials. The policy floor
 * replaces the separately operated service and still verifies its caller. */
export async function fixture(bundles: string, env: Env, client: RegisteredApp, compare?: "keys" | "public" | "resolution" | "grants" | "plans" | "bursts" | "menus" | "directory" | "reuse", rehearsal?: string, recordWorkers = false, ownerWorkers: OwnerFixtures = false) {
  const ISSUER = env.config.ISSUER;
  const keys = await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet;
  const jwks = createLocalJWKSet(keys);
  const mode = process.env.MCP_LOCAL_POLICY;
  if (mode && !["controlled", "direct"].includes(mode)) throw Error("Unknown local policy fixture");
  const policy = memoryPolicy(), approvals = memoryApprovals();
  let available = true;
  const serve = createMcpPolicyHandler({
    base: rehearsal ? "https://policy.admetos.invalid" : "https://govern.sh",
    issuer: ISSUER, clientId: client.clientId, jwks, policy, approvals,
  });
  const unavailable = () => new Response(null, { status: 503 });
  // The optional private Worker posts validated synthetic inputs to this
  // test-only observer. It never forwards the service credential.
  async function control(request: Request) {
    if (request.url !== "https://fixture.invalid/control" || request.method !== "POST" ||
        request.headers.has("authorization") || !available) return unavailable();
    const action = await request.json() as { type: string; org: string; handle: string; request: unknown };
    switch (action.type) {
      case "decide":
        return Response.json(await policy.decide(PolicyRequest.parse(action.request), AbortSignal.timeout(1000)));
      case "open":
        return Response.json(await approvals.open(ApprovalOpen.parse(action.request)));
      case "state":
        return Response.json(await approvals.state(action.org, action.handle));
      case "report":
        await approvals.report(action.org, action.handle, ApprovalOutcome.parse(action.request));
        return Response.json(null);
      default:
        return unavailable();
    }
  }
  const stack = await start({
    ...(mode && { privatePolicy: { keys: JSON.stringify(keys), ...(mode === "controlled" && { control }) } }),
    bundles, compare, rehearsal, recordWorkers, ownerWorkers, sqlite: env.sqlite, issuer: { BETTER_AUTH_SECRET: env.config.BETTER_AUTH_SECRET },
    gateway: { MCP_CLIENT_ID: client.clientId, MCP_CLIENT_SECRET: client.clientSecret! },
    async servePolicy(request) { return available ? serve(request) : unavailable(); },
  });
  async function submit(browser: Browser, path: "/mcp-keys" | "/mcp-keys/reads" | "/mcp-clients" | "/mcp-permissions" | "/mcp-permissions/disconnect" | "/mcp-permissions/receipt" | "/mcp-safety" | "/mcp-inputs", form: URLSearchParams) {
    const response = await stack.send("accounts", ISSUER + path, {
      method: "POST", headers: { origin: ISSUER, cookie: browser.cookieHeader(), "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw Error("Local Accounts submission failed " + path + " " + response.status);
    }
    return response.text();
  }
  async function issue(browser: Browser, org: string, scopes: readonly string[]) {
    const form = new URLSearchParams({ name: "Disposable workerd test", org, days: "1", selection: "inherit" });
    for (const scope of scopes) form.append("scope", scope);
    const html = await submit(browser, "/mcp-keys", form);
    const key = /value="(amk_[A-Za-z0-9]+)"/.exec(html)?.[1];
    if (!key) throw new Error("The local principal did not receive an access key");
    return key;
  }
  function fixedRead(browser: Browser, org: string, readList: string, readGrantLimit?: number, readInputs?: string, oncePerTool?: true, issueTogether?: true) {
    return issueFixedReads(org, readList, (path, form) => submit(browser, path, form), readGrantLimit, readInputs, oncePerTool, issueTogether);
  }
  return { ...stack, policy, approvals, issue, fixedRead, submit, setPolicyAvailable(value: boolean) { available = value; } };
}
