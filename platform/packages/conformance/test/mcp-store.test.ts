import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_COMMANDS_SQL, MCP_POSTGRES_COMMANDS_SQL, type McpCommands } from "@admetos/sdk/mcp-commands";
import { MCP_READ_REDEMPTIONS_SQL, MCP_POSTGRES_READ_REDEMPTIONS_SQL } from "@admetos/sdk/mcp";
import { runCli } from "../src/run.js";
import { verifyMcpCommands } from "../src/index.js";
import { scaffoldMcpStore } from "../src/mcp-store.js";

describe("the local command store starter", () => {
  it.each(["d1", "postgres", "convex"])("creates a private %s review directory exactly once", async engine => {
    const dir = await mkdtemp(join(tmpdir(), "cmd-"));
    const target = join(dir, "review");
    let connections = 0;
    const messages: string[] = [];
    const log = (s: string) => { messages.push(s); };
    const cli = (args: string[]) => runCli(["--init-mcp-store", ...args], {
      out: log, err: log, fetch: async () => { connections++; throw Error(); },
    });
    const args = [engine, "--out", target];
    try {
      for (const invalid of [[], [engine], [engine, "--out", ""], args.concat(["--apply"]), ["other", ...args.slice(1)],
        [engine, "--config", target], [engine, "--out", "--apply"]]) {
        expect(await cli(invalid)).toBe(2);
      }
      expect(await readdir(dir)).toEqual([]);
      expect(await cli(args)).toBe(0);
      expect(await cli(args)).toBe(2);
      await symlink(target, join(dir, "linked"), "dir");
      await expect(scaffoldMcpStore(engine, join(dir, "linked"))).rejects.toThrow();
      await expect(scaffoldMcpStore("../postgres", join(dir, "new"))).rejects.toThrow();
      expect((await stat(target)).mode & 0o777).toBe(0o700);
      const names = (await readdir(target)).sort();
      expect(names).toEqual(engine === "convex" ? ["README.md", "mcpAdapter.ts", "mcpCommands.ts", "schema.ts"] :
        ["README.md", "commands.sql", "redemptions.sql"]);
      for (const name of names) expect((await stat(join(target, name))).mode & 0o777).toBe(0o600);
      expect(await readFile(join(target, "README.md"), "utf8")).toContain("verifyMcpCommands");
      if (engine !== "convex") expect(await readFile(join(target, "commands.sql"), "utf8")).toEqual(
        (engine === "d1" ? MCP_COMMANDS_SQL : MCP_POSTGRES_COMMANDS_SQL) + "\n");
      if (engine !== "convex") expect(await readFile(join(target, "redemptions.sql"), "utf8")).toEqual(
        (engine === "d1" ? MCP_READ_REDEMPTIONS_SQL : MCP_POSTGRES_READ_REDEMPTIONS_SQL) + "\n");
      expect(connections).toBe(0);
      expect(messages.join("\n")).not.toContain(dir);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});

describe("the product storage check", () => {
  const unsafe: Required<McpCommands> = {
    async reserve() { return "start"; },
    async complete() {},
    async observe(operation) { return { operation, state: "absent" }; },
  };
  it("rejects concurrent owners", async () => {
    expect(await verifyMcpCommands({ open: () => unsafe })).toMatchObject({ ok: false, stage: "concurrent-claim" });
  });
  it("rejects a reply for a different operation or with an undeclared field", async () => {
    for (const extra of [{ operation: "sha256:" + "f".repeat(64) }, { text: "private" }]) {
      const report = await verifyMcpCommands({ open: () => ({
        ...unsafe, async observe(operation) { return { operation, state: "absent", ...extra }; },
      }) });
      expect(report).toMatchObject({ ok: false, stage: "empty" });
      expect(JSON.stringify(report)).not.toContain("private");
    }
  });
  it("waits for every pending handle and redacts fixture errors", async () => {
    let closed = 0;
    const report = await verifyMcpCommands({ open: i => {
      if (i === 2) throw Error("private driver detail");
      return new Promise(resolve => setTimeout(() => { closed++; resolve(unsafe); }, 5));
    } });
    expect(closed).toBe(7);
    expect(report).toEqual({ ok: false, format: "admetos.mcp-command-check/v1", stage: "open" });
  });
  it("awaits a full wave of writes after an early failure", async () => {
    let final = 0;
    const report = await verifyMcpCommands({ open: i => ({
      ...unsafe,
      async reserve() {
        if (i === 1) throw Error("private exception");
        await new Promise(resolve => setTimeout(resolve, 4));
        final++;
        return "submitted";
      },
    }) });
    expect(final).toBe(7);
    expect(report).toEqual({ ok: false, format: "admetos.mcp-command-check/v1", stage: "concurrent-claim" });
  });
});
