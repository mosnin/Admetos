import { execFileSync } from "node:child_process";
import { execPath } from "node:process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Exercise the contributor commands exactly as Node loads them. Give the
// fixtures no deployment environment, operator credentials or test globals.
function run(script: "map" | "health", ...args: string[]) {
  const path = fileURLToPath(new URL(`../files/${script}.mjs`, import.meta.url));
  return execFileSync(execPath, [path, ...args], {
    encoding: "utf8",
    env: { TZ: "UTC" },
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

describe("Offline Files tools", () => {
  it("exercises the release fixtures without Cloudflare credentials or user identifiers in the report", () => {
    const report = run("health");
    expect(report).toContain("Offline Cloudflare checks");
    expect(report).not.toMatch(/test-only|org_private|private-name|secret-one|secret-two/);
  }, 35_000);

  it("exports a self-contained, ordered dependency map for each source root", () => {
    const reports: { name: string; modules: number; edges: number; imports: Record<string, string[]> }[] = JSON.parse(run("map", "--json"));
    expect(reports.map((report) => report.name)).toEqual(["service", "gateway", "panel"]);
    for (const { imports, modules, edges } of reports) {
      const keys = Object.keys(imports);
      expect(keys).toHaveLength(modules);
      expect(keys).toEqual([...keys].sort());
      expect(Object.values(imports).flat()).toHaveLength(edges);
      for (const direct of Object.values(imports)) {
        expect(direct).toEqual([...new Set(direct)].sort());
        for (const dependency of direct) expect(Object.hasOwn(imports, dependency)).toBe(true);
      }
    }
  }, 35_000);
});
