// Run with bash scripts/sdk-owners.sh [--full] from platform/.
// Only temporary local databases. No accounts, gateway, bus or service traffic.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isMainThread, parentPort, workerData, Worker } from "node:worker_threads";
import { ObjectUrn, toolAction } from "@admetos/contracts";
import { defineApp, SDK_VERSION, ToolRefusal, z } from "@admetos/sdk/app";
import { admission, geometry, HOME_BITS } from "@admetos/sdk/geometry";
import { compareReceipt, expectCommit, records } from "@admetos/sdk/records";
import { sqliteStore } from "@admetos/sdk/storage";

const workers = 4;
const orgId = "org_example1";
const grant = { installationId: "test_lifetime", revision: 1 };
const traceparent = "00-00000000000000000000000000000001-1111111111111111-01";
const schema = z.strictObject({ title: z.string() });
const target = { argument: "urn" };
const app = defineApp({
  manifest: {
    manifestVersion: 1, id: "demo", name: "Demo", description: "Local contention workload",
    homepage: "https://demo.example", publisher: { name: "Demo", url: "https://demo.example" },
    auth: {
      redirectUris: ["https://demo.example/cb"], scopes: ["openid", "context:read", "context:write", "events:publish"],
    },
    mcp: { url: "https://demo.example/mcp" },
    objects: [{ kind: "profile", is: "document", url: "https://demo.example/profiles/{id}" }],
    events: { publishes: [{ type: "com.admetos.demo.profile.changed" }], subscribes: [] },
  },
  tools: {
    save: {
      description: "Save a title", scopes: ["context:write"], policy: { effect: "write", target },
      input: z.strictObject({ urn: ObjectUrn, title: z.string() }), output: z.object({}),
    },
    read: {
      description: "Read a title", scopes: ["context:read"], policy: { effect: "read", target },
      input: z.strictObject({ urn: ObjectUrn }), output: schema,
    },
  },
});
const root = geometry();
const branch = root.split("");
const cuts = [root, branch, branch.merge(""), root];
const signal = new AbortController().signal;
const expiresAt = Math.floor(Date.now() / 1000) + 3600;
const subject = (id) => "urn:admetos:demo:profile:" + id;
const title = "title".repeat(24);

async function context(id, worker, key, tool = "save") {
  const urn = subject(id);
  const declaration = app.manifest.mcp.tools.find((d) => d.name === tool);
  const action = await toolAction("demo", tool, declaration, tool === "save" ? { urn, title } : { urn });
  return {
    appId: "demo", action, traceparent, signal, grant, idempotencyKey: key,
    route: cuts[worker].route(orgId, urn),
    principal: {
      kind: "person", role: "member", id: "usr_" + String(id).padStart(10, "0"),
      org: { id: orgId, slug: "example" }, scopes: ["context:read", "context:write"],
      delegation: [], issuedAt: expiresAt - 3600, expiresAt,
    },
  };
}

function open(path, init = false, interrupt = false) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout=15000");
  if (init) db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA synchronous=FULL");
  assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  assert.equal(db.prepare("PRAGMA synchronous").get().synchronous, 2);
  const store = sqliteStore(db);
  if (init) store.transaction((tx) => tx.put("app/grant", JSON.stringify(grant)));
  const transaction = interrupt ? (fn) => store.transaction((tx) => fn({
    ...tx,
    put(...args) {
      tx.put(...args);
      // Deliberately end this disposable process after the first durable SQL
      // statement and before the receipt, event or COMMIT is attempted.
      process.exit(31);
    },
  })) : store.transaction;
  const collection = records({
    app, kind: "profile", schemaVersion: 1, schema, store: { transaction },
    current: (tx) => JSON.parse(tx.get("app/grant")), event: "changed",
  });
  return { store, collection, db };
}

