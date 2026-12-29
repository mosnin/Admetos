import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Client as Modern, StreamableHTTPClientTransport as Http } from "@modelcontextprotocol/client";
import { StdioClientTransport as Process } from "@modelcontextprotocol/client/stdio";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createGatewayClient, type GatewayGuide } from "@admetos/sdk/mcp-client";
import { CORE_TOOLS, createGateway } from "@admetos/mcp/src/gateway.js";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { once } from "node:events";

const origin = "https://gateway.example.invalid/mcp/workspaces";
const url = origin + "/acme";
const unused = async (): Promise<never> => { throw Error("No external requests in the SDK test"); };
function fixture() {
  let trades = 0;
  const gateway = createGateway({
    origin, issuer: "https://accounts.example.invalid", fetch: unused, resolve: unused, log: () => undefined,
    accounts: {
      catalog: async () => [], exchange: unused, graphToken: unused,
      accessKeyToken: async () => { trades++; return { access_token: "test-only" }; },
    },
    verify: async token => {
      if (token !== "test-only") throw Error("Invalid fixture");
      return { kind: "person", sub: "usr_test0001", scope: "context:read", org: { id: "org_acme0001", slug: "acme", name: "Acme", role: "owner" } };
    },
  });
  return { gateway, trades: () => trades };
}

async function run(transport: StdioClientTransport | StreamableHTTPClientTransport) {
  const client = new Client({ name: "admetos-integration-test", version: "1.0.0" });
  try {
    await client.connect(transport);
    expect(client.getServerVersion()?.name).toBe("admetos");
    expect(client.getServerCapabilities()).toMatchObject({ tools: {}, prompts: {}, resources: {} });
    const { resources } = await client.listResources();
    expect(resources.map(r => r.name)).toEqual([
      "admetos-setup", "admetos-discover", "admetos-context", "admetos-operate", "admetos-change", "admetos-recover", "admetos-workflows",
    ]);
    expect((await client.listResourceTemplates()).resourceTemplates).toMatchObject([
      { name: "admetos-product-guide", uriTemplate: "admetos://products/admetos-app-{app}/SKILL.md" },
    ]);
    const uri = "admetos://products/admetos-app-drive/SKILL.md";
    const text = await readFile(new URL("../../integrations/mcp/products/admetos-app-drive/SKILL.md", import.meta.url), "utf8");
    expect((await client.readResource({ uri })).contents).toEqual([{ uri, mimeType: "text/markdown", text }]);
    for (const { name, uri, size } of resources) {
      const text = await readFile(new URL("../../integrations/mcp/skills/" + name + "/SKILL.md", import.meta.url), "utf8");
      const guide = await client.readResource({ uri });
      expect(guide.contents).toEqual([{ uri, mimeType: "text/markdown", text }]);
      expect(size).toBe(Buffer.byteLength(text));
    }
    const { prompts } = await client.listPrompts();
    expect(prompts.map(p => p.name)).toEqual(["admetos-inventory", "admetos-plan", "admetos-reconcile", "admetos-crosscheck"]);
    const plan = await client.getPrompt({ name: "admetos-plan", arguments: {} });
    expect(plan.messages).toMatchObject([{ role: "user", content: { type: "text", text: expect.stringContaining("Stop at the plan") } }]);
    const tools = await client.listTools();
    expect(tools.tools.map(t => t.name)).toEqual(CORE_TOOLS.map(t => t.name));
    const result = await client.callTool({ name: "admetos_search", arguments: {} });
    expect(result.structuredContent).toMatchObject({ apps: [] });
    expect(result.isError).not.toBe(true);
  } finally {
    await client.close();
  }
}

/** A real second implementation must select the current protocol itself.
 * Let its extension parse the YAML and verify the bytes before comparison. */
