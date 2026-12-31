// A production build carries no DialKit: lib/tuning resolves to its stand-in (vite.config.ts), so neither the
// panel's code nor its stylesheet reaches a visitor. Builds the app for real into a temporary folder.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkBrowserBundle } from "../../../e2e/files/bundle.js";

const ROOT = new URL("..", import.meta.url).pathname;
const out = mkdtempSync(join(tmpdir(), "admetos-web-build-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));

describe("the production bundle", () => {
  // Reuse the production build for both checks, including the Files route budget.
  beforeAll(async () => {
    // Vite derives import.meta.env.DEV from NODE_ENV independently of
    // mode. The test runner normally leaves the fixture client enabled.
    vi.stubEnv("NODE_ENV", "production");
    try {
      await build({
        root: ROOT,
        configFile: join(ROOT, "vite.config.ts"),
        mode: "production",
        logLevel: "silent",
        build: { manifest: true, outDir: out, emptyOutDir: true },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  }, 180_000);

  it("contains no DialKit code or CSS", () => {
    const shipped = walk(out).filter((f) => /\.(js|css|html)$/.test(f));
    expect(shipped.length).toBeGreaterThan(0);
    const hits = shipped.filter((f) => /dialkit|DialStore|DialRoot|dialkit-root/i.test(readFileSync(f, "utf8")));
    expect(hits.map((f) => f.slice(out.length))).toEqual([]);
  });

  it("keeps Files optional views and schemas off the browsing path", async () => {
    await checkBrowserBundle(out);
  });
});