function totals(files) {
  const counts = { record: 0, operation: 0, event: 0 };
  const distribution = [];
  for (const file of files) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
      const byKind = db.prepare("SELECT json_extract(k, '$[2]') AS kind, count(*) AS n FROM admetos_sdk_v1 WHERE k <> 'app/grant' GROUP BY 1").all();
      distribution.push(byKind.find((r) => r.kind === "record")?.n ?? 0);
      for (const { kind, n } of byKind) {
        assert(Object.hasOwn(counts, kind));
        counts[kind] += n;
      }
      // Person operations are indexed for erasure independently of the pending publisher.
      const scheduled = db.prepare("SELECT k, queue FROM admetos_sdk_v1 WHERE queue IS NOT NULL").iterate();
      let pending = 0, indexed = 0;
      for (const { k, queue } of scheduled) {
        const [, , kind, tenant, , actor, id] = JSON.parse(k);
        if (kind === "event") {
          assert.deepEqual(JSON.parse(queue), ["admetos", 1, "pending", "demo"]);
          pending++;
        } else {
          assert.equal(kind, "operation");
          assert.equal(actor, "person");
          assert.deepEqual(JSON.parse(queue), ["admetos", 1, "person-receipts", "demo", tenant, id]);
          indexed++;
        }
      }
      assert.equal(pending, byKind.find((r) => r.kind === "event")?.n ?? 0);
      assert.equal(indexed, byKind.find((r) => r.kind === "operation")?.n ?? 0);
    } finally { db.close(); }
  }
  return { ...counts, distribution, databaseBytes: files.reduce((n, file) => n + statSync(file).size, 0) };
}

async function workerRound({ files, worker, round, size }) {
  const owners = files.map((file) => open(file));
  const latencies = new Float64Array(size);
  const receipts = createHash("sha256");
  const winners = [];
  const depths = files.length === 1 ? 0 : 2;
  const unique = round === "independent";
  const race = round === "race";
  parentPort.postMessage("ready");
  await once(parentPort, "message");
  let ok = 0, refused = 0;
  try {
    for (let n = 0; n < size; n++) {
      const id = unique ? worker * size + n : n;
      const start = performance.now();
      const key = race ? "attempt-" + worker : "initial";
      try {
        const ctx = await context(id, worker, key);
        const index = depths ? ctx.route.home >>> (HOME_BITS - depths) : 0;
        const receipt = await owners[index].collection.change(ctx, 0, { title });
        assert.equal(receipt.version, 1);
        ok++;
        if (race) winners.push(n);
        receipts.update(JSON.stringify(receipt) + "\n");
      } catch (err) {
        if (!race || !(err instanceof ToolRefusal) || err.code !== "precondition_failed") throw err;
        refused++;
      }
      latencies[n] = performance.now() - start;
    }
  } finally { for (const { db } of owners) db.close(); }
  parentPort.postMessage({ ok, refused, winners, latencies, digest: receipts.digest("hex") }, [latencies.buffer]);
}

const fixed = (x) => Number(x.toFixed(3));
async function bench(dir, round, size, count) {
  const files = Array.from({ length: count }, (_, i) => join(dir, [round, count, i].join("-") + ".sqlite"));
  for (const file of files) open(file, true).db.close();
  const pool = Array.from({ length: workers }, (_, worker) =>
    new Worker(new URL(import.meta.url), { workerData: { files, worker, round, size } }));
  const stop = pool.map((worker) => once(worker, "exit"));
  try {
    await Promise.all(pool.map(async (w) => assert.deepEqual(await once(w, "message"), ["ready"])));
    const received = pool.map((w) => once(w, "message"));
    const start = performance.now();
    for (const w of pool) w.postMessage("start");
    const rows = (await Promise.all(received)).map(([r]) => r);
    const elapsedMs = performance.now() - start;
    for (const [code] of await Promise.all(stop)) assert.equal(code, 0);
    const calls = workers * size;
    const unique = round === "independent" ? calls : size;
    const receipts = rows.reduce((n, r) => n + r.ok, 0);
    const refused = rows.reduce((n, r) => n + r.refused, 0);
    assert.equal(calls, receipts + refused);
    assert.equal(refused, round === "race" ? calls - unique : 0);
    if (round === "duplicates") assert.equal(new Set(rows.map((r) => r.digest)).size, 1);
    if (round === "race") assert.equal(new Set(rows.flatMap((r) => r.winners)).size, unique);
    const durable = totals(files);
    for (const kind of ["record", "event", "operation"]) assert.equal(durable[kind], unique);
    const ms = rows.flatMap((r) => Array.from(r.latencies)).sort((a, b) => a - b);
    const q = (p) => fixed(ms[Math.ceil(ms.length * p) - 1]);
    const result = {
      round, files: count, calls, receipts, preconditionFailed: refused, durable,
      elapsedMs: fixed(elapsedMs), callsPerSecond: fixed(calls * 1000 / elapsedMs),
      latencyMs: { p50: q(0.50), p95: q(0.95), p99: q(0.99), max: q(1) },
    };
    console.error(round, count, "files:", calls, "calls,", unique, "commits");
    return result;
  } finally { await Promise.all(pool.map((w) => w.terminate())); }
}

