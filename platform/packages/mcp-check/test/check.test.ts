import { describe, expect, it } from "vitest";
import { formatMcpCheck, readToolsFromManifest, runMcpCheck, type McpCheckOptions } from "../src/index.js";

/** A small MCP server as a fetch handler: one read that needs an argument, one write, scopes on the write. */
function server(opts: { auth?: boolean; schemaField?: string; readFails?: boolean; instructions?: string | null } = {}) {
  const tools = [
    {
      name: "get_note",
      description: "Read a note",
      inputSchema: { type: "object", properties: { id: { type: "string" }, ...(opts.schemaField ? { [opts.schemaField]: { type: "string" } } : {}) }, required: ["id"] },
      annotations: { readOnlyHint: true },
    },
    { name: "add_note", description: "Add a note", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  ];
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    const auth = req.headers.get("authorization");
    if (opts.auth !== false) {
      if (!auth) return Response.json({ error: "unauthorized" }, { status: 401, headers: { "www-authenticate": 'Bearer resource_metadata="https://notes.test/.well-known/oauth-protected-resource"' } });
      if (auth !== "Bearer good" && auth !== "Bearer read-only") return Response.json({ error: "invalid_token" }, { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } });
    }
    const msg = (await req.json()) as { id?: number; method: string; params?: { name?: string; arguments?: { id?: string } } };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const ok = (result: unknown) => Response.json({ jsonrpc: "2.0", id: msg.id, result });
    switch (msg.method) {
      case "initialize":
        return ok({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" }, ...(opts.instructions === null ? {} : { instructions: opts.instructions ?? "Read a note before you add one." }) });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools });
      case "tools/call":
        if (msg.params?.name === "add_note" && auth === "Bearer read-only")
          return Response.json({ error: "insufficient_scope" }, { status: 403, headers: { "www-authenticate": 'Bearer error="insufficient_scope", scope="notes:write"' } });
        if (opts.readFails) return ok({ content: [{ type: "text", text: "no such note" }], isError: true });
        return ok({ content: [{ type: "text", text: `note ${msg.params?.arguments?.id}` }] });
      default:
        return Response.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
    }
  }) as typeof fetch;
}

const SNAPSHOT = new URL("./fixtures/notes.json", import.meta.url).pathname;
const options = (handler: typeof fetch, extra: Partial<McpCheckOptions> = {}): McpCheckOptions => ({
  name: "notes",
  target: { url: "https://notes.test/mcp", fetch: handler, token: "good" },
  fixtures: { get_note: { id: "n1" } },
  snapshot: { path: SNAPSHOT },
  auth: { forbidden: { token: "read-only", why: "a token without notes:write", method: "tools/call", params: { name: "add_note", arguments: { text: "x" } } } },
  protocol: false,
  ...extra,
});

describe("runMcpCheck", () => {
  it("passes a conforming server, MCPJam's protocol suite included", { timeout: 60_000 }, async () => {
    const report = await runMcpCheck(options(server(), { protocol: {} }));
    expect(report.failures, formatMcpCheck(report)).toEqual([]);
    const ids = report.results.filter((r) => !r.skipped).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(["initialize", "tools/list", "read-tool.get_note", "surface.snapshot", "auth.missing-token-401", "auth.invalid-token-401", "auth.forbidden-403", "protocol.tools-input-schemas-valid"]));
  });

  it("fails when the tool surface changes and the snapshot was not updated", async () => {
    const report = await runMcpCheck(options(server({ schemaField: "format" })));
    expect(report.failures.join("\n")).toMatch(/^surface\.snapshot: the tool surface changed: tools get_note modified \(inputSchema\)/m);
  });

  it("fails when the server's instructions change, and keeps only a digest of them", async () => {
    const report = await runMcpCheck(options(server({ instructions: "Add notes freely." })));
    expect(report.failures.join("\n")).toMatch(/^surface\.snapshot: the tool surface changed: instructions changed \(sha256 or length\)/m);
    const none = await runMcpCheck(options(server({ instructions: null })));
    expect(none.failures.join("\n")).toMatch(/instructions changed/);
    const NODE_FS = "node:fs/promises";
    const { readFile } = (await import(/* @vite-ignore */ NODE_FS)) as { readFile(p: string, e: "utf8"): Promise<string> };
    const saved = JSON.parse(await readFile(SNAPSHOT, "utf8")) as { instructions: { sha256: string; length: number } };
    expect(saved.instructions).toEqual({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), length: "Read a note before you add one.".length });
    expect(JSON.stringify(saved)).not.toContain("before you add");
  });

  it("fails a read tool with required arguments and no fixture, and a read that answers isError", async () => {
    expect((await runMcpCheck(options(server(), { fixtures: {} }))).failures).toContain("read-tool.get_note: needs a fixture (required: id)");
    expect((await runMcpCheck(options(server({ readFails: true })))).failures).toContain("read-tool.get_note: answered isError: no such note");
    const expected = await runMcpCheck(options(server({ readFails: true }), { toolErrorsExpected: { get_note: "the fake store is empty" } }));
    expect(expected.failures).toEqual([]);
  });

  it("fails a server that answers without a token", async () => {
    const report = await runMcpCheck(options(server({ auth: false })));
    expect(report.failures).toEqual(["auth.missing-token-401: no token: 200, no WWW-Authenticate", "auth.invalid-token-401: a token that is not one: 200"]);
  });

  it("takes the reads from a manifest's declarations", () => {
    expect(readToolsFromManifest({ mcp: { tools: [{ name: "get_note", effect: "read" }, { name: "add_note", effect: "write" }] } })).toEqual(["get_note"]);
  });
});
