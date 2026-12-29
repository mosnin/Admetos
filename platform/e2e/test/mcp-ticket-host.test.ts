import { expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Client as Modern } from "@modelcontextprotocol/client";
import { StdioClientTransport as Process } from "@modelcontextprotocol/client/stdio";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { MCP_ORIGIN, McpReadBudgetCheck, McpReadGroup } from "@admetos/contracts";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Json, world } from "./mcp-products-world.js";
import { issue, names, reads } from "./mcp-issue-fixture.js";

const serverURL = MCP_ORIGIN + "/acme";
const skill = "admetos-ticket-reads";
const uri = "admetos://skills/" + skill + "/SKILL.md";
const menu = ["admetos_search", "admetos_describe", "admetos_read", "admetos_read_group"];

// Parse real structured content with the same strict contracts as the SDK.
async function exercise(call: (name: string, args: Json) => Promise<unknown>, sent: string[]) {
  const before = sent.length;
  for (const request of [
    { name: names[0]!, args: {} }, { name: "admetos_read", args: reads[0]! },
    { name: "admetos_read_group", args: { reads } }, { name: "admetos_change", args: {} },
  ]) {
    await expect(call(request.name, request.args)).rejects.toThrow(/Request not sent/);
  }
  expect(sent).toHaveLength(before);
  const report = McpReadBudgetCheck.parse(await call("admetos_search", { reads: names, includeReadBudget: true }));
  expect(report).toMatchObject({ readCheck: 3, complete: true, fits: true, reads: names.map(name => ({ name })) });
  const group = McpReadGroup.parse(await call("admetos_read_group", {
    reads: reads.map((read, i) => {
      const row = report.reads[i];
      if (row?.state !== "listed") throw Error("Missing reviewed read");
      return { ...read, ifReadMatches: row.ifReadMatches };
    }),
    requireAllTickets: true,
  }));
  expect(group).toMatchObject({ status: "returned", complete: true, outcomes: names.map(name => ({ name, state: "success" })) });
  expect(sent.slice(before)).toEqual(["admetos_search", "admetos_read_group"]);
}

it("operates the generated ticket client over stdio with both official SDKs and one shared allowance", async () => {
  const w = await world(false, true);
  const root = await mkdtemp(join(tmpdir(), "admetos-ticket-"));
  const out = join(root, "clients");
  const sent: string[] = [];
  const server = createServer();
  try {
    const gateway = w.fresh(true, "credential", w.accountsFetch, true, undefined, true, "guarded");
    const token = await issue(w, "pool", 4);
    // A generated child only sees a dummy. Exchange it for the test
    // credential in the in-memory gateway fixture on the loopback listener.
    server.on("request", async (req, res) => {
      try {
        if (req.url !== "/fixture" || req.method !== "POST" ||
            req.headers.authorization !== "Bearer amk_" + "x".repeat(40)) {
          res.writeHead(403).end();
          return;
        }
        let body = "";
        for await (const chunk of req) body += chunk;
        const request = JSON.parse(body);
        sent.push(request.method === "tools/call" ? request.params.name : request.method);
        const headers = new Headers();
        for (let i = 0; i < req.rawHeaders.length; i += 2) headers.set(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
        headers.set("authorization", "Bearer " + token);
        const answer = await gateway.fetch(new Request(serverURL, { headers, method: "POST", body }));
        res.writeHead(answer.status, Object.fromEntries(answer.headers.entries()));
        res.end(await answer.text());
      } catch { res.writeHead(500).end(); }
    });

    const builder = fileURLToPath(new URL("../../integrations/mcp/build.mjs", import.meta.url));
    execFileSync(process.execPath, [builder, "--workspace", "acme", "--profile", "ticketed", "--out", out]);
    const index = JSON.parse(await readFile(join(out, "http/guides.json"), "utf8"));
    const content = await readFile(join(out, "portable/skills", skill, "SKILL.md"), "utf8");
    expect(index.server).toBe(serverURL);
    expect(index.skills).toEqual([expect.objectContaining({ uri })]);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("No loopback listener");
    const bridge = pathToFileURL(join(out, "stdio/bridge.mjs")).href;
    const code = `import { serve } from ${JSON.stringify(bridge)};
      await serve(process.stdin, process.stdout, "amk_" + "x".repeat(40), (endpoint, init) => {
        if (endpoint !== ${JSON.stringify(serverURL)}) throw Error("Unexpected destination");
        return fetch("http://127.0.0.1:${addr.port}/fixture", init);
      });`;
    const cmd = { command: process.execPath, args: ["--input-type=module", "--eval", code] };
    const client = { name: "admetos-ticket-test", version: "1.0.0" };
    const legacy = new Client(client);
    try {
      await legacy.connect(new StdioClientTransport(cmd));
      expect((await legacy.listResources()).resources.map(r => r.uri)).toEqual([uri]);
      expect((await legacy.readResource({ uri })).contents).toEqual([{ uri, mimeType: "text/markdown", text: content }]);
      expect((await legacy.listResourceTemplates()).resourceTemplates).toEqual([]);
      expect((await legacy.listPrompts()).prompts.map(p => p.name)).toEqual(["admetos-inventory"]);
      expect((await legacy.getPrompt({ name: "admetos-inventory" })).messages[0]?.role).toEqual("user");
      const { tools, nextCursor } = await legacy.listTools();
      expect(nextCursor).toBeUndefined();
      expect(tools.map(t => t.name)).toEqual(menu);
      expect(tools[2]?.inputSchema.required).toContain("ifReadMatches");
      await exercise(async (name, args) => (await legacy.callTool({ name, arguments: args })).structuredContent, sent);
    } finally { await legacy.close(); }
    expect(w.policy.requests).toHaveLength(2);

    const modern = new Modern(client, { versionNegotiation: { mode: "auto" }, enforceStrictCapabilities: true });
    try {
      await modern.connect(new Process(cmd));
      expect(modern.getNegotiatedProtocolVersion()).toBe("2026-07-28");
      const skills = new SkillsClient(modern);
      const listing = await skills.list();
      expect(listing).toMatchObject({ invalid: [], cacheScope: "private", ttlMs: 0 });
      expect(listing.skills).toEqual(index.skills);
      expect((await skills.get(uri)).skill).toEqual(index.skills[0]);
      const file = await skills.read(index.skills[0]);
      expect(file.verified).toBe(true);
      expect(Buffer.from(file.bytes).toString()).toBe(content);
      expect((await modern.listTools()).tools.map(t => t.name)).toEqual(menu);
      await exercise(async (name, args) => (await modern.callTool({ name, arguments: args })).structuredContent, sent);
    } finally { await modern.close(); }
    expect(sent).toEqual(expect.arrayContaining(["initialize", "server/discover"]));
    expect(w.policy.requests).toHaveLength(4);
    const results = w.seen.filter(t => t.method === "tools/call").length;
    expect(results).toBe(4);
    const after = await gateway.fetch(new Request(serverURL, {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json",
        accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }));
    expect(after.status).toBe(401);
    if (process.env.MCP_EVIDENCE) console.log("MCP_TICKET_CLIENT_HOST " + JSON.stringify({
      sent, results, spent: w.policy.requests.length, after: after.status,
    }));
  } finally {
    server.close();
    server.closeAllConnections();
    w.sqlite.close();
    await rm(root, { recursive: true, force: true });
  }
}, 45_000);