async function modern(transport: Process | Http, approved?: Parameters<SkillsClient["read"]>[0]) {
  const client = new Modern({ name: "admetos-client-test", version: "2.6.0" }, {
    versionNegotiation: { mode: "auto" }, enforceStrictCapabilities: true,
  });
  try {
    await client.connect(transport);
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates).toMatchObject([{ uriTemplate: "admetos://products/admetos-app-{app}/SKILL.md" }]);
    const guides = new URL("../../integrations/mcp/products/admetos-app-drive/SKILL.md", import.meta.url);
    const uri = "admetos://products/admetos-app-drive/SKILL.md";
    const loaded = await client.readResource({ uri });
    expect(loaded.contents).toEqual([{ uri, mimeType: "text/markdown", text: await readFile(guides, "utf8") }]);
    const skills = new SkillsClient(client);
    expect(skills.supported).toBe(true);
    expect(skills.directoryRead).toBe(false);
    if (approved) {
      const file = await skills.read(approved);
      expect(file.verified).toBe(true);
      expect(Buffer.from(file.bytes)).toEqual(await readFile(guides));
    }
    const listing = await skills.list();
    expect(listing).toMatchObject({ invalid: [], cacheScope: "private", ttlMs: 0 });
    expect(listing.skills.map(s => s.frontmatter.name)).toEqual([
      "admetos-setup", "admetos-discover", "admetos-context", "admetos-operate", "admetos-change", "admetos-recover", "admetos-workflows",
    ]);
    for (const entry of listing.skills) {
      const item = await skills.get(entry.uri);
      expect(item).toMatchObject({ skill: entry, cacheScope: "private", ttlMs: 0 });
      const file = await skills.read(item.skill);
      expect(file.verified).toBe(true);
      expect(file.frontmatter).toEqual(entry.frontmatter);
      const source = new URL("../../integrations/mcp/skills/" + entry.frontmatter.name + "/SKILL.md", import.meta.url);
      expect(Buffer.from(file.bytes)).toEqual(await readFile(source));
    }
    // A host holding an earlier approval must reject changed content,
    // different metadata or another file. A read alone confers no approval.
    const held = listing.skills[0]!;
    if (!Array.isArray(held.resources) || held.resources.length !== 1) throw Error("Expected one static guide");
    const file = held.resources[0]!;
    const mismatch = { ...file, digest: "sha256:" + "0".repeat(64) };
    await expect(skills.read({ ...held, resources: [mismatch] })).rejects.toMatchObject({ reason: "digest" });
    await expect(skills.read({ ...held, resources: [{ ...file, size: file.size + 1 }] })).rejects.toMatchObject({ reason: "size" });
    await expect(skills.read({ ...held, frontmatter: { ...held.frontmatter, description: "Previous description" } }))
      .rejects.toMatchObject({ reason: "frontmatter" });
    await expect(skills.read(held, "previous.md")).rejects.toMatchObject({ reason: "unlisted" });
    expect((await client.listPrompts()).prompts).toHaveLength(4);
    expect((await client.getPrompt({ name: "admetos-plan" })).messages[0]?.role).toBe("user");
    const tools = await client.listTools();
    expect(tools.tools.map(t => t.name)).toEqual(CORE_TOOLS.map(t => t.name));
    const call = await client.callTool({ name: "admetos_search", arguments: {} });
    expect(call).toMatchObject({ structuredContent: { apps: [] } });
  } finally {
    await client.close();
  }
}

describe("official TypeScript MCP clients", () => {
  it("uses Streamable HTTP through a path-mounted gateway", async () => {
    const w = fixture();
    await run(new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: "Bearer test-only" } },
      fetch: async (input, init) => w.gateway.fetch(new Request(input, init)),
    }));
    await modern(new Http(new URL(url), {
      requestInit: { headers: { authorization: "Bearer test-only" } },
      fetch: async (input, init) => w.gateway.fetch(new Request(input, init)),
    }));
    expect(w.trades()).toBe(0);
  });

  it("spawns the generated stdio bridge and forwards its frames to the gateway", async () => {
    const w = fixture();
    const root = await mkdtemp(join(tmpdir(), "admetos-mcp-"));
    const out = join(root, "clients");
    const server = createServer(async (req, res) => {
      try {
        let body = "";
        for await (const chunk of req) body += chunk;
        const headers = new Headers();
        for (let i = 0; i < req.rawHeaders.length; i += 2) headers.set(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
        const answer = await w.gateway.fetch(new Request(url, { headers, method: "POST", body }));
        res.writeHead(answer.status, Object.fromEntries(answer.headers.entries()));
        res.end(await answer.text());
      } catch { res.writeHead(500).end(); }
    });
    try {
      const builder = fileURLToPath(new URL("../../integrations/mcp/build.mjs", import.meta.url));
      execFileSync(process.execPath, [builder, "--workspace", "acme", "--base", origin, "--issuer", "https://accounts.example.invalid",
        "--product", "drive", "--out", out]);
      const index = JSON.parse(await readFile(join(out, "http/guides.json"), "utf8"));
      expect(index.server).toBe(url);
      expect(index.skills).toHaveLength(8);
      const workflows = JSON.parse(await readFile(join(out, "http/workflows.json"), "utf8"));
      expect(workflows.server).toBe(index.server);
      expect(workflows.workflows).toEqual(JSON.parse(await readFile(
        new URL("../../integrations/mcp/workflows.lock.json", import.meta.url), "utf8")));
      const api = createGatewayClient({ url, client: { name: "approved-kit", version: "1" },
        fetch: async (input, init) => w.gateway.fetch(new Request(input, init)) });
      for (const skill of index.skills) {
        const approved: GatewayGuide = { server: index.server, skill };
        const file = await api.readGuide({ token: "test-only", signal: AbortSignal.timeout(5000), approved });
        expect(file.text).toBe(await readFile(join(out, "portable/skills", file.name, "SKILL.md"), "utf8"));
      }
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const addr = server.address();
      if (!addr || typeof addr === "string") throw Error("Missing loopback address");
      // Override only the injected test transport. No real access key,
      // system credentials, public traffic or TLS override is involved.
      const module = pathToFileURL(join(out, "stdio/bridge.mjs")).href;
      const code = `import { serve } from ${JSON.stringify(module)};
        await serve(process.stdin, process.stdout, "amk_" + "x".repeat(40), (endpoint, init) => {
          if (endpoint !== ${JSON.stringify(url)}) throw Error("Unexpected destination");
          return fetch("http://127.0.0.1:${addr.port}/fixture", init);
        });`;
      const cmd = { command: process.execPath, args: ["--input-type=module", "--eval", code] };
      await run(new StdioClientTransport(cmd));
      await modern(new Process(cmd), index.skills.at(-1));
      expect(w.trades()).toBeGreaterThanOrEqual(3);
    } finally {
      server.close();
      server.closeAllConnections();
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
