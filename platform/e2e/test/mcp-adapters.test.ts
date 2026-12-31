import { expect, it } from "vitest";
import { z } from "zod";
import { createReadNetwork } from "./mcp-read-network.js";
import { exerciseMcpServiceWorkspace, exerciseMcpWorkspace } from "./mcp-workspace-fixture.js";
import { MCP_STATELESS_VERSION } from "@admetos/contracts";
import { createMcpReadAdapter, defineMcpLocalRead } from "@admetos/sdk/mcp-local";
import { exerciseMcpReadAdapters, type AdapterFactory } from "./mcp-adapter-fixture.js";

import { exerciseMcpTicketAdapters, type TicketFactory } from "./mcp-ticket-fixture.js";
import type { McpReadRedemptions } from "@admetos/sdk/mcp";

function fixture(n: number, guarded: boolean | "single-use" = false, appId = "adapter" + n,
  scope = appId === "govern" ? "agents:read" : "context:read", url = "https://" + appId + ".example.org/mcp") {
  const tool = n % 2 ? "get_entry" : "entry.get";
  const manifest = {
    manifestVersion: 1, id: appId, name: "Adapter " + n, description: "Test workspace.",
    homepage: new URL(url).origin, publisher: { name: "Example", url: "https://example.org" },
    auth: { scopes: ["openid", scope], redirectUris: [url + "/callback"], backchannelLogoutUri: url + "/logout" },
    mcp: { url, protocolVersion: MCP_STATELESS_VERSION, tools: [{
      name: tool, effect: "read", output: "untrusted", ...(guarded && { readTicket: guarded === true ? "fixed-single-use" : guarded }), access: { principals: ["person"], scopes: [scope] },
    }] },
  };
  return ({ jwks, ...identity }: Parameters<AdapterFactory>[0], redemptions?: McpReadRedemptions) => {
    let active = true, withdraw = false, count = 0;
    const link = { actorId: "actor-" + n, workspaceId: "tenant-" + n, grantId: "link-" + n, revision: "1" };
    const granted = { ...identity, ...link, appId, active: true, role: "owner", tools: [tool] } as const;
    const value = { title: "Visible " + n };
    const read = defineMcpLocalRead({
      name: tool, description: "Read the title of an accessible entry.",
      input: z.strictObject({ id: z.string().max(40) }), output: z.strictObject({ title: z.string().max(80) }),
      authorize(ctx, args) {
        return active && ctx.actorId === link.actorId && ctx.role === "member" && args.id === "visible";
      },
      async query(ctx, args) {
        count++;
        if (withdraw) active = false;
        if (!active || ctx.workspaceId !== link.workspaceId || args.id !== "visible") return null;
        return { source: { ...link, granted: true, tool }, value };
      },
    });
    const adapter = createMcpReadAdapter({ appId, url, reads: [read] });
    return {
      ...adapter.open({ issuer: identity.issuer, jwks, redemptions, manifest, version: "1", lookup: async () => active ? granted : null }),
      arguments: { id: "visible" }, expected: value,
      queries: () => count,
      withdraw() { active = false; },
      withdrawDuringNextRead() { withdraw = true; },
    };
  };
}

it.each([2, 4, 12])("links %i products through Accounts and rechecks staged local withdrawal", async n => {
  const result = await exerciseMcpReadAdapters(Array.from({ length: n }, (_, index) => fixture(index)));
  expect(result).toMatchObject({
    products: n, initialGroups: Math.ceil(n / 3), partial: n - 1, stopped: n - 1,
    delivered: 2 * n, decisions: 3 * n - 1, productLists: 6 * n - 3, revoked: true, approved: false, live: false,
  });
  if (process.env.MCP_LOCAL_AUDIT === "1") console.log("MCP_LOCAL_FLEET " + JSON.stringify(result));
}, 60_000);

it.each([2, 4, 12])("limits %i independently replicated product reads across races and lost commits", async n => {
  const factories: TicketFactory[] = Array.from({ length: n }, (_, i) => fixture(i, true));
  const result = await exerciseMcpTicketAdapters(factories);
  expect(result).toMatchObject({ issued: 3 * n, delivered: n, restartDenials: 3 * n, exhausted: true });
  if (process.env.MCP_LOCAL_AUDIT === "1") console.log("MCP_LOCAL_TICKETS " + JSON.stringify(result));
}, 90_000);

const sweep = process.env.MCP_WORKSPACE_CHECK === "1";
it.each(sweep ? Array.from({ length: 12 }, (_, i) => i + 1) : [1, 12])("checks %i additional products with all eight built-in services in a single workspace", async n => {
  const incoming = Array.from({ length: n }, (_, i) => fixture(i, true, i ? "adapter" + i : "govern"));
  const result = await exerciseMcpWorkspace(incoming);
  const mixed = Math.max(Math.ceil(n / 2), Math.ceil((n + 3) / 3));
  const keys = Math.ceil(mixed / 3);
  const debits = n + Math.max(3, mixed) + 2;
  expect(result).toMatchObject({
    products: 8 + n, added: n, withdrawn: 1, live: false, approved: false, groups: mixed + 3,
    debits, exhausted: keys + 1, aliases: Math.ceil(n / 2), decisions: debits + 5, delivered: debits + 4,
    stopped: 1, revoked: 1, hidden: 2 * (n + 1) + 3 * keys,
  });
  if (sweep) console.log("MCP_WORKSPACE " + JSON.stringify(result));
}, 90_000);

