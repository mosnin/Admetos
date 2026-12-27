import { describe, expect, it } from "vitest";
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from "jose";
import { MCP_ORIGIN, MCP_AUDIENCE, mcpGatewayAudience } from "@admetos/contracts";
import { admetosVerifier } from "@admetos/sdk/auth";
import { createGatewayClient, createGatewayProofs } from "@admetos/sdk/mcp-client";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import drive from "../../apps/drive/admetos.app.json";
import { gatewayRequest } from "@admetos/accounts/src/mcp-gateway-binding.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import type { ProofStore } from "@admetos/mcp/src/proofs.js";
import { oauthHost } from "../workerd/oauth.js";

const url = MCP_ORIGIN + "/acme";
const client = { name: "Bound host", version: "1" };

async function fixture() {
  const env = await setup({ publicRecheck: "compare" });
  const workspace = await org(env, "acme");
  const service = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const proofs = await createGatewayProofs({ issuer: ISSUER, url });
  const host = await oauthHost({
    async send(name, url, init) {
      expect(name).toBe("accounts");
      return env.app.request(url, init);
    },
  }, workspace.owner.browser, "acme", proofs);
  const jwks = createLocalJWKSet((await env.auth.api.getJwks()) as unknown as JSONWebKeySet);
  const verified = gatewayTokenVerifier({ issuer: ISSUER, jwks });
  let lookups = 0;
  const accounts = httpAccounts({
    issuer: ISSUER, clientId: service.clientId, clientSecret: service.clientSecret!,
    privateSubjects: true, requireAccessVersion: true,
    fetch: async (input, init) => {
      const req = new Request(input, init);
      expect(req.headers.has("dpop")).toBe(false);
      if (new URL(req.url).pathname === "/mcp/apps") lookups++;
      return gatewayRequest(req, ISSUER, async () => env.app.request(req));
    },
  });
  const seen = new Set<string>();
  const store: ProofStore = { reserve({ key }) {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  } };
  const make = (available?: ProofStore) => createGateway({
    origin: MCP_ORIGIN, issuer: ISSUER, verify: verified, accounts, proofs: available,
    fetch: async () => { throw new Error("No public requests"); }, resolve: async () => [], log: () => {},
  });
  const app = make(store);
  function raw(proof?: string, options: { address?: string; scheme?: string; token?: string } = {}) {
    return new Request(options.address ?? url, {
      method: "POST", headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        authorization: (options.scheme ?? "DPoP") + " " + (options.token ?? host.current),
        ...(proof !== undefined ? { DPoP: proof } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "admetos_search", arguments: {} } }),
    });
  }
  return { host, proofs, env, app, accounts, workspace, verified, raw, make, jwks, store, lookups: () => lookups };
}

