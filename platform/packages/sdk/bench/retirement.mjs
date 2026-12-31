// Storage accounting, not a throughput test. Use isolated new SQLite files.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { ObjectUrn, preparedOperationKey, toolAction } from "@admetos/contracts";
import { defineApp, SDK_VERSION, z } from "@admetos/sdk/app";
import { geometry } from "@admetos/sdk/geometry";
import { records, retireReceipts } from "@admetos/sdk/records";
import { sqliteStore } from "@admetos/sdk/storage";

const count = 8192, subjects = 32, interval = 128, hold = 1024, limit = 128;
const start = 1_800_000_000_000;
const orgId = "org_example1", appId = "demo";
const grant = { installationId: "00000000-1111-4222-8333-444444444444", revision: 7 };
const traceparent = "00-11111111111111111111111111111111-2222222222222222-01";
const signal = new AbortController().signal;
const top = geometry();
const home = (i) => "urn:admetos:demo:profile:" + (i % subjects);
const sha = (s) => createHash("sha256").update(s).digest("hex");
const app = defineApp({
  manifest: {
    manifestVersion: 1, id: appId, name: "Demo", description: "Receipt storage accounting",
    homepage: "https://demo.example", publisher: { name: "Demo", url: "https://demo.example" },
    auth: { redirectUris: ["https://demo.example/callback"], scopes: ["openid", "context:write"],
      agents: { scopes: ["context:write"] } },
    mcp: { url: "https://demo.example/mcp" },
    objects: [{ kind: "profile", is: "document", url: "https://demo.example/profiles/{id}" }],
  },
  tools: {
    save: {
      description: "Write a profile", scopes: ["context:write"], agents: true,
      input: z.strictObject({ urn: ObjectUrn, version: z.number().int().nonnegative(), n: z.number().int() }),
      output: z.strictObject({ version: z.number() }), policy: { effect: "write", target: { argument: "urn" } },
    },
  },
});
const spec = app.manifest.mcp.tools[0];
const dir = mkdtempSync(join(tmpdir(), "sdk-retire-"));

function measure(db, file) {
  const counts = db.prepare(`
    SELECT json_extract(k,'$[2]') AS kind, COUNT(*) AS n,
           SUM(length(CAST(k AS BLOB)) + length(CAST(v AS BLOB)) +
               coalesce(length(CAST(queue AS BLOB)),0)) AS payload
    FROM admetos_sdk_v1 GROUP BY kind ORDER BY kind`).all();
  const bytes = statSync(file).size;
  const pageBytes = db.prepare("PRAGMA page_size").get().page_size;
  const pages = db.prepare("PRAGMA page_count").get().page_count;
  const unused = db.prepare("PRAGMA freelist_count").get().freelist_count;
  assert.equal(bytes, pages * pageBytes);
  const items = Object.fromEntries(counts.map((r) => [r.kind, r.n]));
  const records = db.prepare(`SELECT k, v FROM admetos_sdk_v1
    WHERE json_extract(k, '$[2]')='record' ORDER BY k`).all();
  assert.equal(records.length, subjects);
  for (const row of records) {
    const i = Number(JSON.parse(row.k)[4].split(":").at(-1));
    assert.deepEqual(JSON.parse(row.v), { schemaVersion: 1, version: count / subjects, value: { n: count - subjects + i } });
  }
  return {
    items, rows: counts.reduce((a, r) => a + r.n, 0), payloadBytes: counts.reduce((a, r) => a + r.payload, 0),
    pageBytes, pages, unused, bytes, recordsHash: sha(JSON.stringify(records)),
  };
}

