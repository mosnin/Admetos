import { describe, expect, it } from "vitest";
import { MCP_AUDIENCE } from "@admetos/contracts";
import { mintAgentToken } from "@admetos/sdk";
import measured from "../../../docs/sdk/v1/evidence/directory.json";
import { installFirstPartyApp } from "../src/clients.js";
import { listInstallations, uninstall } from "../src/installations.js";
import { mcpCatalog, downstreamScopes, type Subject } from "../src/mcp.js";
import type { Db } from "../src/org.js";
import { setup, org, register, manifest, ISSUER, type Env } from "./helpers.js";

const product = (i: number) => "product-" + String(i).padStart(3, "0");

/** Local input only, with the same web metadata and installation rows as the production readers. */
function install(env: Env, orgId: string, owner: string) {
  const client = env.sqlite.prepare(`INSERT INTO "oauthClient"
    ("id", "clientId", "name", "softwareId", "applicationType", "metadata", "redirectUris", "scopes")
    VALUES (?, ?, ?, ?, 'web', ?, '[]', ?)`);
  const grant = env.sqlite.prepare(`INSERT INTO "appInstallation"
    ("id", "organizationId", "appId", "scopes", "status", "installedBy", "createdAt", "updatedAt", "tools")
    VALUES (?, ?, ?, ?, 'active', ?, 1, 1, ?)`);
  return (position: number) => {
    const id = product(position);
    const scopes = ["context:read", ...(position === 256 ? ["context:write"] : [])];
    const mcpTools = [{ name: "read", effect: "read" }];
    const meta = { appId: id, firstParty: false, agentScopes: scopes, mcpUrl: "https://" + id + ".example.com/mcp", mcpTools };
    client.run("row-" + id, "cl-" + id, id, id, JSON.stringify({ admetos: meta }), JSON.stringify(scopes));
    grant.run("install-" + id, orgId, id, JSON.stringify(scopes), owner, JSON.stringify(mcpTools));
  };
}

function monitor(source: Db) {
  let many = 0, one = 0;
  const db: Db = {
    findOne(request) { one++; return source.findOne(request); },
    findMany(request) { many++; return source.findMany(request); },
  };
  return { db, take() { const work = { many, one }; many = one = 0; return work; } };
}

function accessPlan(env: Env) {
  const plan = (sql: string) => env.sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all() as { detail: string }[];
  return {
    clients: plan(`SELECT * FROM "oauthClient" WHERE "softwareId" = 'sample' AND "applicationType" = 'web' LIMIT 1`).map((r) => r.detail),
    grants: plan(`SELECT * FROM "appInstallation" WHERE "organizationId" = 'sample' AND "appId" = 'sample' LIMIT 1`).map((r) => r.detail),
  };
}

