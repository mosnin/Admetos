import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { Log, LogLevel, Miniflare, Response } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { build } from "esbuild";

const platform = fileURLToPath(new URL("../../", import.meta.url));
export const ISSUER = "https://accounts.admetos.org",
  WEB = "https://app.admetos.org",
  STORE = "https://drive.admetos.org";
const registered = Object.freeze({ WEB, ISSUER, STORE });
// Only a dedicated, ephemeral browser is allowed to reach the interactive
// fixture. It must never show a product or account on a real .org hostname.
const reviewSites = Object.freeze({
  WEB: "https://app.admetos.test",
  ISSUER: "https://accounts.admetos.test",
  STORE: "https://drive.admetos.test",
});
const key = () => randomBytes(32).toString("base64");
const worker = (worker, exportName) => ({ type: "worker", worker, exportName });
const local = (handler) => ({ type: "fetcher", handler });
const unavailable = local(async () => new Response(null, { status: 503 }));
const d1 = (id) => ({ type: "d1", id });
async function bundle(entry, quiet) {
  const out = await build({
    absWorkingDir: platform,
    // Keep interactive file paths and account events out of terminal logs.
    drop: quiet ? ["console"] : [],
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    target: "es2022",
    format: "esm",
    conditions: ["workerd", "worker", "browser"],
    mainFields: ["module", "main"],
    external: ["cloudflare:*", "node:*"],
    write: false,
    logLevel: "silent",
  });
  const script = out.outputFiles[0].text;
  return { mainModule: "worker.mjs", modulesRoot: platform, modules: { "worker.mjs": { type: "esm", contents: script } } };
}
async function migrations(runtime, worker, dir, binding = "DB") {
  const db = await runtime.getD1Database(binding, worker);
  const folder = join(platform, dir, "migrations");
  for (const name of (await readdir(folder)).filter((n) => n.endsWith(".sql")).sort()) {
    const statements = unstable_splitSqlQuery(await readFile(join(folder, name), "utf8"));
    try {
      await db.batch(statements.map((s) => db.prepare(s)));
    } catch (e) {
      throw new Error("Failed to apply " + name, { cause: e });
    }
  }
  return db;
}
const root = join(platform, "apps/web/dist");
async function readAssetHeaders() {
  const lines = (await readFile(join(root, "_headers"), "utf8")).trim().split(/\r?\n/);
  assert.equal(lines.shift(), "/*");
  const headers = {};
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const field = /^\s+([^:]+):\s*(.+)$/.exec(line);
    assert(field, "Update the signed-in test to follow the new Web asset rules");
    headers[field[1]] = field[2];
  }
  return headers;
}
const types = {
  ".js": "application/javascript",
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
};
export async function publicAccountAsset(path) {
  const r = await asset({ method: "GET", url: ISSUER + path }, join(platform, "apps/accounts/public"));
  return { body: await r.arrayBuffer(), status: r.status, headers: [...r.headers], cookies: [] };
}
async function asset(req, directory = root, headers = {}) {
  let path = new URL(req.url).pathname;
  if (req.method !== "GET" || !/^\/[a-zA-Z0-9_.\/-]*$/.test(path) || path.includes("..")) return new Response(null, { status: 404 });
  if (!extname(path)) path = "/index.html";
  const type = types[extname(path)];
  const contents = type && (await readFile(join(directory, path)).catch(() => null));
  return contents ? new Response(contents, { headers: { ...headers, "content-type": type } }) : new Response(null, { status: 404 });
}
export async function script(name, entry, bindings = {}, outboundService = unavailable, objects = {}, vars = {}, quiet = false) {
  const env = { ...bindings },
    exports = {};
  for (const [k, value] of Object.entries(vars)) env[k] = { type: "text", value };
  for (const [binding, exportName] of Object.entries(objects)) {
    exports[exportName] = { type: "durable-object", storage: "sqlite" };
    env[binding] = { type: "durable-object", worker: name, exportName };
  }
  return {
    config: {
      name,
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
      manifest: await bundle(entry, quiet),
      env,
      exports,
    },
    dev: { rootPath: platform, outboundService, unsafeRegisterWorker: false },
  };
}
export async function start({ withEditor = false, review = false } = {}) {
  if (withEditor && review) throw Error("The interactive workspace does not install external products");
  const sites = review ? reviewSites : registered;
  const { WEB, ISSUER, STORE } = sites;
  await readFile(join(root, "index.html"));
  const assetHeaders = await readAssetHeaders();
  if (review) {
    const name = "Content-Security-Policy";
    assetHeaders[name] = assetHeaders[name].replaceAll(registered.ISSUER, ISSUER);
  }
  // Keep the test on the exact entry modules used by Wrangler.
  for (const [app, path] of [
    ["web", "worker/entry.ts"],
    ["accounts", "src/index.ts"],
    ["drive", "src/index.ts"],
    ["collab", "src/index.ts"],
  ]) {
    const config = await readFile(join(platform, "apps", app, "wrangler.toml"), "utf8");
    assert.equal(config.match(/^main\s*=\s*"([^"]+)"/m)?.[1], path, "Update the local Files test for " + app);
  }
  const relayKey = key(),
    secret = key(),
    deliveryKey = key(),
    codes = new Map(),
    inspections = [],
    faults = new Map(),
    denied = [];
  const authVars = { ISSUER, BETTER_AUTH_SECRET: secret };
  const mail = local(async (req) => {
    if (
      req.url === "https://api.postmarkapp.com/email" &&
      req.method === "POST" &&
      req.headers.get("x-postmark-server-token") === deliveryKey
    ) {
      const body = await req.json();
      const code = body.TextBody?.match(/\b[0-9]{6,8}\b/)?.[0];
      if (!code || !/^(amelia|casey)@example\.test$/.test(body.To)) return new Response(null, { status: 400 });
      codes.set(body.To, code);
      return Response.json({ ErrorCode: 0 });
    }
    denied.push(new URL(req.url).origin);
    return new Response(null, { status: 503 });
  });
  const scan = local(async (req) => {
    if (req.url !== "https://files-scanner.internal/scan" || req.method !== "POST") return new Response(null, { status: 404 });
    const digest = createHash("sha256");
    let bytes = 0;
    for await (const chunk of req.body ?? []) {
      bytes += chunk.length;
      digest.update(chunk);
    }
    if (bytes !== Number(req.headers.get("x-files-length"))) return new Response(null, { status: 400 });
    const hash = digest.digest("hex");
    inspections.push(hash);
    const fault = faults.get(hash);
    if (fault === "offline") return new Response(null, { status: 503 });
    if (fault === "partial") return Response.json({ verdict: "clean", bytes: bytes - 1 });
    if (fault === "reject") return Response.json({ verdict: "blocked", bytes });
    return Response.json({ verdict: "clean", bytes });
  });
  const localScript = (name, entry, bindings, outboundService, objects, vars) =>
    script(name, entry, bindings, outboundService, objects, vars, review);
  const workers = await Promise.all([
    localScript(
      "relay",
      "e2e/files/session-relay.ts",
      { WEB: worker("web"), ACCOUNTS: worker("accounts"), DRIVE: worker("drive") },
      unavailable,
      {},
      { RELAY_KEY: relayKey, FILES_LOCAL_REVIEW: review ? "1" : "0" },
    ),
    localScript(
      "web",
      "apps/web/worker/entry.ts",
      {
        FILES_IDENTITY: worker("accounts", "FilesIdentity"),
        DRIVE: worker("drive", "DriveStore"),
        COLLAB: worker("collab", "CollabService"),
        ASSETS: local((req) => asset(req, root, assetHeaders)),
      },
      worker("accounts"),
      { VAULT: "SessionVault" },
      { ISSUER, APP_ORIGIN: WEB, SESSION_KEY: key() },
    ),
    localScript(
      "accounts",
      "apps/accounts/src/index.ts",
      { DB: d1("accounts-store"), DRIVE: worker("drive", "DriveStore") },
      mail,
      {},
      { ...authVars, POSTMARK_TOKEN: deliveryKey, MAIL_FROM: "login@example.test" },
    ),
    localScript(
      "drive",
      "apps/drive/src/index.ts",
      {
        DB: d1("files-store"),
        FILES: { type: "r2", name: "local-files" },
        FILES_ACCOUNTS: worker("accounts", "FilesAuthority"),
        FILES_SCANNER: scan,
      },
      worker("accounts"),
      { RATE_LIMITER: "RateLimitCounter", LIVE_TEXT: "FilesTextRoom" },
      { ISSUER, PUBLIC_URL: STORE, DRIVE_URL_SECRET: key(), FILES_REQUIRE_SCANNER: "1", ...(review ? { FILES_SCAN_LIMIT_MIB: "64" } : {}) },
    ),
    localScript(
      "collab",
      "apps/collab/src/index.ts",
      { COLLAB_DB: d1("files-rooms"), DRIVE: worker("drive", "DriveStore") },
      worker("accounts"),
      { COLLAB_ROOM: "CollabRoom" },
      { ISSUER },
    ),
    localScript(
      "fixtures",
      "e2e/files/session-fixtures.ts",
      { DB: d1("accounts-store"), ACCOUNTS: worker("accounts"), DRIVE: worker("drive") },
      unavailable,
      {},
      { ...authVars, TEST_ONLY: "local-files-browser" },
    ),
  ]);
  const front = workers.find((w) => w.config.name === "web");
  const storage = await mkdtemp(join(tmpdir(), "files-signed-test-"));
  const opts = {
    resourcePersistencePath: storage,
    cf: false,
    host: "127.0.0.1",
    telemetry: { enabled: false },
    enableDevRegistry: false,
    logRequests: false,
    ...(review ? { log: new Log(LogLevel.NONE) } : {}),
    workers,
  };
  let runtime;
  async function close() {
    try {
      await runtime?.dispose();
    } finally {
      await rm(storage, { recursive: true, force: true });
    }
  }
  try {
    runtime = new Miniflare(opts);
    await runtime.ready;
    await migrations(runtime, "accounts", "apps/accounts");
    const fixtures = await runtime.getWorker("fixtures");
    const { clientId, clientSecret, ...people } = await fixtures.createPeople(withEditor, review);
    front.config.env.CLIENT_ID = { type: "text", value: clientId };
    front.config.env.CLIENT_SECRET = { type: "text", value: clientSecret };
    await runtime.setOptions(opts);
    const db = await runtime.getD1Database("DB", "accounts");
    assert(await db.prepare('SELECT id FROM "user" WHERE id=?').bind(people.owner.id).first());
    const store = await migrations(runtime, "drive", "apps/drive");
    await migrations(runtime, "collab", "packages/collab", "COLLAB_DB");
    return {
      runtime,
      sites,
      review,
      relayKey,
      db,
      store,
      people,
      codes,
      inspections,
      faults,
      denied,
      close,
      async restart() {
        await runtime.dispose();
        runtime = new Miniflare(opts);
        await runtime.ready;
        this.runtime = runtime;
        this.db = await runtime.getD1Database("DB", "accounts");
        this.store = await runtime.getD1Database("DB", "drive");
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
