// Build and run the generated Worker in isolation. Only synthetic keys
// from the test issuer can cross this network boundary.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare, Request, Response, Log, LogLevel } from "miniflare";
import { unstable_readConfig as config, unstable_splitSqlQuery as split } from "wrangler";

export async function startWorkerExample(root, issuer, publicKeys) {
  const core = fileURLToPath(new URL("../../packages/conformance/", import.meta.url));
  const source = join(root, "service");
  const review = join(root, "review");
  const bundle = join(root, "bundle");
  const deps = join(root, "node_modules");
  mkdirSync(join(deps, "@admetos"), { recursive: true });
  for (const name of ["@admetos/contracts", "@admetos/sdk", "@admetos/conformance", "zod"]) {
    const dir = name === "@admetos/conformance" ? core : join(core, "node_modules", name);
    symlinkSync(dir, join(deps, name), "junction");
  }
  const env = {
    PATH: process.env.PATH, HOME: root, CI: "1", DO_NOT_TRACK: "1", WRANGLER_SEND_METRICS: "false",
    MCPJAM_TELEMETRY_DISABLED: "1", TSX_DISABLE_CACHE: "1",
  };
  execFileSync(process.execPath, ["--import", "tsx", join(source, "export.mjs"), review],
    { cwd: core, timeout: 60000, env });
  const read = file => JSON.parse(readFileSync(join(review, file), "utf8"));
  const { id: appId, mcp, auth } = read("admetos.app.json");
  const catalog = { appId, mcp, auth, tools: read("tools-list.json").tools.map(wire => ({ wire })) };
  const path = join(dirname(fileURLToPath(import.meta.resolve("wrangler/package.json"))), "bin/wrangler.js");
  execFileSync(process.execPath, [path, "deploy", "--dry-run", "--env", "", "--outdir", bundle],
    { cwd: source, timeout: 60000, env });
  const cfg = config({ config: join(source, "wrangler.toml") });
  assert.equal(cfg.workers_dev, false);
  assert.equal(cfg.preview_urls, false);
  assert.deepEqual(cfg.routes, []);
  assert.equal(cfg.d1_databases.length, 1);
  assert.equal(cfg.d1_databases[0].binding, "DB");
  assert.equal(cfg.vars.ISSUER, issuer);
  const files = readdirSync(bundle).filter(file => /\.m?js$/.test(file));
  assert.equal(files.length, 1);
  const keyRequests = [0, 0, 0];
  let rejected = 0;
  const names = ["primary", "replica", "replacement"];
  const workers = names.map((name, i) => ({
    name, modules: true, modulesRoot: bundle, scriptPath: join(bundle, files[0]),
    compatibilityDate: cfg.compatibility_date, compatibilityFlags: cfg.compatibility_flags,
    bindings: cfg.vars, d1Databases: { DB: "starter-primary" },
    outboundService: async request => {
      if (request.url !== issuer + "/.well-known/jwks.json" || request.method !== "GET" ||
          request.headers.has("authorization") || request.headers.has("cookie")) {
        rejected++;
        return new Response(null, { status: 503 });
      }
      keyRequests[i]++;
      return Response.json(publicKeys);
    },
  }));
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port: 0, log: new Log(LogLevel.ERROR), workers,
  }));
  try {
    const db = await mf.getD1Database("DB", names[0]);
    const dir = join(source, cfg.d1_databases[0].migrations_dir);
    const migrations = readdirSync(dir).filter(file => file.endsWith(".sql")).sort();
    assert.equal(migrations.length, 2);
    for (const name of migrations) {
      const sql = split(readFileSync(join(dir, name), "utf8")).filter(v => v.trim());
      await db.batch(sql.map(v => db.prepare(v)));
    }
    return {
      db, catalog, keyRequests, rejected: () => rejected, close: () => mf.dispose(),
      async send(instance, req) {
        const actor = await mf.getWorker(names[instance]);
        const request = new Request(req.url, { method: req.method, headers: [...req.headers], body: await req.arrayBuffer() });
        const result = await actor.fetch(request);
        return new globalThis.Response(await result.arrayBuffer(), { headers: [...result.headers], status: result.status });
      },
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}
