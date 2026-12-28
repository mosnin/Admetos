import { expect, it } from "vitest";
import { MCP_SEARCH_WINDOWS_META, MCP_STATELESS_VERSION, MCP_TOOL_SCOPES_META, type ToolPolicyDeclaration } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { TokenRequestError } from "@admetos/sdk/auth";
import { createGateway, type CatalogApp } from "../src/gateway.js";
import { ONLY_READS } from "../src/catalog.js";

const origin = "https://mcp.example.org";
const actor = { kind: "person" as const, sub: "usr_paige0001", scope: "context:read", org: { id: "org_test0001", slug: "test", name: "Test", role: "member" as const } };
const scope = "context:read";
const access = { scopes: [scope] as ["context:read"], principals: ["person"] as ["person"] };
const reads = ["read", "also.read", "large", "no_scope", "missing", "remote"];
const declarations: ToolPolicyDeclaration[] = [
  ...reads.map(name => ({ name, effect: "read" as const, access })),
  { name: "send", effect: "external", access }, { name: "write", effect: "write", access },
  { name: "remove", effect: "destructive", access }, { name: "irreversible", effect: "read", irreversible: true, access },
  { name: "secret", effect: "read", areas: ["secrets"], access },
  { name: "key", effect: "read", credential: true, access },
];

function workspace(mode: "ordinary" | "noSet" | "unknown" | "refusal" | "late" | "swap" = "ordinary") {
  const directory: string[][] = [], batches: string[][] = [], products: string[] = [], other: string[] = [];
  const denied = new Set<string>(), outage = new Set<string>();
  const selections: (readonly string[] | undefined)[] = [];
  const row = (id: string): CatalogApp => ({
    id, mcp: "https://" + id + ".example.org/mcp", name: id, scopes: [scope],
    tools: declarations, protocolVersion: MCP_STATELESS_VERSION, restricted: true,
  });
  const gateway = createGateway({
    origin, issuer: "https://accounts.example.org", verify: async () => actor, enterprise: true, metadataCache: "token",
    accounts: {
      catalog: async () => { other.push("catalog"); return []; },
      catalogSet: mode === "noSet" ? undefined : async (_, signal, ids, org) => {
        directory.push([...ids]);
        expect(org).toMatchObject({ slug: "test", id: actor.org.id });
        if (mode === "refusal") throw new TokenRequestError("invalid_token", "refused");
        if (mode === "late") await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        if (mode === "unknown") return [row("unexpected")];
        const approved = ids.filter(id => !denied.has(id)).map(row);
        return mode === "swap" ? approved.reverse() : approved;
      },
      exchange: async (_token, app, _signal, permit) => {
        if (permit?.purpose !== "list") other.push("permit");
        selections.push(permit && "onlyReads" in permit ? permit.onlyReads : undefined);
        batches.push([app]);
        return { access_token: "list-permit", scope };
      },
      exchangeDiscovery: async (_token, apps) => {
        batches.push(apps.map(a => a.id));
        selections.push(...apps.map(a => a[ONLY_READS]));
        for (const app of apps) expect(app.tools).toEqual(declarations);
        return new Map(apps.map(app => [app.id, { access_token: "list-permit", scope }]));
      },
      graphToken: async () => { other.push("graph"); throw Error(); },
    },
    resolve: async () => ["93.184.216.34"],
    fetch: async (input, init) => {
      const req = new Request(input, init);
      const id = new URL(req.url).hostname.split(".")[0]!;
      const rpc = await req.json() as { method: string; id: number };
      if (rpc.method !== "tools/list") other.push("unexpected product call");
      products.push(id);
      if (outage.has(id)) return new Response(null, { status: 503 });
      await Promise.resolve();
      const tools = declarations.filter(t => t.name !== "missing").map(({ name }) => ({
        name, annotations: { readOnlyHint: true },
        inputSchema: { type: "object", ...(name === "large" ? { description: "v".repeat(9000) } : {}),
          ...(name === "remote" ? { $ref: "https://remote.example" } : {}) },
        ...(name === "no_scope" ? {} : { _meta: { [MCP_TOOL_SCOPES_META]: [scope] } }),
      }));
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { resultType: "complete", tools } });
    },
    timeouts: { list: mode === "late" ? 80 : 5_000 }, log: () => undefined,
  });
  const client = createGatewayClient({
    url: origin + "/test", client: { name: "read-check", version: "1" },
    fetch: (input, init) => gateway.fetch(new Request(input, init)),
  });
  const options = () => ({ token: "directory", signal: AbortSignal.timeout(8_000) });
  const check = (names: string[]) => client.checkReads({ ...options(), names });
  const raw = (args: Record<string, unknown>, leaders = false) => client.request({
    ...options(), id: 1, method: "tools/call", params: {
      name: "admetos_search", arguments: args, ...(leaders ? { _meta: { [MCP_SEARCH_WINDOWS_META]: 1 } } : {}),
    },
  });
  return { check, raw, denied, outage, directory, batches, products, other, selections };
}

