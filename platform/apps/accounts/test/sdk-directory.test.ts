import { describe, expect, it } from "vitest";
import control from "../../../docs/sdk/v1/evidence/directory-control.json";
import { mcpCatalog, downstreamScopes, type Subject } from "../src/mcp.js";
import type { Db } from "../src/org.js";
import { setup, org, type Env } from "./helpers.js";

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
      kind: "person", userId: owner.id, clientId: "cl-example", org: { id, slug, name: "Directory", role: "owner" },
      scopes: ["context:read", "context:write"], exp: 2_000_000_000,
    };
    const samples = [];
    let count = 0;
    for (const size of [1, 63, 64, 65, 99, 100, 101, 256]) {
      while (count < size) add(++count);
      const apps = await mcpCatalog(db, caller);
      const full = take();
      const target = product(size);
      const single = await downstreamScopes(db, caller, target);
      const direct = take();
      expect(single.mcpUrl).toBe("https://" + target + ".example.com/mcp");
      expect(direct).toEqual({ one: 2, many: 0 });
      samples.push({ size, returned: apps.length, includesLast: apps.some((app) => app.id === target), full, direct });
    }
    expect({ samples, plans: accessPlan(env) }).toEqual(control);
  }, 30_000);
});
