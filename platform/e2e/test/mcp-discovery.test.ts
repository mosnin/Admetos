import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { CONNECTIONS_CATALOG, DIRECT_TOOLKITS, mcpDigest, type DirectConnector } from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import { TEST_AGENT, TEST_ORG, prepareMcpGuide, verifyMcpDiscovery, type McpDiscoveryFixture } from "@admetos/conformance";
import { harness as billing } from "../../apps/billing/test/harness.js";
import { collabHarness } from "../../apps/collab/test/harness.js";
import { world as cards } from "../../apps/cards/test/harness.js";
import { world as candor } from "../../apps/candor/test/harness.js";
import { http as drive, world as driveDb } from "../../apps/drive/test/harness.js";
import { harness as connections } from "../../apps/connections/test/harness.js";
import { getConnection, insertConnection, newId, putGrantStatement, setInstantStatement, setStatusStatement } from "../../apps/connections/src/store.js";
import { harness as messaging } from "../../apps/messaging/test/harness.js";
import { harness as research } from "../../apps/research/test/harness.js";
import { researchVerifier } from "../../apps/research/src/auth.js";
import { listingFixtures } from "./mcp-fixtures.js";

type Create = McpDiscoveryFixture["create"];
function local(app: { request(req: Request): Response | Promise<Response> }) {
  return { fetch: (req: Request) => app.request(req) };
}

// Synthetic active accounts for the complete provider catalog. Direct
// adapters must never link, fetch business data or send a command on list.
const linked: Create = async mcpIssuer => {
  const unavailable = (): never => { throw Error("No domain actions in a discovery fixture"); };
  const connectors = Object.fromEntries(DIRECT_TOOLKITS.map(toolkit => [toolkit, {
    toolkit, begin: unavailable, complete: unavailable, execute: unavailable, remove: unavailable,
  } satisfies DirectConnector]));
  const h = connections({ mcpIssuer, direct: { connectors, sealer: null } });
  const orgId = TEST_ORG.id;
  const createdBy = "usr_test0001";
  const now = h.state.clock;
  await setInstantStatement(h.d1, orgId, true, createdBy, now).run();
  for (const { slug, kind, via } of CONNECTIONS_CATALOG) {
    if (kind === "instant") continue;
    const id = newId("con");
    await insertConnection(h.d1, {
      id, orgId, owner: { kind: "org" }, toolkit: slug, provider: via === "direct" ? slug : "composio",
      providerAccountId: "local:" + id, providerUserId: "fixture", createdBy,
    }, now);
    await setStatusStatement(h.d1, id, "active", now).run();
    const link = (await getConnection(h.d1, orgId, id))!;
    await putGrantStatement(h.d1, link, { kind: "members" }, createdBy, now).run();
    await putGrantStatement(h.d1, link, { kind: "agent", id: TEST_AGENT.id }, createdBy, now).run();
  }
  return local(h.app);
};

const factories: Record<string, Create> = {
  billing: mcpIssuer => local(billing({ mcpIssuer }).app),
  collab: mcpIssuer => local(collabHarness(mcpIssuer).app),
  cards: async mcpIssuer => local((await cards({ mcpIssuer })).app),
  candor: async mcpIssuer => local((await candor({ mcpIssuer })).app),
  connections: linked,
  drive: async mcpIssuer => local((await drive(driveDb(), mcpIssuer)).app),
  messaging: mcpIssuer => local(messaging({ mcpIssuer }).app),
  research: mcpIssuer => local(research({ verify: researchVerifier(mcpIssuer) }).app),
};