describe("proof-bound OAuth through the private gateway", () => {
  it("registers, signs in, rotates, withdraws, reconnects and verifies a fresh proof per call", async () => {
    const { host, proofs, app, env, lookups } = await fixture();
    const token = host.current;
    expect(decodeJwt(token).aud).toEqual(["urn:admetos:mcp", ISSUER + "/oauth2/userinfo"]);
    expect(decodeJwt(token).cnf).toEqual({ jkt: proofs.thumbprint });
    const metadata = await app.fetch(new Request(MCP_ORIGIN + "/.well-known/oauth-protected-resource/acme"));
    expect(await metadata.json()).toMatchObject({ dpop_signing_alg_values_supported: ["ES256"] });
    const registration = env.sqlite.prepare("select dpopBoundAccessTokens from oauthClient where clientId=?")
      .get(decodeJwt(token).client_id as string);
    expect(registration).toEqual({ dpopBoundAccessTokens: 1 });
    const sdk = createGatewayClient({ url, client, proofs, fetch: async (input, init) => app.fetch(new Request(input, init)) });
    const signal = AbortSignal.timeout(5000);
    for (let id = 1; id <= 2; id++) {
      const reply = await sdk.request({ token, signal, id, method: "tools/call", params: { name: "admetos_search", arguments: {} } });
      expect(reply.status).toBe(200);
      expect(reply.error).toBeUndefined();
      expect(reply.result?.isError).not.toBe(true);
    }
    expect(lookups()).toBe(2);
  }, 30_000);

  it("binds a proof to one method, URI, access token and use across gateway instances", async () => {
    const { host, proofs, app, raw, make, store, lookups } = await fixture();
    const proof = () => proofs.resourceProof(host.current);
    const shared = await proof();
    const handle = "apr_" + "k".repeat(26);
    const get = await proofs.approval(host.current, handle);
    const failures = [
      raw(), raw(shared, { scheme: "Bearer" }), raw(undefined, { scheme: "Bearer" }),
      raw(get.proof), raw(shared, { address: url + "/all" }), raw(shared, { address: url + "/" }),
      raw(shared, { address: "https://other.example.org/acme" }), raw(shared, { token: host.previous[0]! }),
      raw(await proofs.tokenProof()),
    ];
    for (const req of failures) {
      const res = await app.fetch(req);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toContain("no-store");
      if (req.headers.get("authorization")!.startsWith("DPoP ")) expect(res.headers.get("www-authenticate")).toContain("DPoP ");
    }
    expect(lookups()).toBe(0);
    const pair = await Promise.all([app.fetch(raw(shared)), make(store).fetch(raw(shared))]);
    expect(pair.map(p => p.status).sort()).toEqual([200, 401]);
    expect(lookups()).toBe(1);
    // RFC 9449 leaves the query and fragment out of htu.
    expect((await app.fetch(raw(await proof(), { address: url + "?test=1" }))).status).toBe(200);
    const status = () => app.fetch(new Request(get.url, { headers: {
      authorization: "DPoP " + host.current, dpop: get.proof,
    } }));
    expect((await status()).status).toBe(404);
    expect((await status()).status).toBe(401);
    const offline = make({ reserve: () => { throw new Error("test store is offline"); } });
    const unavailable = await offline.fetch(raw(await proof()));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "temporarily_unavailable" });
    expect((await make().fetch(raw(await proof()))).status).toBe(401);
    expect(lookups()).toBe(2);
  }, 30_000);

  it("refuses a proof-bound token on public bearer routes and isolates delegated requests", async () => {
    const { host, verified, env, jwks } = await fixture();
    const token = host.current;
    await expect(verified(token)).rejects.toThrow();
    await expect(admetosVerifier({ issuer: ISSUER, audience: MCP_AUDIENCE, jwks }).verifyAccessToken(token))
      .rejects.toThrow(/sender-bound/);
    const get = (scheme: string) => new Request(ISSUER + "/mcp/apps?access=1", { headers: {
      authorization: scheme + " " + token,
    } });
    for (const scheme of ["Bearer", "DPoP", "Admetos-Subject"]) {
      expect((await env.app.request(get(scheme))).status).toBe(401);
    }
    const privateGet = get("Admetos-Subject");
    const [internal, external] = await Promise.all([
      gatewayRequest(privateGet, ISSUER, async () => {
        await Promise.resolve();
        return env.app.request(privateGet);
      }),
      env.app.request(get("Admetos-Subject")),
    ]);
    expect(internal.status).toBe(200);
    expect(external.status).toBe(401);
    for (const req of [get("Bearer"), new Request(ISSUER + "/consent"), new Request(ISSUER + "/mcp-permissions"),
      new Request("https://other.example.org/mcp/apps", { headers: privateGet.headers })]) {
      const denied = await gatewayRequest(req, ISSUER, async () => { throw new Error("unexpected dispatch"); });
      expect(denied.status).toBe(404);
    }
  }, 30_000);

  it("applies proof requirements to both established and new connections and records the policy", async () => {
    const { env, workspace, accounts, host } = await fixture();
    const { sqlite } = env;
    const { browser } = workspace.owner;
    const { id } = workspace;
    await register(env, drive);
    await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: drive.id }, { headers: env.operator });
    const other = async () => oauthHost({
      async send(_name, address, init) { return env.app.request(address, init); },
    }, workspace.member.browser, "acme");
    const bearer = (await other()).current;
    const read = async (token: string) => (await accounts.catalog(token, AbortSignal.timeout(5000), "drive", { id, slug: "acme" }))
      .flatMap(a => a.tools?.map(t => t.name) ?? []);
    const change = (v: Record<string, string>) => browser.fetch("/mcp-clients", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ org: "acme", action: "settings", revision: "0", list: "connected", intent: "preview",
        oauth: "all", keys: "on", specialists: "on", agents: "on", ...v }).toString(),
    });
    const confirmation = (html: string) => /name="confirmation" value="([^"]+)"/.exec(html)![1]!;
    for (const token of [bearer, host.current]) expect(await read(token)).toContain("list_files");
    const before = await (await change({ dpop: "on" })).text();
    expect(before).toContain("1 of 2 connected public OAuth registrations");
    const third = (await other()).current;
    expect((await change({ dpop: "on", intent: "save", confirmation: confirmation(before) })).status).toBe(409);
    expect(await read(third)).toContain("list_files");
    const preview = await (await change({ dpop: "on" })).text();
    expect(preview).toContain("2 of 3 connected public OAuth registrations");
    const enable = { intent: "save", confirmation: confirmation(preview) };
    expect((await change({ ...enable, dpop: "off" })).status).toBe(409);
    expect((await change({ ...enable, dpop: "on" })).status).toBe(200);
    expect(await read(host.current)).toContain("list_files");
    for (const token of [bearer, third]) expect(await read(token)).toEqual([]);
    expect((await change({ revision: "1" })).status).toBe(400);
    const opts = { revision: "1", dpop: "off" };
    const restore = await (await change(opts)).text();
    expect(restore).toContain("Removing this requirement");
    expect((await change({ ...opts, intent: "save", confirmation: confirmation(restore) })).status).toBe(200);
    expect(await read(bearer)).toContain("list_files");
    const events = sqlite.prepare("select detail from auditLog where action='mcp_clients.changed' order by seq").all() as { detail: string }[];
    expect(events.map(e => JSON.parse(e.detail).dpop)).toEqual([1, 0]);
    // Registration upgrade always invalidates an old unbound token,
    // independent of the workspace setting.
    sqlite.prepare("update oauthClient set dpopBoundAccessTokens=1 where clientId=?").run(decodeJwt(bearer).client_id as string);
    await expect(read(bearer)).rejects.toThrow(/refused the catalog/i);
    expect(await read(host.current)).toContain("list_files");
  }, 30_000);

  it("allows the exact MCP audience and its optional UserInfo companion only", () => {
    const userinfo = ISSUER + "/oauth2/userinfo";
    for (const value of [MCP_AUDIENCE, [MCP_AUDIENCE], [MCP_AUDIENCE, userinfo], [userinfo, MCP_AUDIENCE]]) {
      expect(mcpGatewayAudience(value, ISSUER)).toBe(true);
    }
    for (const value of [undefined, [], userinfo, [MCP_AUDIENCE, MCP_AUDIENCE], [MCP_AUDIENCE, userinfo + "/"],
      [MCP_AUDIENCE, "urn:admetos:app:drive"], [userinfo, MCP_AUDIENCE, "urn:admetos:mcp:graph"]]) {
      expect(mcpGatewayAudience(value, ISSUER)).toBe(false);
    }
  });
});
