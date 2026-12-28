import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { runCli } from "../src/run.js";

const core = fileURLToPath(new URL("../", import.meta.url));
const origin = "https://notebooks.example.org";
const [major, minor] = process.versions.node.split(".").map(Number);
const sqlite = (major ?? 0) > 22 || major === 22 && (minor ?? 0) >= 13;
const audit = process.env.MCP_LOCAL_AUDIT === "1";
const output = (target: string) => ["--init-mcp-local", "notebooks", "--origin", origin, "--out", target];
const cli = (args: string[]) => runCli(args, {
  out: () => {}, err: () => {}, fetch: async () => { throw Error("No network"); },
});

it("exports a complete local pilot without overwriting a prior review", async () => {
  const parent = await mkdtemp(join(tmpdir(), "local-mcp-"));
  const dir = join(parent, "product");
  try {
    const create = output(dir);
    const changed = (index: number, value: string) => create.map((arg, i) => i === index ? value : arg);
    for (const invalid of [
      create.slice(0, -1), create.concat("--install"), changed(1, "drive"), changed(3, "http://notes.test"),
      changed(3, origin + "/path"), changed(3, "https://127.0.0.1"), changed(4, "--publish"),
    ]) expect(await cli(invalid)).toBe(2);
    expect(await readdir(parent)).toEqual([]);
    expect(await cli(create)).toBe(0);
    expect((await readdir(dir)).sort()).toEqual([
      "README.md", "admetos.app.json", "export.mjs", "package.json", "product.mjs", "product.test.mjs", "schema.sql",
    ]);
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    expect(pkg).toMatchObject({ private: true, type: "module", engines: { node: ">=22.13" } });
    expect(JSON.parse(await readFile(join(dir, "admetos.app.json"), "utf8"))).toMatchObject({
      id: "notebooks", mcp: { url: origin + "/mcp", tools: [{ name: "get_record", effect: "read", output: "untrusted" }] },
    });
    if (process.platform !== "win32") {
      expect((await stat(dir)).mode & 0o077).toBe(0);
      for (const file of await readdir(dir)) expect((await stat(join(dir, file))).mode & 0o077).toBe(0);
    }
    expect(await cli(create)).toBe(2);
    await symlink(dir, join(parent, "link"), "junction");
    expect(await cli(output(join(parent, "link")))).toBe(2);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

it.skipIf(!sqlite && !audit)("runs the generated SQLite product, exact signed paths and all record checks offline", async () => {
  expect(sqlite).toBe(true);
  const parent = await mkdtemp(join(tmpdir(), "local-mcp-"));
  try {
    const dir = join(parent, "product");
    expect(await cli(output(dir))).toBe(0);
    const deps = join(parent, "node_modules");
    await mkdir(join(deps, "@admetos"), { recursive: true });
    for (const name of ["@admetos/contracts", "@admetos/sdk", "@admetos/conformance", "zod"]) {
      const path = name === "@admetos/conformance" ? core : join(core, "node_modules", name);
      await symlink(path, join(deps, name), "junction");
    }
    const run = (...args: string[]) => {
      const result = spawnSync(process.execPath, ["--import", "tsx", ...args], {
        cwd: core, encoding: "utf8", timeout: 55_000, shell: false,
        env: { ...process.env, TSX_DISABLE_CACHE: "1", MCP_LOCAL_AUDIT: "1" },
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stdout + result.stderr).toBe(0);
      return result.stdout;
    };
    const checks = run("--test", join(dir, "product.test.mjs"));
    const row = checks.match(/MCP_LOCAL_MATRIX (\{[^\n]+\})/g);
    expect(row).toHaveLength(1);
    const summary = JSON.parse(row![0]!.slice("MCP_LOCAL_MATRIX ".length));
    expect(summary.checks).toBe(32768);
    expect(new Set(summary.observed).size).toBe(16);
    if (audit) console.log("MCP_LOCAL_MATRIX " + JSON.stringify(summary));
    const review = join(parent, "review");
    run(join(dir, "export.mjs"), review);
    expect(await cli(["--mcp", join(review, "admetos.app.json"), "--listing", join(review, "tools-list.json")])).toBe(0);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}, 90_000);