describe("MCP workspace directory", () => {
  it("measures complete and last-product reads at chunk and adapter boundaries", async () => {
    const env = await setup();
    const { owner, id, slug } = await org(env, "directory");
    const { db, take } = monitor((await env.auth.$context).adapter);
    const add = install(env, id, owner.id);
    const caller: Subject = {
      kind: "person", userId: owner.id, clientId: "cl-example", authority: { kind: "consent", id: "con-example" }, org: { id, slug, name: "Directory", role: "owner" },
      scopes: ["context:read", "context:write"], exp: 2_000_000_000,
    };
    const samples = [];
    let count = 0;
    for (const size of [1, 63, 64, 65, 99, 100, 101, 256]) {
      while (count < size) add(++count);
      const apps = await mcpCatalog(db, caller);
      const full = take();
      const target = product(size);
      const single = await mcpCatalog(db, caller, target);
      const direct = take();
      expect(single).toEqual(apps.slice(-1));
      expect(apps.map((entry) => entry.id)).toEqual(Array.from({ length: size }, (_, i) => product(i + 1)));
      expect(single[0]!.mcp).toBe("https://" + target + ".example.com/mcp");
      expect(direct).toEqual({ one: 2, many: 0 });
      samples.push({ size, returned: apps.length, includesLast: apps.some((app) => app.id === target), full, direct });
    }
    expect(samples).toEqual(measured.samples);
    const plans = accessPlan(env);
    expect(plans.clients.join(" ")).toContain("oauthClient_softwareId_applicationType_idx");
    expect(plans.grants.join(" ")).toContain("appInstallation_organizationId_appId_uidx");
    expect((await downstreamScopes(db, caller, product(256))).scopes).toEqual(["context:read", "context:write"]);
    expect(await listInstallations(db, id)).toHaveLength(256);
    expect(await mcpCatalog(db, { ...caller, org: { ...caller.org, id: "org_otherspace" } })).toEqual([]);
    expect(await mcpCatalog(db, { ...caller, org: { ...caller.org, id: "org_otherspace" } }, product(256))).toEqual([]);
    // A disabled registration and a removal must be absent in both views.
    env.sqlite.prepare(`UPDATE "oauthClient" SET "disabled" = 1 WHERE "softwareId" = ?`).run(product(128));
    await uninstall((await env.auth.$context).adapter, { orgId: id, appId: product(64), by: owner.id });
    env.sqlite.prepare(`INSERT INTO "oauthClient"
      ("id", "clientId", "name", "softwareId", "applicationType", "metadata", "redirectUris", "scopes")
      SELECT 'native-row', 'native-client', 'Native', "softwareId", 'native', "metadata", '[]', "scopes"
      FROM "oauthClient" WHERE "softwareId" = ?`).run(product(128));
    const filtered = await mcpCatalog(db, caller);
    expect(filtered).toHaveLength(254);
    for (const n of [1, 63, 64, 65, 127, 128, 129, 256]) {
      const name = product(n);
      expect(await mcpCatalog(db, caller, name)).toEqual(filtered.filter((app) => app.id === name));
    }
    env.sqlite.prepare(`INSERT INTO "oauthClient"
      ("id", "clientId", "name", "softwareId", "applicationType", "metadata", "redirectUris", "scopes")
      SELECT 'second-row', 'second-client', 'Duplicate', "softwareId", 'web', "metadata", '[]', "scopes"
      FROM "oauthClient" WHERE "softwareId" = ?`).run(product(1));
    const duplicates = await mcpCatalog(db, caller);
    expect(duplicates).toHaveLength(filtered.length);
    expect(duplicates.filter((item) => item.id === product(1))).toEqual(await mcpCatalog(db, caller, product(1)));
  }, 30_000);

  it("includes late agent grants and checks the real principal on the targeted directory path", async () => {
    const env = await setup();
    const govern = await register(env, manifest({ id: "govern", firstParty: true,
      scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
    const { id, owner, slug } = await org(env, "wide");
    await installFirstPartyApp(env.auth, env.config, { org: slug, appId: "govern" }, { headers: env.operator });
    const add = install(env, id, owner.id);
    for (let i = 1; i <= 256; i++) add(i);
    async function mint() {
      return mintAgentToken({
        issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!, org: slug,
        agent: { id: "agt_live_mcp12345", name: "Directory reader" }, resource: MCP_AUDIENCE,
        fetch: (url, init) => Promise.resolve(env.app.request(String(url), init)),
      });
    }
    const token = await mint();
    expect(token.scope.split(" ").sort()).toEqual(["context:read", "context:write"]);
    const read = async (query = "") => {
      const res = await env.app.request(ISSUER + "/mcp/apps" + query, { headers: { authorization: "Bearer " + token.access_token } });
      expect(res.status).toBe(200);
      return (await res.json() as { apps: { id: string; scopes: string[] }[] }).apps;
    };
    const all = await read();
    expect(all).toHaveLength(256);
    const last = await read("?app=product-256");
    expect(last).toEqual([all.at(-1)]);
    expect(last[0]!.scopes).toContain("context:write");
    await uninstall((await env.auth.$context).adapter, { orgId: id, appId: product(256), by: owner.id });
    expect(await read("?app=product-256")).toEqual([]);
    expect((await mint()).scope).toBe("context:read");
  }, 30_000);
});
