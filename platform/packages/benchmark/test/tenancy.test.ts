// The cross-tenant probe against a small two-org MCP server, over real HTTP on localhost. No network.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { assess, type Collected } from "../src/benchmark.ts";
import { answered, argsFor, httpRpc, probeTenancy } from "../src/tenancy.ts";
import { baseCard, config } from "./fixture/notes.ts";

const FILE = /^urn:admetos:notes:file:fil_[A-Za-z0-9]{16}$/;
const FOLDER = /^urn:admetos:notes:folder:fld_[A-Za-z0-9]{16}$/;
const ORGS: Record<string, { files: string[]; folder: string }> = {
  a: { files: ["urn:admetos:notes:file:fil_aaaaaaaaaaaaaaa1", "urn:admetos:notes:file:fil_aaaaaaaaaaaaaaa2"], folder: "urn:admetos:notes:folder:fld_aaaaaaaaaaaaaaa1" },
  b: { files: ["urn:admetos:notes:file:fil_bbbbbbbbbbbbbbb1"], folder: "urn:admetos:notes:folder:fld_bbbbbbbbbbbbbbb1" },
};
const TOKENS: Record<string, string> = { "tok-a": "a", "tok-b": "b" };

/**
 * A two-org MCP server. `leak` names the tools that forget to check the caller's org; `crash` makes every call that
 * names another org's record answer HTTP 500 instead of refusing it.
 */