it("exercises signed discovery for every declared tool and principal against the product HTTP handlers", async () => {
  const fixtures = await listingFixtures();
  expect(Object.keys(factories).sort()).toEqual([...fixtures.keys()].sort());
  const dir = new URL("../../integrations/mcp/", import.meta.url);
  const root = new URL("products/", dir);
  if (!(await lstat(root)).isDirectory()) throw Error("Check local product guide directory");
  const guideFolders = new Set<string>();
  for (const item of await readdir(root, { withFileTypes: true })) {
    if (!item.isDirectory() || !/^admetos-app-[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(item.name)) throw Error("Unexpected skill folder");
    expect(await readdir(new URL(item.name + "/", root)), item.name).toEqual(["SKILL.md"]);
    guideFolders.add(item.name);
  }
  const products = [];
  for (const [app, [manifest, listing]] of [...fixtures].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const responses: number[] = [];
    const result = await verifyMcpDiscovery({ manifest, listing, async create(...args) {
      const product = await factories[app]!(...args);
      return { async fetch(req) {
        const reply = await product.fetch(req);
        responses.push(reply.status);
        return reply;
      } };
    },
      cases: app === "billing" ? [
        { principal: "person", role: "member", scopes: ["billing:summary"], expected: [] },
        { principal: "person", role: "admin", scopes: ["billing:summary"] },
        { principal: "person", role: "owner", scopes: ["billing:summary"] },
      ] : undefined,
    });
    expect(result, app + (result.ok ? "" : " " + JSON.stringify(result))).toMatchObject({ ok: true, approved: false, callsChecked: false });
    const items = record(listing) ? listing.tools : listing;
    if (!result.ok || result.app !== app || !Array.isArray(items)) throw Error("Inconsistent release metadata");
    const original = result.observations.reduce((sum, item) => sum + item.pages, 0);
    const partitions = 2 * result.observations.filter(item => item.tools > 1).length;
    const denied = 2 * result.observations.filter(item => item.tools > 0).length;
    // Larger future products may need multiple pages per subset.
    expect(responses.length).toBeGreaterThanOrEqual(original + partitions + denied);
    expect(responses.filter(status => status === 401 || status === 400)).toHaveLength(denied);
    if (process.env.MCP_EVIDENCE === "1") {
      console.log("MCP_DISCOVERY " + JSON.stringify(result));
      console.log("MCP_LIST_SELECTION " + JSON.stringify({ app, original, partitions, denied, requests: responses.length }));
    }
    // The union and the product handler can share schema construction code.
    // An independent tracked record catches a simultaneous metadata change.
    const definitions = await Promise.all([...items].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
      .map(async tool => [tool.name, await mcpDigest(tool)] as const));
    let guide;
    if (guideFolders.delete("admetos-app-" + app)) {
      const file = new URL("admetos-app-" + app + "/SKILL.md", root);
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1 || info.size > 16 * 1024) throw Error("Check guide source for " + app);
      const bytes = await readFile(file);
      const [instructions, ...rest] = new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\n## Release reference\n");
      if (!instructions || rest.length !== 1) throw Error("Missing guide reference for " + app);
      const built = await prepareMcpGuide(manifest, { listing, instructions });
      if (!built.ok || !Buffer.from(built.text).equals(bytes)) throw Error("Rebuild the product guide for " + app);
      expect(built.entry).toMatchObject({ app, registeredBinding: result.registeredBinding,
        listingDigest: result.listingDigest, tools: result.tools });
      const { mode, size, digest } = built.entry;
      guide = { mode, size, digest, reviewId: built.reviewId };
    }
    products.push({ ...result, definitions: Object.fromEntries(definitions), ...(guide ? { guide } : {}) });
  }
  expect([...guideFolders], "Every published product guide requires a signed discovery fixture").toEqual([]);
  const release = { format: "admetos.mcp-discovery", version: 1, products };
  if (process.env.MCP_DISCOVERY_CANDIDATE === "1" && !process.env.CI) {
    // A maintainer must review the candidate and promote it separately.
    // Never replace an existing review or change the lock during a test.
    await writeFile(new URL("discovery.candidate.json", dir), JSON.stringify(release, null, 2) + "\n", { flag: "wx" });
    return;
  }
  const locked = JSON.parse(await readFile(new URL("discovery.lock.json", dir), "utf8"));
  expect(release, "Review product definitions, grants and observation differences with the owner").toStrictEqual(locked);
}, 60_000);
