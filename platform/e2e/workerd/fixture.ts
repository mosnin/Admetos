import { issueFixedReads } from "../test/mcp-fixed-read-fixture.js";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { ApprovalOpen, ApprovalOutcome, POLICY_AUDIENCE, POLICY_SCOPE } from "@admetos/contracts";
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
  async function authenticate(token: string) {
    const { payload } = await jwtVerify(token, jwks, { issuer: ISSUER, audience: POLICY_AUDIENCE });
    if (payload.scope !== POLICY_SCOPE || payload.client_id !== client.clientId) throw Error("Wrong local policy caller");
  }
  let available = true;
  const stack = await start({
    ...(mode && { privatePolicy: { keys: JSON.stringify(keys), controlled: mode === "controlled" } }),
    bundles, compare, rehearsal, recordWorkers, ownerWorkers, sqlite: env.sqlite, issuer: { BETTER_AUTH_SECRET: env.config.BETTER_AUTH_SECRET },
    gateway: { MCP_CLIENT_ID: client.clientId, MCP_CLIENT_SECRET: client.clientSecret! },
    async approval(token, action) {
      await authenticate(token);
      if (!available) return new Response(null, { status: 503 });
      if (action.type === "open") return Response.json(await approvals.open(ApprovalOpen.parse(action.request)), { status: 201 });
      if (action.type === "report") {
        await approvals.report(action.org, action.handle, ApprovalOutcome.parse(action.request));
        return new Response(null, { status: 204 });
      }
      const state = await approvals.state(action.org, action.handle);
      return state ? Response.json(state) : new Response(null, { status: 404 });
    },
    async decide(token, request) {
      await authenticate(token);
      return available ? policy.decide(request, AbortSignal.timeout(1000)) : undefined;
    },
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