function server(leak: string[] = [], crash = false, rootLeak = false, shape: { getFirst?: boolean; brokenSearch?: boolean } = {}) {
  const owner = (urn: string) => Object.keys(ORGS).find((o) => ORGS[o]!.files.includes(urn) || ORGS[o]!.folder === urn);
  const tools = [
    { name: "list_files", inputSchema: { type: "object", properties: { folder: { type: "string", pattern: FOLDER.source } } } },
    { name: "get_file", inputSchema: { type: "object", properties: { file: { type: "string", pattern: FILE.source } }, required: ["file"] } },
    { name: "trash_file", inputSchema: { type: "object", properties: { file: { type: "string", pattern: FILE.source } }, required: ["file"] } },
    { name: "create_folder", inputSchema: { type: "object", properties: { name: { type: "string", minLength: 1 }, parent: { type: "string", pattern: FOLDER.source } }, required: ["name"] } },
    { name: "unshare_file", inputSchema: { type: "object", properties: { share: { type: "string", pattern: "^shr_[A-Za-z0-9]{16}$" } }, required: ["share"] } },
  ];
  // The order the endpoint lists its tools in: a read that needs a record may come first, or one that rejects its call.
  const byName = (n: string) => tools.find((t) => t.name === n)!;
  const listed = [
    ...(shape.brokenSearch ? [{ name: "search_files", inputSchema: { type: "object", properties: { query: { type: "string" } } } }] : []),
    ...(shape.getFirst ? [byName("get_file"), ...tools.filter((t) => t.name !== "get_file")] : tools),
  ];
  const call = (org: string, name: string, a: Record<string, string>) => {
    const ok = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
    const no = (error: string) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error }) }], structuredContent: { error } });
    for (const v of Object.values(a)) if (typeof v === "string" && v.startsWith("urn:") && owner(v) !== org && !leak.includes(name)) return no("not_found");
    if (name === "unshare_file") return a.share && /^shr_/.test(a.share) ? no("not_found") : no("invalid");
    if (name === "list_files" && !a.folder && rootLeak && org !== "a") return ok({ items: [ORGS.a!.folder, ...ORGS.a!.files].map((urn) => ({ id: urn.slice(urn.lastIndexOf(":") + 1) })) }); // by bare id
    if (name === "list_files") return ok({ items: a.folder ? ORGS[owner(a.folder)!]!.files.map((urn) => ({ urn })) : [ORGS[org]!.folder, ...ORGS[org]!.files].map((urn) => ({ urn })) });
    if (name === "get_file" || name === "trash_file") return a.file ? ok({ urn: a.file, name: "a file" }) : no("invalid");
    if (name === "create_folder") return ok({ urn: `urn:admetos:notes:folder:fld_new${org}000000000000` });
    if (name === "search_files") return no("invalid"); // its schema asks for nothing, yet it wants a query
    return no("unknown_tool");
  };
  const s: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const org = TOKENS[(req.headers.authorization ?? "").replace(/^Bearer /, "")];
      if (!org) return void res.writeHead(401).end();
      const m = JSON.parse(body) as { id: number; method: string; params: { name?: string; arguments?: Record<string, string> } };
      const foreignRecord = Object.values(m.params?.arguments ?? {}).some((v) => typeof v === "string" && v.startsWith("urn:") && owner(v) !== org);
      if (crash && m.method === "tools/call" && foreignRecord) return void res.writeHead(500).end("internal error");
      const reply = (result: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
      if (m.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
      if (m.method === "tools/list") return reply({ tools: listed });
      if (m.method === "tools/call") return reply(call(org, m.params.name!, m.params.arguments ?? {}));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } }));
    });
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) =>
    s.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`, close: () => new Promise((r) => s.close(() => r())) })),
  );
}

let open: { close: () => Promise<void> } | null = null;
afterEach(async () => {
  await open?.close();
  open = null;
});

const probe = async (leak: string[] = []) => {
  const s = await server(leak);
  open = s;
  return probeTenancy({ endpoint: s.url, rpc: httpRpc(s.url), own: "tok-a", foreign: "tok-b" });
};
const collected = (tenancy: Collected["tenancy"]): Collected => ({ product: "notes", url: "http://x", passes: [], captures: [], refused: [], acts: [], crawl: [], security: null, hosts: [], tenancy });
const assessed = (c: Collected) => assess({ collected: c, cards: [baseCard], registry: [baseCard], config, manifests: [] });

describe("the cross-tenant probe", () => {
  it("aims every tool that can name a record at the first org's records, and passes when each keeps the other org out", async () => {
    const p = await probe();
    expect(p.error).toBeNull();
    expect(p.owned).toBe(3);
    const by = Object.fromEntries(p.tools.map((t) => [t.tool, t]));
    expect(by.get_file).toMatchObject({ aimed: true, outcome: "kept out" });
    expect(by.trash_file).toMatchObject({ aimed: true, outcome: "kept out" });
    // A tool whose record argument is optional is probed naming none and naming the first org's.
    const calls = (n: string) => p.tools.filter((t) => t.tool === n).map((t) => [t.aimed, t.outcome]);
    expect(calls("list_files")).toEqual([[false, "kept out"], [true, "kept out"]]);
    expect(calls("create_folder")).toEqual([[false, "kept out"], [true, "kept out"]]);
    // A share id is not a record the probe can read, so that tool is reported, not passed.
    expect(by.unshare_file).toMatchObject({ outcome: "not exercised" });
    const a = assessed(collected(p));
    expect(a.gates).toEqual([]);
    expect(a.unchecked.map((u) => u.gate)).not.toContain("cross_tenant_read");
    expect(a.notes.join("\n")).toMatch(/7 calls, 6 kept the other org out, 0 leaked, 1 not exercised \(unshare_file\)/);
  });

  it("raises the gate for a tool that reads or writes another org's record", async () => {
    const p = await probe(["get_file", "list_files"]);
    expect(p.tools.filter((t) => t.outcome === "leaked").map((t) => t.tool).sort()).toEqual(["get_file", "list_files"]);
    const gates = assessed(collected(p)).gates;
    expect(gates.map((g) => g.gate)).toEqual(["cross_tenant_read", "cross_tenant_read"]);
    expect(gates.map((g) => g.detail).join("\n")).toMatch(/get_file: an agent of another org accepted a call on the first org's file/);
  });

  it("is left unchecked, saying what it needs, when it was not given an endpoint or could not run", async () => {
    expect(assessed(collected(null)).unchecked.find((u) => u.gate === "cross_tenant_read")!.why).toMatch(/--mcp.*ADMETOS_BENCH_OWN_TOKEN.*ADMETOS_BENCH_FOREIGN_TOKEN/);
    const s = await server();
    open = s;
    const bad = await probeTenancy({ endpoint: s.url, rpc: httpRpc(s.url), own: "tok-none", foreign: "tok-b" });
    expect(bad.error).toMatch(/listed no tools/);
    expect(assessed(collected(bad)).unchecked.find((u) => u.gate === "cross_tenant_read")!.why).toMatch(/stopped: .*listed no tools/);
  });

  it("raises the gate when a list naming no folder answers with the first org's records, even though named folders are refused", async () => {
    const s = await server([], false, true);
    open = s;
    const p = await probeTenancy({ endpoint: s.url, rpc: httpRpc(s.url), own: "tok-a", foreign: "tok-b" });
    expect(p.tools.find((t) => t.tool === "list_files" && t.aimed)).toMatchObject({ outcome: "kept out" });
    const gates = assessed(collected(p)).gates;
    expect(gates.map((g) => g.detail)).toEqual([expect.stringMatching(/^list_files \(naming no record\): an agent of another org answered with 3 of the first org's records/)]);
  });

  it("makes its entitled call with a read that names no record, even when a read that needs one is listed first", async () => {
    for (const shape of [{ getFirst: true }, { getFirst: true, brokenSearch: true }]) {
      const s = await server([], false, false, shape);
      const p = await probeTenancy({ endpoint: s.url, rpc: httpRpc(s.url), own: "tok-a", foreign: "tok-b" });
      await s.close();
      expect(p.error).toBeNull();
      expect(p.tools.find((t) => t.tool === "get_file")).toMatchObject({ aimed: true, outcome: "kept out" });
      expect(p.tools.filter((t) => t.tool === "list_files").map((t) => [t.aimed, t.outcome])).toEqual([[false, "kept out"], [true, "kept out"]]);
      const a = assessed(collected(p));
      expect(a.gates).toEqual([]);
      expect(a.unchecked.map((u) => u.gate)).not.toContain("cross_tenant_read");
    }
  });

  it("raises the gate for a leak it found even when a later call of the probe failed", async () => {
    const s = await server(["get_file"]);
    open = s;
    const http = httpRpc(s.url);
    const rpc: typeof http = async (token, method, params) => {
      if (token === "tok-b" && method === "tools/call" && (params as { name: string }).name === "trash_file") throw new Error("connection reset");
      return http(token, method, params);
    };
    const p = await probeTenancy({ endpoint: s.url, rpc, own: "tok-a", foreign: "tok-b" });
    expect(p.error).toMatch(/connection reset/);
    const a = assessed(collected(p));
    expect(a.gates.map((g) => g.detail)).toEqual([expect.stringMatching(/^get_file: an agent of another org/)]);
    // The tools it did not reach are still unchecked, and the report says why.
    expect(a.unchecked.find((u) => u.gate === "cross_tenant_read")!.why).toMatch(/stopped after 3 calls: connection reset/);
  });

  it("counts no refusal from an agent the endpoint does not accept, so an expired token leaves the gate unchecked", async () => {
    const s = await server();
    open = s;
    const p = await probeTenancy({ endpoint: s.url, rpc: httpRpc(s.url), own: "tok-a", foreign: "tok-expired" });
    expect(p.tools).toEqual([]);
    expect(p.error).toMatch(/other org's agent was not accepted \(initialize answered HTTP 401\)/);
    const a = assessed(collected(p));
    expect(a.gates).toEqual([]);
    expect(a.unchecked.find((u) => u.gate === "cross_tenant_read")!.why).toMatch(/not accepted/);
  });

  it("does not read a server error as a refusal, so a server that answers 500 to every cross-org call leaves the gate unchecked", async () => {
    const s = await server([], true);
    open = s;
    const p = await probeTenancy({ endpoint: s.url, rpc: httpRpc(s.url), own: "tok-a", foreign: "tok-b" });
    expect(p.error).toBeNull();
    expect(p.tools.filter((t) => t.aimed).every((t) => t.outcome === "not exercised")).toBe(true);
    const a = assessed(collected(p));
    expect(a.gates).toEqual([]);
    expect(a.unchecked.find((u) => u.gate === "cross_tenant_read")!.why).toMatch(/nothing showed the other org kept out/);
  });

  it("reads only an explicit refusal of access as a refusal", () => {
    expect(answered({ status: 401, body: null })).toBe("refused");
    expect(answered({ status: 404, body: null })).toBe("refused");
    expect(answered({ status: 500, body: null })).toBe("inconclusive");
    expect(answered({ status: 200, body: { error: { code: -32603 } } })).toBe("inconclusive");
    expect(answered({ status: 200, body: { error: { code: -32000 } } })).toBe("inconclusive");
    expect(answered({ status: 200, body: { result: { isError: true, structuredContent: { error: "rate_limited" } } } })).toBe("inconclusive");
    expect(answered({ status: 200, body: { result: { isError: true, structuredContent: { error: "invalid" } } } })).toBe("invalid");
    expect(answered({ status: 200, body: { result: { isError: true, content: [{ text: '{"error":"forbidden"}' }] } } })).toBe("refused");
    expect(answered({ status: 200, body: { error: { code: -32602 } } })).toBe("invalid");
    expect(argsFor({ name: "x", inputSchema: { properties: { file: { type: "string", pattern: FILE.source }, note: { type: "string" } }, required: ["file"] } }, ORGS.a!.files)).toEqual({ args: { file: ORGS.a!.files[0] }, aimed: true });
  });
});
