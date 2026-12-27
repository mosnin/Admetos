import { readdir, open } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";
import { expect, it } from "vitest";
import {
  CLIENT_TOOL_NAME, MCP_SCOPES, MCP_TOOL_SCOPES_META, mcpAccess, federatedToolName, nativeMcpName,
  resolveMcpName, type AppManifest, currentMcpProduct, projectMcpDirectory, McpCatalogView,
  MCP_ACCESS_VERSION, MCP_CATALOG_PAGE_SIZE, MCP_CATALOG_PAGE_BYTES,
} from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk";
import { parseJson, record } from "@admetos/sdk/mcp-wire";
import { CORE_TOOLS, createGateway, type CatalogApp } from "../../apps/mcp/src/gateway.js";
import { decodeDirectory } from "../../apps/mcp/src/issuer-directory.js";
import { DEFAULT_GATEWAY_LIMITS } from "../../apps/mcp/src/limits.js";
import { listingFixtures } from "./mcp-fixtures.js";

type Fixture = { manifest: AppManifest; listing: unknown[] };
type Effect = NonNullable<AppManifest["mcp"]>["tools"][number]["effect"];

/** Trusted local release inputs only. Do not follow file links, run product
 * code from inputs, load URLs, log raw manifests or invoke a product. */
async function fixtures() {
  const files = new Map<string, Fixture>();
  function add(input: unknown, listing?: unknown) {
    const check = checkManifest(input);
    if (!check.ok || !check.manifest.mcp?.tools.length || check.manifest.id === "admetos") throw Error("Invalid MCP manifest");
    const { manifest } = check;
    if (files.has(manifest.id)) throw Error("Supply a single revision per app");
    const tools = manifest.mcp!.tools;
    files.set(manifest.id, { manifest, listing: Array.isArray(listing) ? listing : tools.map(t => ({
      name: t.name, inputSchema: { type: "object", properties: {}, additionalProperties: false },
      ...(t.access ? { _meta: { [MCP_TOOL_SCOPES_META]: t.access.scopes } } : {}),
    })) });
  }
  for (const [manifest, listing] of (await listingFixtures()).values()) add(manifest, listing);
  const local = files.size;
  const dir = process.env.MCP_REHEARSAL === "1" && process.env.MCP_MANIFEST_DIR;
  if (dir) {
    if (!isAbsolute(dir)) throw Error("Use an absolute MCP_MANIFEST_DIR");
    const paths = (await readdir(dir, { withFileTypes: true })).filter(x => x.name.endsWith(".app.json"));
    if (!paths.length || paths.length > 128) throw Error("Use a directory of 1–128 *.app.json files");
    let remaining = 16 * 1024 * 1024;
    for (const path of paths) {
      if (!path.isFile()) throw Error("Expected regular files");
      const file = await open(join(dir, path.name), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const { size } = await file.stat();
        remaining -= size;
        if (size < 2 || size > 4 * 1024 * 1024 || remaining < 0) throw Error("Manifest budget exceeded");
        const buffer = Buffer.alloc(size + 1);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead !== size) throw Error("Input changed while reading");
        add(parseJson(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size))));
      } finally { await file.close(); }
    }
  }
  const declarations = [...files.values()].flatMap(f => f.manifest.mcp!.tools);
  if (declarations.length > 10_000) throw Error("Split this rehearsal into sets of at most 10,000 tools");
  return { files, local, declared: declarations.length, missingAccess: declarations.filter(t => !t.access).length };
}

/** Rehearse the strict page protocol separately from the compatibility
 * spelling exercise. Never guess scopes for a missing declaration. */
