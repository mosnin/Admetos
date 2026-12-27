import { ACCEPT_CREDENTIAL_META, MCP_STATELESS_VERSION } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import { createGatewayClient } from "../src/mcp-client.js";

const url = "https://admetos.example/mcp/workspaces/acme/all";
const client = { name: "notes", version: "1.0.0" };
const signal = () => AbortSignal.timeout(3000);
const call = () => ({
  token: "test-bearer", id: 1, signal: signal(), method: "tools/call" as const,
  params: { name: "notes_get_note", arguments: { id: "abc" }, _meta: { [ACCEPT_CREDENTIAL_META]: true } },
});
const result = (id = 1, extra = {}) => Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...extra } });

describe("the first-party gateway client", () => {
  it("only inspects operations, rejects inconsistent evidence and supplies its own guidance", async () => {
    const requests: Request[] = [];
    const data = { app: "notes", name: "notes_put.note", requiresIdempotencyKey: true };
    const normal = { state: "submitted", productState: "complete", assessment: "product_acknowledged",
      guidance: "remote text", retentionDays: 30, retrySafe: false };
    let wire: unknown = { ...data, operation: normal };
    const api = createGatewayClient({ url, client, fetch: async (url, init) => {
      requests.push(new Request(url, init));
      return result(1, { structuredContent: wire });
    } });
    const query = { name: "D_notes_put_note", idempotencyKey: "intent-1", signal: signal(), token: "test" };
    const evidence = await api.inspectOperation(query);
    expect(evidence.assessment).toBe("product_acknowledged");
    expect(evidence.guidance).not.toContain("remote text");
    expect(requests).toHaveLength(1);
    expect(await requests[0]!.json()).toMatchObject({ method: "tools/call", params: {
      name: "admetos_describe", arguments: { name: query.name, idempotencyKey: "intent-1", checkProduct: true },
    } });
    for (const bad of [{ ...query, name: "admetos_call" }, { ...query, idempotencyKey: "" }]) {
      await expect(api.inspectOperation(bad)).rejects.toThrow();
    }
    expect(requests).toHaveLength(1);
    for (const changed of [{ retrySafe: true }, { assessment: "acknowledged" }, { digest: "do not leak" }, { productState: "absent" }]) {
      wire = { ...data, operation: { ...normal, ...changed } };
      await expect(api.inspectOperation(query)).rejects.toThrow(/Unconfirmed/);
    }
    wire = { ...data, app: "another", operation: normal };
    await expect(api.inspectOperation(query)).rejects.toThrow(/unavailable/);
    expect(requests).toHaveLength(6);
  });

  it("sends one stateless request, binds routing headers and keeps the host's credential choice", async () => {
    const seen: Request[] = [];
    const api = createGatewayClient({ url, client, fetch: async (input, init) => {
      seen.push(new Request(input, init));
      return result();
    } });
    expect((await api.request(call())).status).toBe(200);
    expect(seen).toHaveLength(1);
    const req = seen[0]!;
    expect(req.redirect).toBe("manual");
    expect(req.headers.get("mcp-name")).toBe("notes_get_note");
    expect(req.headers.get("mcp-method")).toBe("tools/call");
    expect(req.headers.get("mcp-protocol-version")).toBe(MCP_STATELESS_VERSION);
    expect(req.headers.get("authorization")).toBe("Bearer test-bearer");
    expect(await req.json()).toMatchObject({ id: 1, params: { _meta: {
      [ACCEPT_CREDENTIAL_META]: false, "io.modelcontextprotocol/clientInfo": client,
    } } });
  });

  it("refuses unsafe addresses and malformed requests before sending credentials", async () => {
    for (const endpoint of ["http://a.example/acme", "https://user:a@example.com/acme", url + "?token=q", url + "#x", "https://example.com"]) {
      expect(() => createGatewayClient({ client, url: endpoint })).toThrow();
    }
    let sends = 0;
    const api = createGatewayClient({ url, client, fetch: async () => { sends++; return result(); } });
    for (const params of [{ name: "bad name" }, { name: "notes_get_note", arguments: { data: "x".repeat(1024 * 1024) } }]) {
      await expect(api.request({ ...call(), params })).rejects.toThrow();
    }
    await expect(api.request({ ...call(), signal: AbortSignal.abort() })).rejects.toThrow();
    expect(sends).toBe(0);
  });

  it("never retries interrupted, unmatched or incomplete responses", async () => {
    for (const response of [
      () => result(2),
      () => result(1, { resultType: "incomplete" }),
      () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -1, message: "" }, result: {} }),
      () => new Response("{"),
      () => new Response("{}", { headers: { "content-length": "9000000" } }),
      () => { throw new TypeError("connection lost"); },
    ]) {
      let sends = 0;
      const api = createGatewayClient({ url, client, fetch: async () => { sends++; return response(); } });
      await expect(api.request(call())).rejects.toThrow();
      expect(sends).toBe(1);
    }
    const redirect = createGatewayClient({ url, client, fetch: async () => Response.redirect("https://elsewhere.example/", 307) });
    expect(await redirect.request(call())).toEqual({ status: 307 });
  });

  it("stops on a repeated cursor even on empty pages", async () => {
    let calls = 0;
    const api = createGatewayClient({ url, client, fetch: async () => result(++calls, { tools: [], nextCursor: "p" }) });
    const pages = api.pages("test-bearer", signal());
    expect((await pages.next()).done).toBe(false);
    await expect(pages.next()).rejects.toThrow("cursor");
    expect(calls).toBe(2);
  });
});
describe("operator-pinned agent guidance", () => {
  const uri = "admetos://products/admetos-app-drive/SKILL.md";
  const frontmatter = { name: "admetos-app-drive", description: "Use this approved guide for Drive." };
  const text = "---\nname: " + frontmatter.name + "\ndescription: " + frontmatter.description + "\n---\n\n# Drive\n\nRésumé\n";
  const bytes = new TextEncoder().encode(text);
  const file = { uri, text, mimeType: "text/markdown" };
  const approved = async () => {
    const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const digest = "sha256:" + Array.from(sum, n => n.toString(16).padStart(2, "0")).join("");
    return { server: url, skill: { uri, frontmatter: { ...frontmatter }, resources: [{ uri, digest, size: bytes.length }] } };
  };
  const input = { token: "local", signal: new AbortController().signal };
  const reply = { ttlMs: 0, cacheScope: "private", contents: [file] };

  it("checks an exact workspace and skill before I/O, snapshots the pin and returns only verified fields", async () => {
    let count = 0;
    const selected = await approved();
    const expected = { uri, name: frontmatter.name, digest: selected.skill.resources[0]!.digest, text };
    const api = createGatewayClient({ url, client, fetch: async (address, init) => {
      count++;
      const req = new Request(address, init);
      expect(req.url).toBe(url);
      expect(req.headers.get("mcp-name")).toBe(uri);
      expect(await req.json()).toMatchObject({ method: "resources/read", params: { uri } });
      selected.skill.resources[0]!.digest = "sha256:" + "0".repeat(64);
      selected.skill.frontmatter.name = "unrelated";
      return result(1, { ...reply, _meta: { extra: "ignored" } });
    } });
    for (const change of [
      { server: url.replace("/all", "") }, { server: url + "/" }, { server: url.replace("acme", "test") },
    ]) await expect(api.readGuide({ ...input, approved: { ...selected, ...change } })).rejects.toThrow(/approval/);
    const pin = selected.skill.resources[0]!;
    for (const change of [
      { uri: "https://example.invalid/" }, { uri: uri + "?name=x" }, { uri: uri.replace("drive", "..") },
      { resources: [] }, { resources: [pin, pin] }, { resources: [{ ...pin, uri: "other" }] },
      { resources: [{ ...pin, size: 16385 }] }, { resources: [{ ...pin, digest: "malformed" }] },
      { frontmatter: { ...frontmatter, name: "admetos-app-billing" } }, { frontmatter: { ...frontmatter, extra: "commands" } },
    ]) await expect(api.readGuide({ ...input, approved: { server: url, skill: { ...selected.skill, ...change } } })).rejects.toThrow(/approval/);
    await expect(api.request({ ...input, method: "skills/get", params: { uri }, id: 1 })).rejects.toThrow(/URI/);
    expect(count).toBe(0);
    expect(await api.readGuide({ ...input, approved: selected })).toEqual(expected);
    expect(count).toBe(1);
  });

  it("rejects a changed file, cached response or mixed content without passing text to the host", async () => {
    const pin = await approved();
    for (const entry of [
      { ttlMs: 1 }, { cacheScope: "public" }, { contents: [] }, { contents: [file, file] },
      ...[
        { uri: "admetos://products/admetos-app-candor/SKILL.md" }, { uri: uri + "#section" }, { mimeType: "text/html" },
        { text: text + "x" }, { text: text.replace("Drive\n", "Files\n") }, { text: text.replace("Résumé", "Cancel") },
        { text: text.replace("approved", "modified") }, { blob: "payload" },
      ].map(change => ({ contents: [{ ...file, ...change }] })),
    ]) {
      const api = createGatewayClient({ url, client, fetch: async () => result(1, { ...reply, ...entry }) });
      await expect(api.readGuide({ ...input, approved: pin })).rejects.toThrow(/^Unverified Admetos guide$/);
    }
    const exact = createGatewayClient({ url, client, fetch: async () => result(1, reply) });
    const selection = await approved();
    selection.skill.frontmatter.description = "An earlier approved guide.";
    await expect(exact.readGuide({ ...input, approved: selection })).rejects.toThrow(/Unverified/);
    await expect(exact.readGuide({ ...input, signal: AbortSignal.abort(), approved: pin })).rejects.toThrow();
  });
});
