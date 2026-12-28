import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client as Legacy } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as LegacyProcess } from "@modelcontextprotocol/sdk/client/stdio.js";
import { record } from "@admetos/sdk/mcp-wire";
import lock from "../../integrations/mcp/discovery.lock.json";
import inventory from "../../integrations/mcp/inventory.json";
import policy from "../../apps/mcp/definitions.json";
import { practiceGateway, type Role } from "../../integrations/mcp/practice/gateway.js";
import { practiceData } from "./mcp-practice-data.js";

const build = fileURLToPath(new URL("../../integrations/mcp/practice/build.mjs", import.meta.url));
const search = "admetos_practice_search";
const inspect = "admetos_practice_describe";
const hello = { name: "practice-test", version: "1" };
const roles: Role[] = ["member", "admin", "owner", "agent"];

describe("standalone practice server", () => {
  let root: string, out: string, file: string;
  const command = (...options: string[]) => ({
    command: process.execPath, args: ["--permission", "--allow-fs-read=" + file, file, ...options],
  });
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "admetos-offline-"));
    out = join(root, "host");
    file = join(out, "admetos-practice.mjs");
    execFileSync(process.execPath, [build, "--out", out], { timeout: 60_000 });
  }, 70_000);
  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  it("matches registered releases, local files and all role selections", async () => {
    const snapshot = JSON.parse(await readFile(join(out, "snapshot.json"), "utf8"));
    const data = await practiceData(policy, lock);
    expect(snapshot).toEqual({
      format: "admetos.mcp-practice/v1", offline: true,
      products: data.products.map(({ product, release }) => ({ id: product.id, release, tools: product.tools.length })),
    });
    const hashes = (await readFile(join(out, "SHA256SUMS"), "utf8")).trim().split("\n");
    expect(hashes.map(s => s.slice(66))).toEqual([
      "admetos-practice.mjs", "snapshot.json", "README.md", "SKILL.md", "NOTICES.txt", "TERMS.txt",
    ]);
    for (const line of hashes) {
      const bytes = await readFile(join(out, line.slice(66)));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(line.slice(0, 64));
    }
    for (const role of roles) for (const reads of [false, true]) {
      const allowed = inventory.tools.filter(t => t.audiences.includes(role) && (!reads || t.effect === "read"));
      const selected = await practiceGateway(data, { role, tools: [], reads });
      expect([...selected.names].sort()).toEqual(allowed.map(t => t.name).sort());
      const summary = command("--summary", "--role", role, ...(reads ? ["--reads"] : []));
      expect(JSON.parse(execFileSync(summary.command, summary.args, { encoding: "utf8" }))).toEqual({
        offline: true, role, apps: selected.counts, tools: allowed.length,
      });
    }
  }, 45_000);

  it("requires the reviewed listing, registration and service registry together", async () => {
    for (const key of ["registeredBinding", "listingDigest"] as const) {
      const stale = structuredClone(lock);
      stale.products[0]![key] = "sha256:" + "0".repeat(64);
      await expect(practiceData(policy, stale)).rejects.toThrow("out of date");
    }
    const incomplete = structuredClone(policy);
    incomplete.products = incomplete.products.filter(t => t.app !== "drive");
    await expect(practiceData(incomplete, lock)).rejects.toThrow();
    await expect(practiceData(policy, { ...lock, products: [...lock.products, lock.products[0]] })).rejects.toThrow();
  }, 30_000);

  it("labels the legacy session, narrows its selection and refuses all live methods", async () => {
    const cli = new Legacy(hello);
    try {
      await cli.connect(new LegacyProcess(command("--tool", "drive_list_files")));
      expect(cli.getServerVersion()?.name).toBe("admetos-practice");
      expect(cli.getInstructions()).toContain("Offline practice only");
      const tools = (await cli.listTools()).tools;
      expect(tools.map(t => t.name)).toEqual([search, inspect]);
      expect(Object.keys(tools[1]!.inputSchema.properties!)).toEqual(["name"]);
      const first = await cli.callTool({ name: search, arguments: { query: "list files", includeSchemas: true } });
      expect(first.structuredContent).toMatchObject({
        tools: [{ name: "drive_list_files", details: { inputSchema: { type: "object" } } }],
        practice: { role: "member", offline: true, tools: 1 },
      });
      expect(tools[0]!.inputSchema.properties!.rankWindows).toMatchObject({ type: "integer", minimum: 1, maximum: 3 });
      expect(tools[0]!.inputSchema.properties!.reads).toMatchObject({ type: "array", minItems: 1, maxItems: 6 });
      const checked = await cli.callTool({ name: search, arguments: { reads: ["drive_list_files", "drive_create_folder"] } });
      expect(checked.structuredContent).toMatchObject({
        readCheck: 1, complete: false,
        reads: [{ name: "drive_list_files", state: "listed", details: { requiredScopes: ["drive:read"] } },
          { name: "drive_create_folder", state: "unavailable" }],
        practice: { role: "member", offline: true, tools: 1 },
      });
      const best = await cli.callTool({ name: search, arguments: { query: "list files", rankWindows: 3 } });
      expect(best.structuredContent).toMatchObject({
        tools: [{ name: "drive_list_files", score: expect.any(Number) }],
        ranking: "across_windows", coverage: { windows: 1, complete: true },
        practice: { role: "member", offline: true, tools: 1 },
      });
      const selected = await cli.callTool({ name: inspect, arguments: { name: "drive_list_files" } });
      expect(selected.structuredContent).toMatchObject({ name: "drive_list_files", practice: { offline: true } });
      for (const name of ["drive_list_files", "admetos_call", "admetos_read", "admetos_undo", "admetos_approval", "admetos_search"]) {
        await expect(cli.callTool({ name, arguments: {} })).rejects.toThrow();
      }
      for (const args of [{ name: "drive_create_folder" }, { name: "admetos_call" },
        { name: "drive_list_files", checkProduct: true }, { name: "drive_list_files", idempotencyKey: "unavailable" }]) {
        await expect(cli.callTool({ name: inspect, arguments: args })).rejects.toThrow();
      }
      await expect(cli.callTool({ name: search, arguments: { role: "owner" } })).rejects.toThrow();
      await expect(cli.listResources()).rejects.toThrow();
    } finally {
      await cli.close();
    }
  }, 20_000);

  it("visits every declared role page with the stateless client and distinct offline identity", async () => {
    const seen = new Set<string>();
    // Inspect each definition once. Distribute this work over its
    // eligible roles so no client has to exceed the live rate budget.
    const inspector = new Map(inventory.tools.map((t, i) => {
      const choices = roles.filter(role => t.audiences.includes(role));
      return [t.name, choices[i % choices.length]];
    }));
    for (const role of roles) {
      const client = new Client(hello, { versionNegotiation: { mode: "auto" }, enforceStrictCapabilities: true });
      try {
        await client.connect(new StdioClientTransport(command("--role", role)));
        expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
        const { tools } = await client.listTools();
        expect(tools.map(t => t.name)).toEqual([search, inspect]);
        const issue = async (name: string, args: object) => {
          const result = await client.callTool({ name, arguments: { ...args } });
          expect(result).toMatchObject({
            _meta: { "io.modelcontextprotocol/serverInfo": { name: "admetos-practice" } },
            structuredContent: { practice: { offline: true, role } },
          });
          if (!("structuredContent" in result) || !record(result.structuredContent)) throw Error("Missing sample");
          expect(result.structuredContent.unavailable).toBeUndefined();
          return result.structuredContent;
        };
        const visible = inventory.tools.filter(t => t.audiences.includes(role));
        const index = await issue(search, {});
        if (!Array.isArray(index.apps)) throw Error("Missing directory");
        const names: string[] = [];
        for (const { id } of index.apps) {
          let cursor: unknown, pages = 0;
          do {
            const listing = await issue(search, { app: id, cursor, limit: 11 });
            if (!Array.isArray(listing.tools) || ++pages > 50) throw Error("Invalid sample listing");
            for (const row of listing.tools) {
              names.push(row.name);
              if (inspector.get(row.name) === role) {
                const definition = await issue(inspect, { name: row.name });
                expect(definition).toMatchObject({ name: row.name, inputSchema: { type: "object" } });
                seen.add(row.name);
              }
            }
            cursor = listing.nextCursor;
          } while (cursor);
        }
        expect(names.sort()).toEqual(visible.map(t => t.name).sort());
      } finally {
        await client.close();
      }
    }
    expect([...seen].sort()).toEqual(inventory.tools.map(t => t.name).sort());
  }, 60_000);

  it("stops on an unavailable selection without printing the supplied value", () => {
    for (const args of [
      ["--role", "unknown"], ["--role", "member", "--role", "owner"], ["--tool", "drive_list_files", "--tool", "drive_list_files"],
      ["--tool", "billing_org_budgets"], ["--tool", "drive_create_folder", "--reads"],
      ["--tool", "no_such_name"], ["--tool", ""], ["--workspace", "something"],
    ]) {
      const proc = command(...args, "--summary");
      const result = spawnSync(proc.command, proc.args, { encoding: "utf8", timeout: 8_000 });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr.trim()).toBe("Practice server unavailable. Check the role, filters and exact names with --help.");
    }
  }, 20_000);
});
