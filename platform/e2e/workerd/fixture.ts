import { issueFixedReads } from "../test/mcp-fixed-read-fixture.js";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { POLICY_AUDIENCE, POLICY_SCOPE } from "@admetos/contracts";
import type { Browser, Env } from "@admetos/accounts/test/helpers.js";
import type { RegisteredApp } from "@admetos/accounts/src/clients.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { start } from "./stack.mjs";

/** Real Worker code and ephemeral Accounts credentials. The policy floor
 * replaces the separately operated service and still verifies its caller. */
export async function fixture(bundles: string, env: Env, client: RegisteredApp, compare?: "keys" | "public" | "resolution", rehearsal?: string) {
  const ISSUER = env.config.ISSUER;
  const jwks = createLocalJWKSet(await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet);
  const policy = memoryPolicy();
  let available = true;
  const stack = await start({
    bundles, compare, rehearsal, sqlite: env.sqlite, issuer: { BETTER_AUTH_SECRET: env.config.BETTER_AUTH_SECRET },
    gateway: { MCP_CLIENT_ID: client.clientId, MCP_CLIENT_SECRET: client.clientSecret! },
    async decide(token, request) {
      const { payload } = await jwtVerify(token, jwks, { issuer: ISSUER, audience: POLICY_AUDIENCE });
      if (payload.scope !== POLICY_SCOPE || payload.client_id !== client.clientId) throw Error("Wrong local policy caller");
      return available ? policy.decide(request, AbortSignal.timeout(1000)) : undefined;
    },
  });
  async function submit(browser: Browser, path: "/mcp-keys" | "/mcp-keys/reads" | "/mcp-clients" | "/mcp-permissions" | "/mcp-permissions/receipt" | "/mcp-safety", form: URLSearchParams) {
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
  function fixedRead(browser: Browser, org: string, readList: string, readGrantLimit?: number, readInputs?: string) {
    return issueFixedReads(org, readList, (path, form) => submit(browser, path, form), readGrantLimit, readInputs);
  }
  return { ...stack, policy, issue, fixedRead, submit, setPolicyAvailable(value: boolean) { available = value; } };
}
