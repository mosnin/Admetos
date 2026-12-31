// An isolated, multi-Worker rehearsal of the actual Wrangler dry-run bundles.
// No deployed namespaces, hosted dependencies, persistent state or dev vars.
import { observations } from "./observations.mjs";
import { fixtureModules } from "./owner/modules.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare, Request, Response, Log, LogLevel } from "miniflare";
import { unstable_readConfig as readConfig, unstable_splitSqlQuery as split } from "wrangler";

export const apps = ["mcp", "accounts", "events", "billing", "candor", "cards",
  "collab", "connections", "drive", "messaging", "research"];

export const recordApps = Object.freeze(Array.from({ length: 12 }, (_, i) => "lab-" + String.fromCharCode(97 + i)));
export const ownerApps = Object.freeze(["notebooks", "projects"]);

export function policyFixtureOptions(bundles) {
  return ["deploy", "--dry-run", "workerd/private-policy.ts", "--compatibility-date", "2026-12-01",
    "--compatibility-flags", "nodejs_compat", "--name", "fixture-govern", "--outdir", resolve(bundles, "policy")];
}

const dir = name => fileURLToPath(new URL("../../apps/" + name + "/", import.meta.url));
const pairs = (rows, make) => Object.fromEntries((rows ?? []).map(make));

// Miniflare's D1 supports batch, not full migration scripts with multiline
// triggers via exec(). Use Wrangler's own SQL splitter.
async function migrate(db, directory) {
  const files = readdirSync(directory).filter(file => file.endsWith(".sql")).sort();
  assert(files.length > 0);
  for (const file of files) {
    const statements = split(readFileSync(resolve(directory, file), "utf8")).filter(sql => sql.trim());
    if (statements.length) await db.batch(statements.map(sql => db.prepare(sql)));
  }
}

// Copy only the in-memory synthetic Accounts fixture into a new local D1.
// The ephemeral test issuer, keys and app clients live only for this test.
async function seed(db, source) {
  assert(source.memory && source.name === ":memory:");
  const statements = [db.prepare("PRAGMA defer_foreign_keys = ON")];
  const ident = name => '"' + name.replaceAll('"', '""') + '"';
  const tables = source.prepare("select name from sqlite_schema where type = 'table' and name not like 'sqlite_%'").all();
  for (const { name } of tables) {
    const table = ident(name);
    for (const row of source.prepare("select * from " + table).all()) {
      const cols = Object.keys(row);
      const insert = `insert into ${table} (${cols.map(ident)}) values (${cols.map(() => "?")})`;
      statements.push(db.prepare(insert).bind(...Object.values(row)));
    }
  }
  await db.batch(statements);
  assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results, []);
}

