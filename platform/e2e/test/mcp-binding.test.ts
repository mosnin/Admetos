import { expect, it } from "vitest";
import {
  MCP_SCOPES, MCP_STATELESS_VERSION, McpBoundary, canonicalJson, mcpAccess, mcpBinding,
  type McpProduct, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import { declarationReader } from "@admetos/accounts/src/mcp-declarations.js";
import { list, reviewedMcp } from "@admetos/accounts/src/installations.js";
import { world } from "./mcp-products-world.js";

type Row = { appId: string; metadata: string; tools: string; mcpGrant: string; scopes: string; registered: string };

function synthetic(appId: string, size: number): Row {
  const scopes = ["context:read" as const];
  const mcpTools: ToolPolicyDeclaration[] = Array.from({ length: size }, (_, i) => ({
    name: "list_" + (size - i), access: { scopes, principals: ["person", "agent"] }, effect: "read", output: "untrusted",
  }));
  const mcpUrl = "https://" + appId + ".example.org/mcp";
  const app = { appId, firstParty: true, agentScopes: scopes, mcpUrl, mcpProtocolVersion: MCP_STATELESS_VERSION, mcpTools };
  return {
    appId, metadata: JSON.stringify({ admetos: app }), tools: JSON.stringify(mcpTools),
    scopes: JSON.stringify(scopes), registered: JSON.stringify(scopes),
    mcpGrant: canonicalJson({ v: 1, agents: scopes, url: mcpUrl, protocolVersion: MCP_STATELESS_VERSION }),
  };
}

// Repeat the public declaration and fresh installation work after SQL and
// before disclosure. No token signing, product requests or network timing.
function install(rows: Row[], read: ReturnType<typeof declarationReader>): McpProduct[] {
  return rows.map(r => {
    const app = read(r)!;
    const registered = list(r.registered);
    const agentScopes = reviewedMcp(r, app);
    if (!agentScopes) throw Error("Fixture has no reviewed installation");
    return { id: r.appId, mcp: app.mcpUrl, protocolVersion: app.mcpProtocolVersion,
      tools: app.tools, scopes: list(r.scopes).filter(s => registered.includes(s)), agentScopes };
  });
}

async function fixture(rows: Row[]) {
  const legacy = declarationReader(undefined, false);
  const prepared = declarationReader();
  const ordinary = install(rows, legacy);
  const products = install(rows, prepared);
  expect(products).toStrictEqual(ordinary);
  const migrated = await Promise.all(products.map(mcpBinding));
  expect(migrated).toStrictEqual(await Promise.all(ordinary.map(mcpBinding)));
  expect(await Promise.all(install(rows, prepared).map(mcpBinding))).toEqual(migrated);
  const apps = products.map((p, i) => ({
    app: p.id, binding: migrated[i], tools: p.tools.map(t => t.name).slice(0, 32),
    scopes: p.scopes.filter(s => (MCP_SCOPES as string[]).includes(s)),
  }));
  const access = mcpAccess([McpBoundary.parse({ version: 1, mode: "custom", graph: false, apps })]);
  const evaluate = async (items: McpProduct[]) =>
    Promise.all(items.map(p => access.apply(p, p.scopes, "person", "owner")));
  const results = await evaluate(products);
  expect(results).toEqual(await evaluate(ordinary));
  const messaging = products.find(p => p.id === "messaging");
  expect(products.filter((_, i) => !results[i]).map(p => p.id)).toEqual(messaging ? ["messaging"] : []);
  if (messaging) expect(await access.apply(messaging, messaging.agentScopes!, "agent")).not.toBeNull();
  const altered = products.map(p => ({ ...p, mcp: p.mcp + "/next" }));
  expect((await evaluate(altered)).every(v => !v)).toBe(true);
  const next = install(rows, prepared);
  const hits = products.filter((p, i) => next[i]!.tools === p.tools);
  const retained = hits.reduce((n, p) => n + 2 * canonicalJson(p.tools).length, 0);
  for (const item of hits) {
    const row = rows.find(r => r.appId === item.id)!;
    expect(2 * canonicalJson(item.tools).length).toBeLessThanOrEqual(row.tools.length + row.metadata.length);
  }
  return {
    info: { hits: hits.map(p => p.id), retained, tools: products.reduce((n, p) => n + p.tools.length, 0) },
    ordinary: () => evaluate(install(rows, legacy)), prepared: () => evaluate(install(rows, prepared)),
    coldOrdinary: () => evaluate(install(rows, declarationReader(undefined, false))),
    coldPrepared: () => evaluate(install(rows, declarationReader())),
    bareOrdinary: () => install(rows, declarationReader(undefined, false)),
    barePrepared: () => install(rows, declarationReader()),
    plain: () => evaluate(ordinary), ready: () => evaluate(products),
  };
}

it("preserves every installation binding across cold, warm, changed and over-budget declarations", async () => {
  const { sqlite, acme } = await world(true);
  const rows = sqlite.prepare(`select i."appId", c.metadata, i.tools, i."mcpGrant", i.scopes, c.scopes registered
    from "appInstallation" i join "oauthClient" c on c."softwareId" = i."appId" and c."applicationType" = 'web'
    where i."organizationId" = ? and i."mcpGrant" is not null order by i."appId"`).all(acme.id) as Row[];
  const all = await fixture(rows);
  expect(all.info.tools).toBe(125);
  expect(all.info.hits).toEqual(["candor", "connections", "drive", "research"]);
  const large = await fixture(Array.from({ length: 4 }, (_, i) => synthetic("big-" + i, 500)));
  expect(large.info.hits).toHaveLength(4);
  const overflow = await fixture(Array.from({ length: 5 }, (_, i) => synthetic("full-" + i, 500)));
  expect(overflow.info.hits).toEqual([]);
  if (process.env.MCP_BINDING_BENCH !== "1") return;
  const samples = 96;
  const cells = {
    apps: all, connections: await fixture(rows.filter(r => r.appId === "connections")),
    research: await fixture(rows.filter(r => r.appId === "research")), large,
  };
  const offset = Number(process.env.MCP_BINDING_OFFSET ?? 0);
  if (!Number.isInteger(offset) || offset < 0 || offset >= 4) throw Error("Offset must be 0..3");
  const entries = Object.entries(cells);
  for (const [name, cell] of [...entries.slice(offset), ...entries.slice(0, offset)]) {
    const methods = [
      ["policy", cell.plain, cell.ready], ["warm", cell.ordinary, cell.prepared],
      ["cold", cell.coldOrdinary, cell.coldPrepared], ["parse", cell.bareOrdinary, cell.barePrepared],
    ] as const;
    for (const [phase, before, after] of [...methods.slice(offset), ...methods.slice(0, offset)]) {
      const time = async (run: () => unknown) => {
        const start = performance.now();
        await run();
        return Math.round(1000 * (performance.now() - start));
      };
      const pairs = [];
      for (let i = -12; i < samples; i++) {
        const pair = (i + offset) & 1 ? [await time(before), await time(after)] : [await time(after), await time(before)].reverse();
        if (i >= 0) pairs.push(pair);
      }
      console.log("BINDING_US " + JSON.stringify({ offset, name, phase, ...cell.info, pairs }));
    }
  }
}, 180_000);