it("groups exact names by target, skips irrelevant apps and rechecks even warm grants", async () => {
  const w = workspace();
  const names = ["zulu_also.read", "alpha_read", "xray_write", "alpha_also.read", "kilo_read", "deny_read"];
  w.denied.add("deny");
  const report = await w.check(names);
  expect(w.directory).toEqual([["alpha", "deny", "kilo", "xray", "zulu"]]);
  expect(w.batches).toEqual([["alpha", "kilo", "zulu"]]);
  expect(w.selections).toEqual([["also.read", "read"], ["read"], ["also.read"]]);
  expect(w.products.sort()).toEqual(["alpha", "kilo", "zulu"]);
  expect(report.reads.map(r => r.name)).toEqual(names);
  expect(report.reads.map(r => r.state)).toEqual(["listed", "listed", "unavailable", "listed", "listed", "unavailable"]);
  expect(report.reads[0]).toMatchObject({ effect: "read", details: {
    inputSchema: { type: "object" }, requiredScopes: ["context:read"], principals: ["person"], returnsCredential: false,
  } });
  expect(report.complete).toBe(false);
  w.denied.add("alpha");
  const next = await w.check(["zulu_also.read", "alpha_read"]);
  expect(next.reads.map(r => r.state)).toEqual(["listed", "unavailable"]);
  expect(w.directory).toHaveLength(2);
  expect(w.batches).toHaveLength(1);
  expect(w.other).toEqual([]);
});

it("partitions exact lists by approved name set, with caller order preserved outside the cache", async () => {
  const w = workspace();
  const pair = ["notes_read", "notes_also.read"];
  for (const names of [pair, [...pair].reverse(), [pair[0]!], [pair[1]!], [pair[0]!, "notes_key"], pair]) {
    const result = await w.check(names);
    expect(result.reads.map(t => t.name)).toEqual(names);
    expect(result.reads.map(t => t.state)).toEqual(names.map(n => n.endsWith("_key") ? "unavailable" : "listed"));
  }
  expect(w.selections).toEqual([["also.read", "read"], ["read"], ["also.read"]]);
  expect(w.products).toHaveLength(3);
  expect(w.directory).toHaveLength(6);
});

it("never discovers a product for ineligible effects, irreversible reads, credentials or secret areas", async () => {
  const w = workspace();
  const names = ["send", "write", "remove", "irreversible", "secret", "key"].map(name => "notes_" + name);
  expect((await w.check(names)).reads).toEqual(names.map(name => ({ name, state: "unavailable" })));
  expect([w.other, w.products, w.batches]).toEqual([[], [], []]);
});

it("withholds missing grants and malformed schemas and explicitly reports large descriptions", async () => {
  const w = workspace();
  w.outage.add("down");
  const names = ["notes_large", "notes_missing", "notes_no_scope", "notes_remote", "down_read", "notes_read"];
  const report = await w.check(names);
  expect(report.reads.map(r => r.state)).toEqual(["schema_omitted", "unavailable", "unavailable", "unavailable", "unavailable", "listed"]);
  expect(report.complete).toBe(false);
  expect(w.other).toEqual([]);
  expect(w.products.sort()).toEqual(["down", "notes"]);
});

it("matches the exact visibility of all 64 subsets at six apps across repeated checks", async () => {
  const w = workspace();
  const apps = ["zulu", "echo", "bravo", "delta", "charlie", "alpha"];
  const names = apps.map(app => app + "_read");
  for (let mask = 0; mask < 64; mask++) {
    w.denied.clear();
    const flags = names.map((_, i) => !!(mask & (1 << i)));
    for (const [i, app] of apps.entries()) if (!flags[i]) w.denied.add(app);
    const report = await w.check(names);
    expect(report.complete).toBe(flags.every(Boolean));
    expect(report.reads.map(r => r.state === "listed")).toEqual(flags);
  }
  expect(w.directory).toHaveLength(64);
  expect(w.products.sort()).toEqual(apps.sort());
  expect(w.other).toEqual([]);
});

it("admits a full cold wave and no second wave", async () => {
  const w = workspace();
  const apps = ["zulu", "echo", "bravo", "delta", "charlie", "alpha"];
  const r = await w.check(apps.map(app => app + "_read"));
  expect(r.complete).toBe(true);
  expect(w.batches).toEqual([apps.sort()]);
  expect(w.other).toEqual([]);
});

it("rejects malformed combinations before loading membership or products", async () => {
  const w = workspace();
  const reads = ["notes_read"];
  for (const args of [
    { reads: null }, { reads: [] }, { reads: [...reads, ...reads] }, { reads: ["admetos_object"] },
    { reads: Array.from({ length: 7 }, (_, i) => "notes_get" + i) }, { reads: ["D_foo"] }, { reads: ["notes_bad name"] },
    { reads, app: "notes" }, { reads, effect: "read" }, { reads, rankWindows: 1 }, { reads, includeSchemas: true },
    { reads, limit: 1 }, { reads, cursor: "" }, { reads, query: "" }, { reads, unknown: true },
  ]) expect((await w.raw(args)).result?.isError).toBe(true);
  expect((await w.raw({ reads }, true)).result?.isError).toBe(true);
  expect([w.directory, w.products, w.other]).toEqual([[], [], []]);
});

it.each(["noSet", "unknown", "refusal", "swap", "late"] as const)("does not fall back after %s", async mode => {
  const w = workspace(mode);
  await expect(w.check(["alpha_read", "beta_read"])).rejects.toThrow();
  expect([w.other, w.products, w.batches]).toEqual([[], [], []]);
  expect(w.directory).toHaveLength(mode === "noSet" ? 0 : 1);
});