function views(visible: Map<string, CatalogApp>) {
  const ordered = [...visible.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const bytes = { full: 0, browse: 0, read: 0, write: 0, destructive: 0, external: 0 };
  let after: string | undefined;
  let windows = 0;
  for (let i = 0; i < ordered.length;) {
    const apps: CatalogApp[] = [];
    let left = MCP_CATALOG_PAGE_BYTES;
    while (i < ordered.length && apps.length < MCP_CATALOG_PAGE_SIZE) {
      const app = ordered[i]!;
      left -= Buffer.byteLength(JSON.stringify(app)) + 1;
      if (left < 0) break;
      apps.push(app);
      i++;
    }
    if (!apps.length) throw Error("Registration exceeds directory budget");
    const next = i < ordered.length ? apps.at(-1)!.id : undefined;
    const context = { accessVersion: MCP_ACCESS_VERSION, page: 1, next };
    bytes.full += Buffer.byteLength(JSON.stringify({ ...context, apps }));
    for (const view of McpCatalogView.options) {
      const raw = JSON.stringify({ ...context, ...projectMcpDirectory(apps, view) });
      bytes[view] += Buffer.byteLength(raw);
      const parsed = decodeDirectory(parseJson(raw), true, { view, after });
      const expected = apps.filter(a => currentMcpProduct(a) && (view === "browse" || a.tools!.some(t => t.effect === view)));
      const actual = view === "browse" ? parsed.names : parsed.apps;
      if (parsed.next !== next || actual.length !== expected.length || actual.some((a, i) => a.id !== expected[i]!.id)) {
        throw Error("Directory view lost a position or a compatible product");
      }
    }
    after = next;
    windows++;
  }
  const current = ordered.filter(currentMcpProduct);
  return { windows, compatibleApps: current.length, compatibleTools: current.reduce((n, a) => n + a.tools!.length, 0), bytes };
}

/** Model an installation with the entire declared scope ceiling. These
 * are discovery upper bounds before runtime product and row-level checks. */
async function exercise(files: Map<string, Fixture>, role: "member" | "admin" | "owner" | "agent") {
  const kind = role === "agent" ? "agent" : "person";
  const origin = "https://gateway.example.org";
  const visible = new Map<string, CatalogApp>();
  const expected = new Map<string, Effect>();
  const direct = new Set<string>();
  const access = mcpAccess([]);
  let aliases = 0;
  for (const [id, { manifest }] of files) {
    const mcp = manifest.mcp!;
    const product = { id, mcp: "https://" + id + ".products.example.org/mcp", scopes: manifest.auth.scopes,
      agentScopes: manifest.auth.agents?.scopes, tools: mcp.tools, protocolVersion: mcp.protocolVersion };
    const allowed = await access.apply(product, kind === "agent" ? product.agentScopes ?? [] : product.scopes, kind, role);
    if (!allowed) continue;
    visible.set(id, { id, name: id, mcp: product.mcp, protocolVersion: mcp.protocolVersion, ...allowed });
    for (const tool of allowed.tools) {
      const name = federatedToolName(id, tool.name), native = nativeMcpName(id, tool.name);
      if (expected.has(name)) throw Error("Duplicate canonical name");
      expected.set(name, tool.effect);
      if (!native) continue;
      if (!CLIENT_TOOL_NAME.test(native) || direct.has(native)) throw Error("Invalid or duplicate native name");
      direct.add(native);
      if (native !== name) aliases++;
    }
  }

  // Only discovery is modeled. Use high in-memory test counters for the
  // exhaustive traversal and leave actual deployment limits unchanged.
  const budget = { principal: 50_000, org: 50_000 };
  const gateway = createGateway({
    origin, issuer: "https://issuer.example.org", enterprise: true,
    verify: async () => ({ kind, sub: kind === "person" ? "usr_rehearse1" : "agt_rehearse1", scope: MCP_SCOPES.join(" "),
      org: { id: "org_rehearse1", slug: "sample", name: "Sample", role } }),
    limits: { ...DEFAULT_GATEWAY_LIMITS, defaults: { call: budget, list: budget } },
    timeouts: { list: 10_000 }, log: () => undefined,
    accounts: {
      catalog: async (_, _signal, only) => [...visible.values()].filter(app => !only || app.id === only),
      exchange: async (_, id, _signal, permit) => {
        if (permit?.purpose !== "list" || !visible.has(id)) throw Error("Expected a discovery permit");
        return { access_token: "discovery-fixture-" + id, scope: visible.get(id)!.scopes.join(" ") };
      },
      graphToken: async () => { throw Error("Unexpected graph request"); },
    },
    resolve: async () => ["93.184.216.34"],
    fetch: async (input, init) => {
      const req = new Request(input, init);
      const app = new URL(req.url).hostname.split(".")[0]!;
      const { id, method, params } = await req.json() as { id: number; method: string; params?: { cursor?: string } };
      if (req.url !== visible.get(app)?.mcp || req.headers.get("authorization") !== "Bearer discovery-fixture-" + app) throw Error();
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: {
        protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: app, version: "1" },
      } });
      if (method !== "tools/list") throw Error("Only simulated discovery is allowed");
      const start = Number(params?.cursor ?? 0);
      const data = files.get(app)!.listing;
      const result = { tools: data.slice(start, start + 100), ...(start + 100 < data.length ? { nextCursor: String(start + 100) } : {}) };
      return Response.json({ jsonrpc: "2.0", id, result: visible.get(app)?.protocolVersion ? { ...result, resultType: "complete" } : result });
    },
  });

  async function rpc(method: string, params: object) {
    const res = await gateway.fetch(new Request(origin + "/sample/all", {
      method: "POST", headers: { authorization: "Bearer synthetic-rehearsal-client", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    const body: unknown = await res.json();
    if (!res.ok || !record(body) || !record(body.result) || body.result.isError) throw Error("Discovery failed");
    return body.result;
  }
  let pages = 0, cursor: unknown;
  const seen = new Set<string>();
  do {
    const page = await rpc("tools/list", { cursor });
    if (!Array.isArray(page.tools) || page._meta || ++pages > 2_000) throw Error("Incomplete native listing");
    for (const tool of page.tools) {
      const name: unknown = tool.name;
      if (typeof name !== "string" || seen.has(name)) throw Error("Duplicate listed name");
      if (name.startsWith("D_")) {
        const split = resolveMcpName(name);
        if (!split || tool._meta?.["com.admetos/canonical-name"] !== federatedToolName(split.appId, split.tool)) throw Error("Alias mismatch");
      }
      seen.add(name);
    }
    cursor = page.nextCursor;
  } while (cursor);
  const all = new Set([...CORE_TOOLS.map(t => t.name), ...direct]);
  if (seen.size !== all.size || [...seen].some(name => !all.has(name))) throw Error("Native listing drift");

  let searches = 0;
  const found = new Set<string>();
  for (const app of visible.keys()) {
    do {
      const { structuredContent: data } = await rpc("tools/call", { name: "admetos_search", arguments: { app, cursor, limit: 25 } });
      if (!record(data) || !Array.isArray(data.tools) || data.unavailable || ++searches > 2_000) throw Error("Incomplete search");
      for (const tool of data.tools) {
        if (tool.app !== app || found.has(tool.name) || !expected.has(tool.name) || expected.get(tool.name) !== tool.effect) throw Error("Inconsistent search");
        found.add(tool.name);
      }
      cursor = data.nextCursor;
    } while (cursor);
  }
  if (found.size !== expected.size) throw Error("Discovery lost declarations");
  return { kind, role, apps: visible.size, canonical: found.size, native: direct.size, aliases, pages, searches, directory: views(visible) };
}

it("rehearses full discovery and name identity over the supplied catalog with no live endpoints", async () => {
  const { files, local, declared, missingAccess } = await fixtures();
  const counts = [];
  for (const role of ["member", "admin", "owner", "agent"] as const) counts.push(await exercise(files, role));
  expect(counts.every(row => row.apps && row.canonical && row.native)).toBe(true);
  if (process.env.MCP_REHEARSAL === "1") console.log("MCP_REHEARSAL", JSON.stringify({
    local, synthetic: files.size - local, declared, missingAccess, counts, runtimeChecked: false,
  }));
}, 120_000);
