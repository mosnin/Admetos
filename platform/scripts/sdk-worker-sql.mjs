// Optional local workerd + D1 integration. No Cloudflare account or network credentials.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const events = createRequire(new URL("../apps/events/package.json", import.meta.url));
const wrangler = createRequire(events.resolve("wrangler"));
const { Miniflare, convertV4MiniflareOptions } = wrangler("miniflare");
const { build } = wrangler("esbuild");

export function localVersions() {
  return {
    wrangler: wrangler("wrangler/package.json").version,
    miniflare: wrangler("miniflare/package.json").version,
    workerd: createRequire(wrangler.resolve("miniflare"))("workerd/package.json").version,
  };
}
const migrations = JSON.parse(execFileSync("python3", ["-IBS", "-c", `
from pathlib import Path
import sqlite3, json
out=[]
for f in sorted(Path('apps/events/migrations').glob('*.sql')):
    sql=''
    for line in f.read_text().splitlines(keepends=True):
        if line.lstrip().startswith('--'):
            continue
        for i,c in enumerate(line):
            sql+=c
            if c==';' and sqlite3.complete_statement(sql):
                out.append(sql.strip())
                sql=''
                if line[i+1:].lstrip().startswith('--'):
                    break
    if sql.strip():
        raise RuntimeError(str(f))
print(json.dumps(out))
`], { cwd: root, encoding: "utf8" }));

// The reviewed 0018 selector predates the per-installation column. Restore
// its exact bytes for controls which execute against that older schema.
export function oldSelection(build) {
  const before = readFileSync(root + "apps/events/src/webhook-selection.ts", "utf8")
    .replace("  instance: string | null;\n", "")
    .replace(", webhook_installation AS instance", "");
  if (createHash("sha256").update(before).digest("hex") !== "8be4646a0fa8672b2948f2a9d37bfe6bda650cc63441c035dd127b94dbe3aa6c") {
    throw Error("Previous webhook selection source changed");
  }
  build.onLoad({filter:/\/events\/src\/webhook-selection\.ts$/}, () => ({ contents: before, loader: "ts" }));
  return before;
}

export async function compileEvents(source, extra = {}) {
  const bundle = await build({
    stdin: { contents: source, resolveDir: root + "apps/events" },
    platform: "browser", conditions: ["workerd", "worker", "browser"], format: "esm", target: "es2022",
    bundle: true, write: false, external: ["node:*"], logLevel: "error", ...extra,
  });
  return bundle.outputFiles[0];
}

export function eventOptions(script, serviceBindings) {
  const options = {
    modules: true, script, ...(serviceBindings && { serviceBindings }),
    compatibilityDate: "2026-12-01", compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    cf: false, d1Databases: ["DB"], host: "127.0.0.1", port: 0,
  };
  return convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options;
}

export function localEvents(script, serviceBindings) {
  return new Miniflare(eventOptions(script, serviceBindings));
}

export async function migrate(db, statements = migrations) {
  for (const sql of statements) {
    try { await db.prepare(sql).run(); }
    catch (error) { throw new Error("Local migration failed at " + sql.slice(0, 100), { cause: error }); }
  }
}

export { migrations };
