import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const project = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const entry = fileURLToPath(new URL("../" + project.bin["admetos-conformance"], import.meta.url));

function execute(cwd: string, args: string[]) {
  const child = spawnSync(process.execPath, [entry, ...args], {
    cwd, encoding: "utf8", timeout: 30_000, shell: false,
  });
  expect(child.error).toBeUndefined();
  expect(child.signal).toBeNull();
  return child;
}

describe("workspace conformance executable", () => {
  it("checks the real listing from a caller directory with its own TypeScript settings", () => {
    const cwd = mkdtempSync(join(tmpdir(), "admetos workspace "));
    try {
      // A project being checked must not choose the CLI's dependencies.
      writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({
        compilerOptions: { paths: { "@admetos/*": ["./app/*"] } },
      }));
      writeFileSync(join(cwd, "listing.json"), readFileSync(fixture("mcp-listing.json")));
      const child = execute(cwd, ["--mcp", fixture("mcp-app.json"), "--listing", "listing.json"]);
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toMatchObject({
        ok: true, app: "notes", listingChecked: true, toolCount: 1,
        definitions: { tools: [{ name: "get_note" }] },
      });
      expect(project.publishConfig.bin["admetos-conformance"]).toBe("./dist/cli.js");
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  }, 35_000);

  it("returns the CLI error status and leaves an existing output directory untouched", () => {
    const cwd = mkdtempSync(join(tmpdir(), "admetos workspace "));
    try {
      const start = execute(cwd, ["--init-mcp-store", "d1", "--out", "store"]);
      expect(start.status, start.stderr).toBe(0);
      const readme = join(cwd, "store", "README.md");
      expect(readFileSync(readme, "utf8")).toBe(readFileSync(new URL("../templates/d1/README.md", import.meta.url), "utf8"));
      writeFileSync(readme, "preserve");
      const again = execute(cwd, ["--init-mcp-store", "d1", "--out", "store"]);
      expect(again.status).toBe(2);
      expect(again.stderr).toContain("new writable directory");
      expect(readFileSync(readme, "utf8")).toBe("preserve");
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  }, 65_000);
});
