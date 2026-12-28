import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../src/run.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const valid = JSON.parse(readFileSync(fixture("admetos-app.json"), "utf8"));

function io(fetchImpl?: typeof fetch) {
  const out: string[] = [];
  const err: string[] = [];
  const requested: string[] = [];
  const f = fetchImpl ?? (async (input: RequestInfo | URL) => {
    requested.push(String(input));
    return new Response(JSON.stringify(valid), { headers: { "content-type": "application/json" } });
  });
  return { out, err, requested, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l), fetch: f as typeof fetch } };
}

describe("admetos-conformance CLI", () => {
  it("passes a valid manifest file", async () => {
    const t = io();
    expect(await runCli([fixture("admetos-app.json")], t.io)).toBe(0);
    expect(t.out).toEqual(["ok  demo: manifest valid"]);
  });

  it("fails an invalid manifest file and lists every problem", async () => {
    const t = io();
    expect(await runCli([fixture("invalid-app.json")], t.io)).toBe(1);
    expect(t.err.length).toBeGreaterThan(1);
    expect(t.err.every((l) => l.startsWith("err "))).toBe(true);
  });

  it("exits 2 when the file cannot be read", async () => {
    const t = io();
    expect(await runCli([fixture("missing.json")], t.io)).toBe(2);
  });

  it("fetches the well-known manifest for an origin", async () => {
    const t = io();
    expect(await runCli(["https://demo.example"], t.io)).toBe(0);
    expect(t.requested).toEqual(["https://demo.example/.well-known/admetos-app.json"]);
  });

  it("fetches a manifest URL as given", async () => {
    const t = io();
    expect(await runCli(["https://demo.example/manifests/app.json"], t.io)).toBe(0);
    expect(t.requested).toEqual(["https://demo.example/manifests/app.json"]);
  });

  it("fails when the server does not return the manifest", async () => {
    const t = io(async () => new Response("nope", { status: 404 }));
    expect(await runCli(["https://demo.example"], t.io)).toBe(1);
    expect(t.err[0]).toContain("404");
  });

  it("refuses unknown flags and extra arguments", async () => {
    expect(await runCli(["--strict", "a.json"], io().io)).toBe(2);
    expect(await runCli(["a.json", "b.json"], io().io)).toBe(2);
    const t = io();
    expect(await runCli(["--help"], t.io)).toBe(0);
    expect(t.out[0]).toContain("usage:");
  });
});
describe("enterprise MCP release review", () => {
  const file = fixture("mcp-app.json");
  const current = JSON.parse(readFileSync(file, "utf8"));
  const listing = JSON.parse(readFileSync(fixture("mcp-listing.json"), "utf8"));

  it("produces a machine-readable review report from local files and never connects", async () => {
    const t = io();
    expect(await runCli(["--mcp", file, "--listing", fixture("mcp-listing.json"), "--previous", file], t.io), t.out[0]).toBe(0);
    expect(JSON.parse(t.out[0]!)).toMatchObject({ ok: true, app: "notes", listingChecked: true, toolCount: 1, changes: [],
      newScopes: [], newAgentScopes: [], routeChanged: false, route: { binding: "MCP_PRODUCT_NOTES" } });
    expect(t.requested).toHaveLength(0);
    for (const args of [["--mcp", file, "--invalid"], ["--mcp", "https://notes.example.org"], ["--mcp", file, "--listing", file, "--listing", file]]) {
      expect(await runCli(args, t.io)).toBe(2);
    }
    expect(await runCli(["--mcp", file, "--listing", fixture("admetos-app.json")], t.io)).toBe(1);
    expect(t.requested).toHaveLength(0);
  });

  it("prepares exact product reviews and names changed fields without echoing content", async () => {
    const { reviewMcpProduct } = await import("../src/mcp-review.js");
    const t = io();
    const path = fixture("mcp-listing.json");
    expect(await runCli(["--mcp", file, "--listing", path, "--previous", file, "--previous-listing", path], t.io)).toBe(0);
    const same = JSON.parse(t.out[0]!);
    expect(same).toMatchObject({ definitionChanges: [], definitions: { app: "notes", url: current.mcp.url,
      tools: [{ name: "get_note", digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) }] } });
    const newer = structuredClone(listing);
    newer.tools[0].inputSchema.properties.id.maxLength = 32;
    newer.tools[0].description = "private-new-value";
    newer.tools[0]["private-extension"] = true;
    const diff = await reviewMcpProduct(current, { previous: current, listing: newer, previousListing: listing.tools });
    expect(diff).toMatchObject({ changes: [], definitionChanges: [{ tool: "get_note", kind: "modified",
      fields: ["description", "inputSchema", "extensions"] }] });
    expect(JSON.stringify(diff)).not.toContain("private-");
    expect((await reviewMcpProduct(current, { listing, previousListing: listing })).ok).toBe(false);
    expect((await reviewMcpProduct(current, { listing, previous: current, previousListing: [] })).ok).toBe(false);
    const a = await reviewMcpProduct(current, { listing, providerInputs: ["get_note"] });
    expect(a).toMatchObject({ ok: true, definitions: { tools: [{ providerInput: true }] } });
    expect(a.ok && a.definitions!.tools[0]!.digest).not.toBe(same.definitions.tools[0].digest);
    for (const providerInputs of [["get_note", "get_note"], ["unknown"]]) {
      expect((await reviewMcpProduct(current, { listing, providerInputs })).ok).toBe(false);
    }
    const previous = structuredClone(current);
    previous.mcp.tools[0].name = "show_note";
    expect(await reviewMcpProduct(current, { previous, previousListing: [{ ...listing.tools[0], name: "show_note" }], listing }))
      .toMatchObject({ definitionChanges: [{ tool: "get_note", kind: "added" }, { tool: "show_note", kind: "removed" }] });
    expect(t.requested).toHaveLength(0);
  });

  it("detects registration changes, permissions drift and unsafe schema defaults", async () => {
    const { reviewMcpProduct } = await import("../src/mcp-review.js");
    const old = structuredClone(current);
    old.mcp.url += "/previous";
    old.mcp.tools[0].name = "list_notes";
    const report = await reviewMcpProduct(current, { previous: old });
    expect(report).toMatchObject({ ok: true, listingChecked: false, routeChanged: true, changes: [
      { tool: "get_note", kind: "added" }, { tool: "list_notes", kind: "removed" },
    ] });
    const tool = listing.tools[0];
    const invalid = [
      [tool, tool], [{ ...tool, name: "new_action" }], [{ ...tool, _meta: {} }], [],
      [{ ...tool, inputSchema: { ...tool.inputSchema, additionalProperties: true } }],
      [{ ...tool, inputSchema: { ...tool.inputSchema, properties: { admetosOperationKey: {} } } }],
      [{ ...tool, inputSchema: { ...tool.inputSchema, properties: { x: { "x-mcp-header": "value" } } } }],
    ];
    for (const tools of invalid) expect((await reviewMcpProduct(current, { listing: tools })).ok).toBe(false);
    const legacy = structuredClone(current);
    delete legacy.mcp.tools[0].access;
    expect((await reviewMcpProduct(legacy)).ok).toBe(false);
    delete legacy.mcp.protocolVersion;
    expect((await reviewMcpProduct(legacy)).ok).toBe(false);
    expect((await reviewMcpProduct(current, { previous: valid })).ok).toBe(false);
  });
});
it("scaffolds into a new private directory and refuses duplicate output, invalid origins and reserved ids", async () => {
  const root = mkdtempSync(join(tmpdir(), "admetos-product-"));
  try {
    const t = io();
    const origin = "https://notes.example.org";
    const out = join(root, "starter");
    const run = (app: string, url = origin) => runCli(["--init-mcp", app, "--origin", url, "--out", out], t.io);
    for (const [id, url] of [["drive", origin], ["Invalid", origin], ["notes", origin + "/path"], ["notes", "http://example.org"]]) {
      expect(await run(id!, url)).toBe(2);
    }
    expect(readdirSync(root)).toHaveLength(0);
    expect(await run("notes")).toBe(0);
    const files = readdirSync(out).sort();
    expect(files).toEqual(["README.md", "export.mjs", "package.json", "product.mjs", "product.test.mjs"]);
    expect(JSON.parse(readFileSync(join(out, "package.json"), "utf8")).private).toBe(true);
    expect(readFileSync(join(out, "product.test.mjs"), "utf8")).toContain("await verifyMcpPilotReads(");
    expect(readFileSync(join(out, "product.test.mjs"), "utf8")).toContain("await verifyMcpPilotIsolation(");
    expect(await run("other")).toBe(2);
    expect(readFileSync(join(out, "product.mjs"), "utf8")).toContain(origin);
    expect(t.requested).toHaveLength(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
