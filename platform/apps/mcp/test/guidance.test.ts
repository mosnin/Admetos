import guides from "../src/guides.json";
import products from "../src/product-guides.json";
import release from "../../../integrations/mcp/discovery.lock.json";
import { describe, expect, it, vi } from "vitest";
import { MCP_CORE_TOOL_NAMES, MCP_PROTOCOL_VERSIONS, MCP_STATELESS_VERSION } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { statelessParams } from "@admetos/sdk/mcp-wire";
import { CORE_TOOLS, createGateway } from "../src/gateway.js";

const origin = "https://mcp.example.org";
const address = origin + "/demo";
const issuer = "https://accounts.example.org";
const names = ["admetos-setup", "admetos-discover", "admetos-context", "admetos-operate", "admetos-change", "admetos-recover", "admetos-workflows"];
const expected = (name: string) => guides.find(g => g.name === name)!.text;
const uri = "admetos://skills/admetos-setup/SKILL.md";

function fixture() {
  const unexpected = vi.fn(async (): Promise<never> => { throw Error("Local guidance must never contact a product or directory"); });
  const gateway = createGateway({
    origin, issuer, enterprise: true, resolve: unexpected, fetch: unexpected, log: () => undefined,
    accounts: { catalog: unexpected, browsePage: unexpected, catalogPage: unexpected, graphToken: unexpected, exchange: unexpected },
    verify: async token => {
      if (token !== "local") throw Error();
      return { kind: "person", sub: "usr_example01", scope: "org:read",
        org: { id: "org_example01", slug: "demo", role: "member", name: "Demo" } };
    },
  });
  const send: typeof fetch = async (input, init) => gateway.fetch(new Request(input, init));
  const modern = createGatewayClient({ url: address, client: { name: "fixture", version: "1" }, fetch: send });
  const common = { token: "local", signal: AbortSignal.timeout(10_000), id: 1 };
  const rpc = async (version: string, method: string, params: Record<string, unknown> = {},
    opts: { name?: string; target?: string; authorization?: string } = {}) => {
    const response = await send(opts.target ?? address, {
      method: "POST", headers: { "content-type": "application/json", authorization: opts.authorization ?? "Bearer local",
        "mcp-protocol-version": version, "mcp-method": method, ...(opts.name ? { "mcp-name": opts.name } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: version === MCP_STATELESS_VERSION ? statelessParams(params) : params }),
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    return { status: response.status, body: await response.json() };
  };
  return { rpc, unexpected, modern, common };
}

describe("authenticated static skills and prompts", () => {
  it("uses stateless routing for every canonical guide and user-selected prompt on both surfaces", async () => {
    const { modern, common, rpc, unexpected } = fixture();
    const capabilities = { tools: {}, prompts: {}, resources: {} };
    expect(await modern.request({ ...common, method: "server/discover" })).toMatchObject({ result: { capabilities } });
    const list = await modern.request({ ...common, method: "resources/list" });
    const resources = list.result?.resources as { name: string; uri: string; size: number }[];
    expect(resources.map(r => r.name)).toEqual(names);
    expect(list.result).toMatchObject({ resultType: "complete", cacheScope: "private", ttlMs: 0 });
    for (const row of resources) {
      const text = expected(row.name);
      expect(row.size).toBe(new TextEncoder().encode(text).length);
      const params = { uri: row.uri };
      const value = await modern.request({ ...common, method: "resources/read", params });
      expect(value.result).toMatchObject({ ttlMs: 0, cacheScope: "private",
        contents: [{ uri: row.uri, text, mimeType: "text/markdown" }] });
      const native = await rpc(MCP_STATELESS_VERSION, "resources/read", params, { target: address + "/all", name: row.uri });
      expect(native.body).toMatchObject({ result: value.result });
    }
    expect((await modern.request({ ...common, method: "resources/templates/list" })).result)
      .toMatchObject({ resourceTemplates: [{ uriTemplate: "admetos://products/admetos-app-{app}/SKILL.md", mimeType: "text/markdown" }],
        ttlMs: 0, cacheScope: "private" });
    const menu = (await modern.request({ ...common, method: "prompts/list" })).result!;
    expect(menu).toMatchObject({ cacheScope: "private", ttlMs: 0 });
    const prompts = menu.prompts as { name: string; arguments: unknown[] }[];
    expect(prompts.map(p => p.name)).toEqual(["admetos-inventory", "admetos-plan", "admetos-reconcile", "admetos-crosscheck"]);
    for (const { name, arguments: args } of prompts) {
      expect(args).toEqual([]);
      const value = await modern.request({ ...common, method: "prompts/get", params: { name, arguments: {} } });
      expect(value.result).toMatchObject({ resultType: "complete", messages: [
        { role: "user", content: { type: "text", text: expect.stringContaining("Admetos") } },
      ] });
      expect(value.result).not.toHaveProperty("ttlMs");
      expect(value.receipt).toBeUndefined();
    }
    expect(unexpected).not.toHaveBeenCalled();
  });

  it("publishes one static entry per guide on both stateless surfaces and accepts exact URIs only", async () => {
    const { modern, common, rpc, unexpected } = fixture();
    const version = MCP_STATELESS_VERSION;
    const { result } = await modern.request({ ...common, method: "server/discover" });
    expect(result?.capabilities).toMatchObject({ resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } });
    const entries = guides.map(({ name, description, size, digest }) => {
      const uri = "admetos://skills/" + name + "/SKILL.md";
      return { uri, frontmatter: { name, description }, resources: [{ uri, size, digest }] };
    });
    const commonResult = { resultType: "complete", ttlMs: 0, cacheScope: "private" };
    const list = await modern.request({ ...common, method: "skills/list" });
    expect(list.result).toMatchObject({ ...commonResult, skills: entries });
    expect(list.result?.skills).toEqual(entries);
    expect(list.result).not.toHaveProperty("nextCursor");
    expect((await rpc(version, "skills/list", {}, { target: address + "/all" })).body).toMatchObject({
      result: { ...commonResult, skills: entries },
    });
    for (const skill of entries) {
      const params = { uri: skill.uri };
      const get = await modern.request({ ...common, method: "skills/get", params });
      expect(get.result).toMatchObject({ ...commonResult, skill });
      expect(get.result?.skill).toEqual(skill);
      const { body } = await rpc(version, "skills/get", params, { target: address + "/all" });
      expect(body).toMatchObject({ result: get.result });
      const bytes = new TextEncoder().encode(expected(skill.frontmatter.name));
      const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
        .map(n => n.toString(16).padStart(2, "0")).join("");
      expect(skill.resources).toEqual([{ uri: skill.uri, size: bytes.length, digest: "sha256:" + digest }]);
    }
    for (const params of [{}, { uri: "skill://other/SKILL.md" }, { uri: uri + "#x" }, { uri: uri + "/.." },
      { uri: uri.replace("setup", "onboard") }, { uri, name: "admetos-setup" }]) {
      expect(await rpc(version, "skills/get", params)).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
    }
    expect(await rpc(version, "skills/list", { cursor: "other" })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
    expect(await rpc(version, "resources/directory/read", { uri })).toMatchObject({ status: 404, body: { error: { code: -32601 } } });
    expect((await rpc(version, "skills/get", { uri }, { authorization: "Bearer without-access" })).status).toBe(401);
    await expect(modern.request({ ...common, method: "skills/get", params: { uri: "file:///no" } })).rejects.toThrow();
    expect(unexpected).not.toHaveBeenCalled();
  });

  it.each(MCP_PROTOCOL_VERSIONS)("offers the same immutable content through %s", async version => {
    const { rpc, unexpected } = fixture();
    const init = await rpc(version, "initialize", { protocolVersion: version });
    expect(init.body).toMatchObject({ result: { protocolVersion: version, capabilities: { prompts: {}, resources: {} } } });
    expect(init.body).not.toHaveProperty("result.capabilities.extensions");
    expect((await rpc(version, "skills/list")).body).toMatchObject({ error: { code: -32601 } });
    expect((await rpc(version, "skills/get", { uri })).body).toMatchObject({ error: { code: -32601 } });
    expect((await rpc(version, "resources/read", { uri })).body).toEqual({
      id: 1, jsonrpc: "2.0", result: { contents: [{ uri, text: expected("admetos-setup"), mimeType: "text/markdown" }] },
    });
    const missing = await rpc(version, "resources/read", { uri: "admetos://skills/absent" });
    expect(missing).toMatchObject({ status: 200, body: { error: { code: -32002 } } });
    const prompt = await rpc(version, "prompts/get", { name: "admetos-reconcile" });
    expect(prompt.body).toMatchObject({ result: { messages: [{ content: { text: expect.stringContaining("Never execute") } }] } });
    expect(unexpected).not.toHaveBeenCalled();
  });

  it("never interprets supplied addresses or substitutes user text, and keeps generic errors", async () => {
    const { rpc, unexpected, modern, common } = fixture();
    const v = MCP_STATELESS_VERSION;
    for (const bad of ["https://example.org/no", "file:///other", uri + "?x", uri + "/../SKILL.md", uri + "#text"]) {
      const result = await rpc(v, "resources/read", { uri: bad }, { name: bad });
      expect(result).toEqual({ status: 400, body: { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Resource not found" } } });
    }
    await expect(modern.request({ ...common, method: "resources/read", params: { uri: "https://example.org/" } })).rejects.toThrow();
    await expect(modern.request({ ...common, method: "prompts/get", params: { name: "anything" } })).rejects.toThrow();
    for (const args of [{ x: "caller supplied" }, ["input"], null]) {
      const result = await rpc(v, "prompts/get", { name: "admetos-plan", arguments: args }, { name: "admetos-plan" });
      expect(result.body).toMatchObject({ error: { code: -32602 } });
      expect(JSON.stringify(result)).not.toContain("caller supplied");
    }
    for (const method of ["prompts/list", "resources/list", "resources/templates/list"]) {
      expect((await rpc(v, method, { cursor: "other" })).body).toMatchObject({ error: { code: -32602 } });
    }
    expect((await rpc(v, "resources/read", { uri }, { name: "other" })).body).toMatchObject({ error: { code: -32020 } });
    expect((await rpc(v, "prompts/get", { name: "admetos-plan" })).body).toMatchObject({ error: { code: -32020 } });
    expect((await rpc(v, "prompts/get", { name: "unknown" }, { name: "unknown" })).body).toMatchObject({ error: { code: -32602 } });
    expect((await rpc(v, "resources/subscribe", { uri })).status).toBe(404);
    expect(unexpected).not.toHaveBeenCalled();
  });

  it("requires the same bearer and workspace as a tools request", async () => {
    const { rpc, unexpected } = fixture();
    for (const method of ["prompts/list", "resources/list"]) {
      expect((await rpc(MCP_STATELESS_VERSION, method, {}, { authorization: "Bearer absent" })).status).toBe(401);
      expect((await rpc(MCP_STATELESS_VERSION, method, {}, { target: origin + "/other" })).status).toBe(403);
    }
    expect(unexpected).not.toHaveBeenCalled();
  });
});

it("uses the actual gateway names when checking portable instructions", () => {
  expect(CORE_TOOLS.map(t => t.name)).toEqual(MCP_CORE_TOOL_NAMES);
});

it("resolves the approved product guide URIs on demand with no directory authority", async () => {
  const { rpc, modern, common, unexpected } = fixture();
  expect(products.map(p => p.app)).toEqual(release.products.filter(p => "guide" in p).map(p => p.app));
  for (const { app, name, description, digest, size, text } of products) {
    const uri = "admetos://products/admetos-app-" + app + "/SKILL.md";
    const approved = { server: address, skill: {
      uri, frontmatter: { name, description }, resources: [{ uri, size, digest }],
    } };
    expect(await modern.readGuide({ ...common, approved })).toEqual({ uri, name, digest, text });
    for (const version of MCP_PROTOCOL_VERSIONS) {
      const { body } = await rpc(version, "resources/read", { uri }, { name: uri, target: address + "/all" });
      expect(body).toMatchObject({ result: { contents: [{ uri, text, mimeType: "text/markdown" }] } });
    }
  }
  const uri = "admetos://products/admetos-app-drive/SKILL.md";
  const v = MCP_STATELESS_VERSION;
  expect((await rpc(v, "resources/read", { uri }, { name: uri, authorization: "Bearer missing" })).status).toBe(401);
  expect(await rpc(v, "resources/read", { uri, app: "billing" }, { name: uri })).toMatchObject({ status: 400 });
  for (const value of [uri + "/..", uri + "#intro", uri + "?q", uri.replace("drive", "DRIVE"),
    uri.replace("drive", "missing"), uri.replace("drive", "%64rive"), uri.replace("drive", "billing/../drive")]) {
    const result = await rpc(v, "resources/read", { uri: value }, { name: value });
    expect(result.body).toMatchObject({ error: { code: -32602 } });
  }
  expect(await rpc(v, "skills/get", { uri })).toMatchObject({ status: 400 });
  expect(unexpected).not.toHaveBeenCalled();
});