async function controls(dir) {
  const file = join(dir, "controls.sqlite");
  open(file, true).db.close();
  const interrupted = (where, code) => {
    const child = spawnSync(process.execPath, [import.meta.filename, "--interrupt", where, file], { timeout: 15_000 });
    assert.equal(child.status, code, child.stderr.toString());
  };
  interrupted("during", 31);
  const during = totals([file]);
  for (const k of ["record", "operation", "event"]) assert.equal(during[k], 0);
  interrupted("after", 32);
  const after = totals([file]);
  for (const k of ["record", "operation", "event"]) assert.equal(after[k], 1);
  const first = open(file), second = open(file);
  let witness;
  try {
    const reader = await context(1, 1, "original", "read");
    const receipt = first.collection.receipt(reader, "original");
    assert.equal(receipt.version, 1);
    witness = {
      label: "synthetic recipient read after reply loss",
      operation: "original", expectedVersion: 0, grantRevision: grant.revision, home: reader.route.home,
      requested: { urn: reader.route.subject, title }, receipt,
    };
    const expected = await expectCommit(app, "save", witness.requested, {
      orgId, principal: { kind: "person", id: "usr_0000000001" }, expectedVersion: 0, idempotencyKey: "original",
    });
    assert.equal(compareReceipt(expected, receipt).kind, "match");
    assert.deepEqual(await first.collection.change(await context(1, 2, "original"), 0, { title }), receipt);
    const stale = await context(2, 0, "stale");
    second.store.transaction((tx) => tx.delete("app/grant"));
    second.store.transaction((tx) => tx.put("app/grant", JSON.stringify({ ...grant, revision: 3 })));
    await assert.rejects(first.collection.change(stale, 0, { title }), { code: "forbidden" });
  } finally { first.db.close(); second.db.close(); }
  const end = totals([file]);
  for (const k of ["record", "operation", "event"]) assert.equal(end[k], 1);
  return { during, after, afterReconciliationAndRegrant: end, witness };
}

function pressure() {
  const one = (perWorkspace, perCell, layout, expected) => {
    const gate = admission({ total: 64, perWorkspace, perCell }, layout);
    const tickets = [];
    for (let i = 0; i < 500; i++) {
      const t = gate.enter("tenant_a", subject(1));
      if (t.ok) tickets.push(t);
    }
    const probe = gate.enter("tenant_b", subject(1));
    const answer = probe.ok ? "admitted" : probe.reason;
    assert.equal(answer, expected);
    if (probe.ok) probe.release();
    for (const t of tickets) t.release();
    assert.deepEqual(gate.stats(), { active: 0, workspaces: 0, cells: 0, revision: layout.layout.revision });
    return { firstAdmitted: tickets.length, second: answer };
  };
  return {
    globalOnly: one(64, 64, root, "total"),
    workspace: one(16, 64, root, "admitted"),
    saturatedCell: one(64, 16, root, "cell"),
    differentCells: one(64, 16, geometry({ geometryVersion: 1, depth: 12, revision: 2, splits: [] }), "admitted"),
  };
}

if (!isMainThread) await workerRound(workerData);
else if (process.argv[2] === "--interrupt") {
  const { collection } = open(process.argv[4], false, process.argv[3] === "during");
  await collection.change(await context(1, 0, "original"), 0, { title });
  process.exit(32); // committed, without returning a receipt to the parent
} else {
  const full = process.argv.includes("--full");
  const dir = mkdtempSync(join(tmpdir(), "admetos-sdk-owners-"));
  try {
    const interrupted = await controls(dir);
    const admission = pressure();
    const results = [];
    const order = process.argv.includes("--reverse") ? [4, 1] : [1, 4];
    for (const [round, n] of [["independent", 5000], ["duplicates", 1000], ["race", 1000]]) {
      for (const count of order) results.push(await bench(dir, round, full ? n : 25, count));
    }
    console.log(JSON.stringify({
      experiment: 1, sdk: SDK_VERSION, node: process.version, sqlite: process.versions.sqlite, workers, full,
      platform: process.platform, arch: process.arch, settings: { journal: "wal", synchronous: "FULL", busyTimeoutMs: 15000 },
      interrupted, admission, results,
    }, null, 2));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