async function run(policy) {
  const path = join(dir, policy + ".sqlite");
  let db = new DatabaseSync(path);
  db.exec("PRAGMA page_size=4096; PRAGMA auto_vacuum=NONE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL");
  const sqlite = db.prepare("SELECT sqlite_version() AS version").get().version;
  const timed = policy === "backlog" || policy === "rolling";
  const epoch = Math.floor(Date.now()/1000);
  const permanent = policy === "ordinary";
  let store = sqliteStore(db), tick = start;
  const book = () => records({
    app, kind: "profile", schema: z.strictObject({ n: z.number().int() }), store, schemaVersion: 1,
    current: () => grant, now: () => tick, retainPreparedForMs: timed ? hold : undefined,
  });
  const owner = book();
  const pages = [];
  const samples = [];
  let total = 0, peak = 0;
  function drain() {
    let page;
    do {
      page = retireReceipts({ store, appId, limit, now: () => tick });
      assert(page.deleted <= limit && (!page.more || page.deleted === limit));
      pages.push(page.deleted);
      total += page.deleted;
    } while (page.more);
  }
  try {
    for (let i = 0; i < count; i++) {
      tick = start + i;
      const subject = home(i), expectedVersion = Math.floor(i/subjects);
      const actor = expectedVersion % 2 ?
        { kind: "agent", id: "agt_test0001" } : { kind: "person", id: "usr_test0001" };
      // Stable keys across files to isolate index and queue costs. Real
      // callers use fresh unpredictable nonces from collection.prepare().
      const nonce = sha("synthetic:" + i).slice(0,32);
      const idempotencyKey = permanent ? nonce :
        await preparedOperationKey({ orgId, subject, principal: actor, grant, expectedVersion, nonce });
      const action = await toolAction(appId, "save", spec, { urn: subject, version: expectedVersion, n: i });
      const request = {
        signal, appId, grant, traceparent, action, idempotencyKey, route: top.route(orgId, subject),
        principal: { ...actor, role: actor.kind === "agent" ? "agent" : "member", org: { id: orgId, slug: "example" },
          delegation: [], issuedAt: epoch, expiresAt: epoch + 3600, scopes: ["context:write"] },
      };
      const value = { n: i };
      const receipt = await owner.change(request, expectedVersion, value);
      assert.equal(receipt.version, expectedVersion+1);
      if (i % 257 === 0 || i === count-1) samples.push({ request, value, receipt, expectedVersion });
      peak = Math.max(peak, i+1-total);
      if (policy === "rolling" && (i+1) % interval === 0) drain();
    }
    const end = measure(db, path);
    assert.equal(end.items.operation, policy === "rolling" ? hold : count);
    const retained = count - total;
    assert.equal(end.items["receipt-retirement"] ?? 0, timed ? retained/2 : 0);
    db.close();
    db = new DatabaseSync(path);
    store = sqliteStore(db);
    tick = start + count-1 + hold;
    drain();
    const after = measure(db, path);
    assert.equal(total, timed ? count : 0);
    assert.equal(after.rows, timed ? subjects : subjects + count);
    const reopened = book();
    let rejected = 0, replayed = 0;
    for (const { request, value, receipt, expectedVersion } of samples) {
      if (timed) {
        await assert.rejects(reopened.change(request, expectedVersion, value), /precondition_failed/);
        await assert.rejects(reopened.change(request, count / subjects, value), /conflict/);
        rejected += 2;
      } else {
        assert.deepEqual(await reopened.change(request, expectedVersion, value), receipt);
        replayed++;
      }
    }
    assert.deepEqual(measure(db,path), after);
    // Offline file size control only. The SDK never vacuums the application's database.
    db.exec("VACUUM");
    const compact = measure(db, path);
    assert.equal(after.payloadBytes, compact.payloadBytes);
    assert.equal(end.recordsHash, after.recordsHash);
    assert.equal(after.recordsHash, compact.recordsHash);
    return { policy, sqlite, end, after, compact, retained, peak, pages, total, rejected, replayed };
  } finally {
    db.close();
  }
}

try {
  const results = [];
  for (const policy of ["ordinary", "prepared", "backlog", "rolling"]) {
    results.push(await run(policy));
    console.error("Checked", policy, "receipt policy");
  }
  assert.equal(new Set(results.map((row) => row.after.recordsHash)).size, 1);
  console.log(JSON.stringify({
    experiment: 1, sdk: SDK_VERSION, node: process.version, platform: process.platform, arch: process.arch,
    count, subjects, interval, hold, limit, start, results,
  }, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
