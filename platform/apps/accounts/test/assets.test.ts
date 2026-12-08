import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ISSUER, setup } from "./helpers.js";

const ROOT = join(import.meta.dirname, "..");
const SRC = join(ROOT, "src");
const PUBLIC = join(ROOT, "public");
// Built from a licensed theme in a private repository and copied in at deploy.
const DEPLOY_ONLY = new Set(["/assets/skin/accounts.css"]);

/** Every root-relative file the pages name in a `src` or `href`. */
function referenced(): string[] {
  const found = new Set<string>();
  for (const name of readdirSync(SRC)) {
    if (!name.endsWith(".ts")) continue;
    const text = readFileSync(join(SRC, name), "utf8");
    for (const m of text.matchAll(/(?:src|href)="(\/[a-z0-9/_.-]+\.(?:png|svg|ico|css|js|woff2))"/g)) found.add(m[1]!);
  }
  return [...found].sort();
}

describe("shell assets", () => {
  it("names the brand mark, and the mark is a real image in public/", () => {
    const refs = referenced();
    expect(refs).toContain("/brand-mark-96.png");
    const file = join(PUBLIC, "brand-mark-96.png");
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).size).toBeGreaterThan(0);
    // A PNG, not an HTML fallthrough saved under the name.
    expect(readFileSync(file).subarray(1, 4).toString("latin1")).toBe("PNG");
  });

  it("resolves every asset a page links to, from public/ or a Worker route", async () => {
    const env = await setup();
    const missing: string[] = [];
    for (const path of referenced()) {
      if (DEPLOY_ONLY.has(path)) continue;
      if (existsSync(join(PUBLIC, path))) continue;
      const res = await env.app.request(`${ISSUER}${path}`);
      if (res.status !== 200) missing.push(`${path} (${res.status})`);
    }
    expect(missing).toEqual([]);
  });
});
