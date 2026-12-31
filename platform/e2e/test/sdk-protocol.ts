// Real client transports, with only the HTTP hop replaced by the gateway Worker.
import { expect } from "vitest";
import { MCP_ORIGIN, toolErrorDetails } from "@admetos/contracts";
import { Client as Client1 } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as Http1 } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Client as Client2, StreamableHTTPClientTransport as Http2 } from "@modelcontextprotocol/client";

type Submit = { urn: string; requestId: string; version: number; value: { text: string } };

export async function compareClients(
  gateway: { fetch(req: Request): Promise<Response> }, token: string, save: Submit, receipt: unknown,
) {
  const url = new URL(MCP_ORIGIN + "/acme/all");
  const revision = "2026-07-28";
  for (const kind of ["v1", "v2-legacy", "v2-auto", "v2-pin"] as const) {
    const modern = kind === "v2-auto" || kind === "v2-pin";
    const methods: string[] = [];
    const hop: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      expect(req.url).toBe(url.href);
      expect(req.headers.get("authorization") === "Bearer " + token).toBe(true);
      if (req.method === "POST") {
        const { method, params } = await req.clone().json() as { method: string; params?: { name?: string } };
        methods.push(method);
        if (modern) {
          expect(req.headers.get("mcp-method")).toBe(method);
          expect(req.headers.get("mcp-protocol-version")).toBe(revision);
          expect(req.headers.get("mcp-name")).toBe(params?.name ?? null);
        }
      }
      return gateway.fetch(req);
    };
    const init = { fetch: hop, requestInit: { headers: { authorization: "Bearer " + token } } };
    const identity = { name: "sdk-review", version: "1" };
    const a = new Client1(identity);
    const b = new Client2(identity, { versionNegotiation: { mode: kind === "v2-pin" ? { pin: revision } :
      kind === "v2-auto" ? "auto" : "legacy" } });
    const client = kind === "v1" ? a : b;
    try {
      if (kind === "v1") await a.connect(new Http1(url, init));
      else {
        await b.connect(new Http2(url, init));
        expect(b.getNegotiatedProtocolVersion()).toBe(modern ? revision : "2025-11-25");
      }
      expect(client.getServerVersion()?.name).toBe("admetos");
      const listed = await client.listTools();
      expect(listed.tools.some(t => t.name === "fieldnotes_save")).toBe(true);
      const read = await client.callTool({ name: "fieldnotes_get", arguments: { urn: save.urn } });
      expect(read.structuredContent).toEqual({ version: 1, value: save.value });
      const replay = await client.callTool({ name: "fieldnotes_save", arguments: save });
      expect(replay.structuredContent).toEqual(receipt);
      const failure = await client.callTool({ name: "fieldnotes_save", arguments: { ...save, value: { text: "different" } } });
      expect(failure.isError).toBe(true);
      expect(failure.structuredContent).toBeUndefined();
      expect(toolErrorDetails(failure)).toEqual({ error: { code: "conflict" } });
      expect(methods).toEqual([
        ...(modern ? ["server/discover"] : ["initialize", "notifications/initialized"]),
        "tools/list", "tools/call", "tools/call", "tools/call",
      ]);
    } finally { await client.close(); }
  }
}