export async function start({ bundles, privatePolicy, sqlite, issuer, gateway, decide, approval, compare, rehearsal, recordWorkers, ownerWorkers }) {
  // The optional tree is generated for an isolated target. Treat even
  // the local fixture's origins as constants, never read them from a plan.
  const suffix = rehearsal ? ".admetos.invalid" : ".admetos.org";
  const site = name => "https://" + name + suffix;
  const local = ownerWorkers === true ? new Map(ownerApps.map(app => [app, undefined])) :
    ownerWorkers === false || ownerWorkers === undefined ? new Map() : fixtureModules(ownerWorkers, apps);
  const worker = name => (rehearsal ? "admetos-rehearsal-" : "admetos-") +
    (local.has(name) ? "mcp-" : "") + name;
  const jwks = site("accounts") + "/.well-known/jwks.json";
  const govern = rehearsal ? site("policy") : "https://govern.sh";
  assert(!rehearsal || !compare);
  const databases = new Map();
  const unexpected = [];
  const reject = () => {
    unexpected.push("Unmapped outbound request");
    return new Response(null, { status: 503 });
  };
  const policy = async req => {
    if (!req.url.startsWith(govern + "/api/v2/")) return reject();
    const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    if (!token) return new Response(null, { status: 401 });
    if (req.method === "POST" && req.url === govern + "/api/v2/enforce") {
      const request = await req.json();
      const trace = /^00-([0-9a-f]{32})-[0-9a-f]{16}-0[01]$/.exec(req.headers.get("traceparent") ?? "");
      if (!trace || trace[1] !== request.context.traceId) return reject();
      const body = await decide(token, request);
      return body ? Response.json(body) : new Response(null, { status: 503 });
    }
    if (req.method === "POST" && req.url === govern + "/api/v2/approvals") {
      return approval(token, { type: "open", request: await req.json() });
    }
    const url = new URL(req.url), org = url.searchParams.get("org");
    const parts = /^\/api\/v2\/approvals\/(apr_[0-9a-z]{26})(\/outcome)?$/.exec(url.pathname);
    if (!org || url.searchParams.size !== 1 || !parts) return reject();
    if (req.method === "GET" && !parts[2]) return approval(token, { type: "state", org, handle: parts[1] });
    if (req.method === "POST" && parts[2]) return approval(token, { type: "report", org, handle: parts[1], request: await req.json() });
    return reject();
  };
  // Permit only the fixture issuer's public JWKS. A service binding keeps
  // verification inside workerd even when a product uses standard fetch.
  const relay = {
    name: "jwks-relay", compatibilityDate: "2026-12-01", modules: true,
    serviceBindings: { ISSUER: worker("accounts"), UNMAPPED: reject },
    outboundService: reject,
    script: `export default { fetch(req, env) {
      if (req.method === "GET" && req.url === ${JSON.stringify(jwks)})
        return env.ISSUER.fetch(req);
      return env.UNMAPPED.fetch(req);
    } };`,
  };
  // A recorded shape, no hosted account. Only the Connections Worker can
  // resolve this synthetic origin. A target may perform one specific
  // simulated read using the fixture credentials and empty arguments.
  const schemas = async req => {
    const url = new URL(req.url);
    if (rehearsal && req.method === "POST" && req.url === "https://provider.example.invalid/tools/execute/LINEAR_LIST_LINEAR_ISSUES" &&
        req.headers.get("x-api-key") === "fixture-only") {
      const data = await req.json().catch(() => null);
      if (!data || Object.keys(data).length !== 3 || data.connected_account_id !== "test-only" ||
          data.user_id !== "test-org" || JSON.stringify(data.arguments) !== "{}") return reject();
      return Response.json({ successful: true, data: { issues: [{ id: "ISSUE-1" }] } });
    }
    if (req.method !== "GET" || url.origin !== "https://provider.example.invalid" ||
        url.pathname !== "/tools" || url.searchParams.get("toolkit_slug") !== "linear") return reject();
    return Response.json({ items: [{
      slug: "LINEAR_LIST_LINEAR_ISSUES", input_parameters: { type: "object", properties: {} },
    }] });
  };
  const connections = {
    ...relay, name: "fixture-connection-relay",
    serviceBindings: { ...relay.serviceBindings, SCHEMAS: schemas },
    script: `export default { fetch(req, env) {
      if (req.method === "GET" && req.url === ${JSON.stringify(jwks)})
        return env.ISSUER.fetch(req);
      return env.SCHEMAS.fetch(req);
    } };`,
  };
  const fixtures = {
    accounts: issuer, mcp: gateway,
    connections: { COMPOSIO_API_KEY: "fixture-only", COMPOSIO_BASE_URL: "https://provider.example.invalid" },
    cards: { CARDS_ALLOW_FAKE: "1" },
    drive: { DRIVE_URL_SECRET: randomBytes(32).toString("base64url") },
  };
  assert(!recordWorkers || rehearsal);
  assert(!ownerWorkers || (rehearsal && !recordWorkers));
  const workers = [...apps, ...(recordWorkers ? recordApps : [])].map(app => {
    const root = rehearsal ? resolve(rehearsal, "apps", app) : dir(app);
    const cfg = readConfig({ config: resolve(root, "wrangler.toml") });
    assert.equal(cfg.name, worker(app));
    assert.equal(cfg.d1_databases.length, 1);
    const [db] = cfg.d1_databases;
    databases.set(app, { name: db.binding, directory: resolve(root, db.migrations_dir ?? "migrations") });
    const bundle = resolve(bundles, app);
    const entries = readdirSync(bundle).filter(s => s.endsWith(".js"));
    assert.equal(entries.length, 1);
    return {
      routes: app === "accounts" || app === "mcp" ? [app + suffix + "/*"] : [],
      name: cfg.name, compatibilityDate: cfg.compatibility_date, compatibilityFlags: cfg.compatibility_flags,
      modules: true, modulesRoot: bundle, scriptPath: resolve(bundle, entries[0]),
      bindings: { ...cfg.vars, ...fixtures[app] },
      serviceBindings: pairs(cfg.services, s => [s.binding, { name: s.service, entrypoint: s.entrypoint }]),
      d1Databases: { [db.binding]: "local-" + app },
      r2Buckets: pairs(cfg.r2_buckets, b => [b.binding, "local-" + b.binding]),
      durableObjects: pairs(cfg.durable_objects?.bindings, d => [d.name, { className: d.class_name, useSQLite: true }]),
      outboundService: app === "mcp" ? policy : app === "accounts" ? reject :
        app === "connections" ? connections.name : relay.name,
    };
  });
  for (const [app, source] of local) {
    // Fixed local harness settings. An owner's bindings, routes and
    // egress configuration must never be evaluated in the platform CI.
    databases.set(app, { name: "DB", directory: fileURLToPath(new URL("./owner/", import.meta.url)) });
    const bundle = resolve(bundles, app);
    workers.push({
      name: worker(app), routes: [], compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
      ...(source ?? { modules: true, modulesRoot: bundle, scriptPath: resolve(bundle, "index.js") }),
      d1Databases: { DB: "isolated-" + app }, outboundService: relay.name,
    });
  }
  // A separate Worker runs the same bundle with independent process-local
  // state. Use the first Worker's DO namespaces, just like two isolates
  // handling one operation. Each has its own client and metadata caches.
  const mcp = workers.find(w => w.name === worker("mcp"));
  const directory = compare === "directory", reuse = compare === "reuse";
  const gatewayPair = directory || reuse || compare === "resolution" || compare === "grants" || compare === "plans" || compare === "bursts" || compare === "menus";
  if (gatewayPair) {
    // The plan comparison keeps the same issuer settings and pairs both
    // host paths on the same replica for each metadata policy.
    const bursts = compare === "bursts";
    mcp.bindings = { ...mcp.bindings,
      ...((directory || reuse) && { MCP_DIRECTORY_ENCODING: "json" }),
      MCP_METADATA_CACHE: directory || bursts || compare === "menus" ? "credential" : "off",
      MCP_GROUP_GRANTS: compare === "plans" || compare === "menus" || bursts ? "private-reads" : "separate",
      MCP_BATCH_DISCOVERY: directory || reuse || compare === "resolution" || bursts ? "on" : "private-reads" };
  }
  if (privatePolicy) {
    assert(!compare);
    assert.equal(mcp.bindings.POLICY_URL, govern);
    const directory = resolve(bundles, "policy");
    const scripts = readdirSync(directory).filter(name => name.endsWith(".js"));
    assert.equal(scripts.length, 1);
    const binding = { name: rehearsal ? worker("policy") : "fixture-govern", entrypoint: "McpPolicy" };
    if (rehearsal) {
      // Use the actual rendered service registration, without overriding
      // the selected mode, Worker name or named entrypoint.
      assert.equal(mcp.bindings.MCP_POLICY_TRANSPORT, "service");
      assert.deepEqual(mcp.serviceBindings.MCP_POLICY, binding);
    } else {
      assert(!mcp.serviceBindings.MCP_POLICY);
      mcp.bindings = { ...mcp.bindings, MCP_POLICY_TRANSPORT: "service" };
      mcp.serviceBindings = { ...mcp.serviceBindings, MCP_POLICY: binding };
    }
    workers.push({
      name: binding.name, routes: [], compatibilityDate: "2026-12-01", modules: true,
      compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
      modulesRoot: directory, scriptPath: resolve(directory, scripts[0]),
      bindings: { ISSUER: site("accounts"), CLIENT: gateway.MCP_CLIENT_ID, KEYS: privatePolicy.keys, BASE: govern },
      ...(privatePolicy.controlled && { serviceBindings: { CONTROLS: policy } }),
      outboundService: reject,
    }, {
      name: "fixture-policy-probe", routes: [], compatibilityDate: "2026-12-01", modules: true,
      serviceBindings: { LOCAL: binding }, outboundService: reject,
      script: "export default { fetch(req, env) { return env.LOCAL.fetch(req) } }",
    });
    // Applies to both gateway replicas. Any fallback is a test failure.
    mcp.outboundService = reject;
  }
  const replica = {
    ...mcp, name: "gateway-replica", routes: [],
    ...(reuse ? { bindings: { ...mcp.bindings, MCP_METADATA_CACHE: JSON.stringify({
      partition: "credential", products: ["candor", "cards", "collab", "drive", "messaging", "research"], v: 1,
    }) } } : {}),
    ...(directory ? { bindings: { ...mcp.bindings, MCP_DIRECTORY_ENCODING: "compact" } } : {}),
    ...(compare === "menus" ? { bindings: { ...mcp.bindings, MCP_TICKET_TOOLS: "guarded" } } : {}),
    ...(compare === "plans" ? { bindings: { ...mcp.bindings, MCP_METADATA_CACHE: "credential" } } : {}),
    ...(compare === "grants" ? { bindings: { ...mcp.bindings, MCP_GROUP_GRANTS: "private-reads" } } : {}),
    ...(compare === "resolution" || compare === "bursts" ? { bindings: { ...mcp.bindings, MCP_BATCH_DISCOVERY: "private-reads" } } : {}),
    durableObjects: pairs(Object.entries(mcp.durableObjects),
      ([key, config]) => [key, { ...config, scriptName: mcp.name }]),
  };
  // Optional isolated A/B. Both issuer instances have the same compiled
  // code, configuration and D1 database. Only the key check setting differs.
  const accounts = workers.find(w => w.name === worker("accounts"));
  const flag = compare === "public" ? "MCP_PUBLIC_RECHECK" : "MCP_KEY_RECHECK";
  const versions = compare && !gatewayPair ? ["read", "compare"].map(mode => ({
    ...accounts, name: "key-issuer-" + mode, routes: [],
    bindings: { ...accounts.bindings, [flag]: mode },
  })) : [];
  // Dispatch through the actual private entrypoint, never an HTTP
  // lookalike. The test bridge has no route, credentials or outbound net.
  const checks = compare === "public" ? versions.map(v => ({
    name: "binding-" + v.name, compatibilityDate: "2026-12-01", modules: true,
    serviceBindings: { LOCAL: { name: v.name, entrypoint: "McpIssuer" } },
    outboundService: reject,
    script: "export default { fetch(req, env) { return env.LOCAL.fetch(req) } }",
  })) : [];
  const observer = observations();
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port: 0, log: new Log(LogLevel.ERROR),
    handleStructuredLogs: observer.capture,
    workers: [...workers, replica, relay, connections, ...versions, ...checks],
  }));
  const db = name => mf.getD1Database(databases.get(name).name, worker(name));
  try {
    await mf.ready;
    if (privatePolicy) {
      const url = govern + "/api/v2/enforce";
      const probe = await mf.getWorker("fixture-policy-probe");
      assert.equal((await (await mf.getWorker(rehearsal ? worker("policy") : "fixture-govern")).fetch(url, { method: "POST" })).status, 404);
      assert.equal((await probe.fetch(url, { method: "POST" })).status, 401);
      assert.equal((await probe.fetch(url, { method: "POST", headers: { authorization: "Bearer invalid" } })).status, 403);
    }
    for (const [name, d] of databases) await migrate(await db(name), d.directory);
    await seed(await db("accounts"), sqlite);
    return {
      db, unexpected, health: observer.health, dispose: () => mf.dispose(),
      quota: secondary => mf.getDurableObjectNamespace("RATE_LIMITER", secondary ? replica.name : mcp.name),
      keyIssuer: async mode => {
        const version = versions.find(w => w.name === "key-issuer-" + mode);
        if (!version) throw Error("Key comparison requires its own local fixture");
        const service = await mf.getWorker(version.name);
        return async (input, options) => {
          const req = new Request(input, options);
          assert.equal(req.url, "https://accounts.admetos.org/oauth2/token");
          assert.equal(req.method, "POST");
          return service.fetch(req);
        };
      },
      privateIssuer: async mode => {
        const version = checks.find(w => w.name === "binding-key-issuer-" + mode);
        if (!version) throw Error("Issuer comparison requires its own local fixture");
        const service = await mf.getWorker(version.name);
        return async (input, options) => {
          const req = new Request(input, options);
          const url = new URL(req.url);
          assert.equal(url.origin, "https://accounts.admetos.org");
          assert((req.method === "GET" && url.pathname === "/mcp/apps") ||
            (req.method === "POST" && url.pathname === "/oauth2/token"));
          return service.fetch(req);
        };
      },
      resolution: async mode => {
        assert(gatewayPair);
        assert(["separate", "combined"].includes(mode));
        const service = await mf.getWorker(mode === "combined" ? replica.name : mcp.name);
        return async (input, options) => {
          const req = new Request(input, options);
          assert.equal(new URL(req.url).origin, site("mcp"));
          assert(!req.headers.has("origin"));
          observer.request();
          return service.fetch(req);
        };
      },
      replica: async (input, options) => {
        const req = new Request(input, options);
        assert.equal(new URL(req.url).origin, site("mcp"));
        assert(!req.headers.has("origin"));
        observer.request();
        return (await mf.getWorker(replica.name)).fetch(req);
      },
      // Public HTTP uses dispatchFetch. The getWorker RPC proxy implements
      // its own Origin rules, unrelated to a browser submitting this form.
      send: (name, url, options) => {
        assert(["accounts", "mcp"].includes(name));
        assert.equal(new URL(url).origin, site(name));
        if (name === "mcp") observer.request();
        return mf.dispatchFetch(url, { ...options, redirect: "manual" });
      },
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}