it.each(["credential", "token"] as const)("never lends a ticketed listing to a later %s check, even in flight", async mode => {
  const network = await createReadNetwork();
  let release!: () => void, arrived!: () => void;
  const resume = new Promise<void>(done => { release = done; });
  const waiting = new Promise<void>(done => { arrived = done; });
  try {
    const fixed = mode === "credential";
    const product = fixture(1, fixed ? true : "single-use")(network.identity, {
      async redeem() { throw Error("Discovery cannot spend a ticket"); },
    });
    let attempts = 0;
    await network.add(product.catalog, {
      async fetch(req) {
        const response = await product.fetch(req);
        if (++attempts === 1) { arrived(); await resume; }
        return response;
      },
    });
    const name = "adapter1_get_entry";
    const key = await network.issue([{ name, scopes: ["context:read"] }], {
      readGrantLimit: "2", ...(fixed && { readInputs: JSON.stringify({ [name]: product.arguments }) }),
    });
    const api = key.replica(mode);
    const check = () => api.prepareReads({ ...key.auth(), names: [name] });
    const earlier = check();
    try {
      await Promise.race([waiting, earlier.then(() => { throw Error("Expected the first lookup to reach the service"); })]);
      product.withdraw();
      const now = await check();
      expect(now).toMatchObject({ complete: false, reads: [{ name, state: "unavailable" }] });
      expect(attempts).toBe(2);
    } finally {
      release();
      expect((await earlier).complete).toBe(true);
    }
    expect((await check()).complete).toBe(false);
    expect(attempts).toBe(3);
    expect(network.calls).toEqual([]);
    expect(key.used()).toBe(0);
    expect(key.policy.requests).toEqual([]);
  } finally { release(); network.close(); }
}, 30_000);

it("refuses incomplete, duplicate and oversized workspace proposals before querying a service", async () => {
  let started = 0, ended = 0, served = 0;
  const wrap = (create: TicketFactory): TicketFactory => async (identity, ledger) => {
    const instance = await create(identity, ledger);
    started++;
    return { ...instance,
      async fetch(req) { served++; return instance.fetch(req); },
      async dispose() { ended++; await instance.dispose?.(); },
    };
  };
  const run = (...services: TicketFactory[]) => exerciseMcpWorkspace(services.map(wrap));
  const first = fixture(1, true);
  await expect(run()).rejects.toThrow(/1–12/);
  await expect(run(...Array<TicketFactory>(13).fill(first))).rejects.toThrow(/1–12/);
  expect(started).toBe(0);
  await expect(run(first, first)).rejects.toThrow(/replace an existing service/);
  await expect(run(fixture(2, true, "drive"))).rejects.toThrow(/valid stateless manifest/);
  await expect(run(fixture(2, true, "candor"))).rejects.toThrow(/replace an existing service/);
  await expect(run(first, fixture(2, true, "adapter2", "context:read", "https://adapter1.example.org/mcp")))
    .rejects.toThrow(/replace an existing service/);
  await expect(run(fixture(1, true, "govern", "context:read"))).rejects.toThrow(/Govern scope/);
  await expect(run(fixture(1, false))).rejects.toThrow(/guarded/);
  await expect(run(fixture(1, "single-use"))).rejects.toThrow(/guarded/);
  expect(served).toBe(0);
  expect(ended).toBe(started);
}, 45_000);

const wide = process.env.MCP_DEPLOYMENT_AUDIT === "1";
it.each(wide ? [13, 14, 25, 37, 49, 61, 64] : [14])(
  "checks an expanded release with %i private services across separate exact selections",
  { timeout: 300_000 }, async n => {
    const incoming = Array.from({ length: n }, (_, i) => fixture(i, true, i ? "adapter" + i : "govern"));
    const result = await exerciseMcpServiceWorkspace(incoming);
    const groups = Math.ceil(n / 2);
    const keys = Math.ceil(n / 6);
    const debits = n + groups + 2;
    expect(result).toMatchObject({
      format: "admetos.workspace-check/v2", lists: Math.ceil(n / 12), products: 8 + n, added: n,
      withdrawn: 1, live: false, approved: false, groups: groups + 3, debits, exhausted: keys + 1,
      aliases: Math.ceil(n / 2), decisions: debits + 5, delivered: debits + 4,
      stopped: 1, revoked: 1, hidden: 2 * (n + 1) + 4 * keys,
    });
    if (wide) console.log("MCP_DEPLOYMENT_WORKSPACE " + JSON.stringify(result));
  },
);

it("refuses a deployment above the service cap before opening any store", async () => {
  let started = 0;
  const incoming = Array.from({ length: 65 }, () => () => { started++; throw Error("unexpected service"); });
  await expect(exerciseMcpServiceWorkspace(incoming)).rejects.toThrow(/1–64/);
  expect(started).toBe(0);
});
