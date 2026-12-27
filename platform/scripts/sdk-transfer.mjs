// Synthetic local files. Measure the exact serialized private messages of the installed adapter.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const grouped = process.argv.includes("--grouped");
const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const installed = name => {
  const path = require.resolve("@admetos/sdk/" + name);
  assert(path.startsWith(project + sep), "Use an installed project");
  return import(pathToFileURL(path).href);
};
const { planTransfer, stopTransfer, copyTransfer, commitTransfer, inspectTransfer, receiveTransfer,
  activateTransfer, reserveTransferTarget } = await installed("writer-transfer");
const { openWriter, initializeOwner, splitOwner, recoverWriters, writerChange } = await installed("owners");
const { storeKey } = await installed("storage");
const { homeOf } = await installed("geometry");
const org = "org_example1";
const urn = n => "urn:admetos:demo:profile:" + n;
const record = n => storeKey("record", org, urn(n), "lifetime-1");
const bio = "Studio · 東京 ".repeat(24);
const row = (id, changed) => JSON.stringify({ schemaVersion: 1, version: changed ? 2 : 1,
  value: { displayName: "Person " + id, status: changed ? "B" : "A", bio } });
const member = storeKey("member", "demo", org, "usr_12345678");
const erased = JSON.stringify({ installationId: "i", role: null, teams: [], erased: true, validFrom: 1 });
const grant = storeKey("agent", "demo", org, "agt_test0001");
const pending = { queue: storeKey("person-erasure", "demo"), at: 0 };
const sides = ["left", "right"];

function peak(path) {
  const pairs = readFileSync(path);
  const ids = [];
  let prefix;
  for (let i = 0; i < pairs.length; i += 8) {
    const home = pairs.readUInt32LE(i), id = pairs.readUInt32LE(i+4);
    assert(id < 1e9 && (i === 0 || id > ids.at(-1)));
    assert.equal(home, homeOf(org, urn(id)));
    prefix ??= (home >>> 12).toString(2).padStart(12, "0");
    assert.equal(home >>> 12, parseInt(prefix, 2));
    ids.push(id);
  }
  assert.equal(ids.length, 245818);
  return { ids: ids.sort(), source: { prefix, population: 1e9,
    pairs: createHash("sha256").update(pairs).digest("hex") } };
}

function fixture(n) {
  return { ids: Array.from({ length: n }, (_, i) => i).sort(), source: { prefix: "", population: n } };
}

function checkedFile(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA synchronous=FULL");
  assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "delete");
  return db;
}

function changes(trace, i, total) {
  if (trace === "all") return "edit";
  if (trace === "spread" && i % 64 === 0) return "edit";
  if (trace === "cluster" && i < Math.ceil(total / 64)) return "edit";
  if (trace === "replace" && i % 64 === 0) return "replace";
  if (trace === "tail" && i >= total / 2) return "delete";
  return "";
}

function writeProfiles(store, ids, trace) {
  let written = 0, removed = 0;
  for (let base=0; base < ids.length; base+=256) {
    const work = [];
    for (let i=base; i < Math.min(ids.length, base+256); i++) {
      const edit = trace === "baseline" ? "create" : changes(trace, i, ids.length);
      if (edit) work.push([i, edit]);
    }
    if (work.length) store.transaction(tx => {
      for (const [i, edit] of work) {
        const id = ids[i];
        if (edit === "delete" || edit === "replace") {
          tx.delete(record(id));
          removed++;
        }
        if (edit !== "delete") {
          const target = edit === "replace" ? 1e9+i : id;
          tx.put(record(target), row(target, edit === "edit"));
          written++;
        }
      }
    });
  }
  return { written, removed };
}

function stats() {
  return { reads: 0, writes: 0, scanStatements: 0, scanRows: 0, statements: 0, inserted: 0 };
}

// Count work at the SQL port. scanRows counts tuples fetched by the keyset reader,
// including any tuples returned but unused. It excludes SQLite's internal index work.
function countSQL(db, counters) {
  return {
    exec(sql) {
      const c = counters();
      c.statements++;
      if (sql === "BEGIN") c.reads++;
      if (sql === "BEGIN IMMEDIATE") c.writes++;
      return db.exec(sql);
    },
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        all(...args) {
          const result = statement.all(...args);
          const c = counters();
          c.statements++;
          if (sql.includes(" AS src WHERE src.k>?")) {
            c.scanStatements++;
            c.scanRows += result.length;
          }
          return result;
        },
        run(...args) {
          const c = counters();
          c.statements++;
          if (sql.startsWith("INSERT INTO main.admetos_sdk_v1")) c.inserted++;
          return statement.run(...args);
        },
      };
    },
  };
}

function traffic() {
  return { calls: 0, request: 0, reply: 0, largestRequest: 0, replaced: 0, compared: 0, trimmed: 0,
    ...(grouped ? { matched: 0, patched: 0, largestReply: 0 } : {}) };
}

function hop(c, request, handle) {
  const body = JSON.stringify(request);
  const bytes = Buffer.byteLength(body);
  c.calls++;
  c.request += bytes;
  c.largestRequest = Math.max(c.largestRequest, bytes);
  if (request.kind === "replace") c.replaced++;
  if (request.kind === "compare") c.compared++;
  if (request.kind === "patch") c.patched++;
  if (request.kind === "match") c.matched++;
  const reply = JSON.stringify(handle(JSON.parse(body)));
  c.reply += Buffer.byteLength(reply);
  if (grouped) {
    c.largestReply = Math.max(c.largestReply, Buffer.byteLength(reply));
    assert(c.largestReply <= 65536);
  }
  const result = JSON.parse(reply);
  if (result.kind === "trimmed") c.trimmed++;
  return result;
}

function image(db, leaf) {
  const hash = createHash("sha256").update("admetos.writer-transfer/1\n");
  const cursor = db.prepare("SELECT k,v,queue,at FROM admetos_sdk_v1 WHERE k<>? ORDER BY k");
  let rows = 0, bytes = 0, records = 0;
  for (const { k, v, queue, at } of cursor.iterate(storeKey("physical-owner"))) {
    if (k !== grant && k !== member) {
      const [, , kind, orgId, subject] = JSON.parse(k);
      assert.equal(kind, "record");
      assert.equal(orgId, org);
      assert(homeOf(orgId, subject).toString(2).padStart(24, "0").startsWith(leaf.prefix));
      records++;
    }
    rows++;
    bytes += Buffer.byteLength(k) + Buffer.byteLength(v) + Buffer.byteLength(queue ?? "");
    hash.update(JSON.stringify([k,v,queue,at])).update("\n");
  }
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(openWriter(db, leaf).transaction(tx => tx.due(pending.queue, 0, 2))[0].key, member);
  return { rows, bytes, sha256: hash.digest("hex"), records };
}

async function trial(input, seed, trace, width, strategy = grouped ? "reuse" : "compare") {
  const { ids, source: { prefix } } = input;
  const name = [ids.length, seed ? "seed" : "cold", trace, width, ...(grouped ? [strategy] : [])].join("-");
  const dir = mkdtempSync(join(tmpdir(), "sdk-writer-copy-"));
  const open = new Set();
  const connect = path => {
    const db = checkedFile(path);
    open.add(db);
    return db;
  };
  const files = new Map();
  const pathFor = w => files.get(w.ownerId) ?? join(dir, w.ownerId + ".db");
  const sizes = () => Object.fromEntries(["source","left","right"].map(k => [k, statSync(files.get(k)).size]));
  const times = {}, disk = {}, costs = {};
  let phase;
  async function run(label, work) {
    const start = performance.now();
    phase = costs[label] = {
      sql: { source: stats(), left: stats(), right: stats() },
      wires: { left: traffic(), right: traffic() },
    };
    try { return await work(); }
    finally { phase = undefined; times[label] = Math.round(performance.now() - start); disk[label] = sizes(); }
  }
  try {
    const rootFile = join(dir,"root.db");
    let main = connect(rootFile);
    const root = initializeOwner(main, "demo");
    files.set(root.ownerId, rootFile);
    let parent = root;
    for (const bit of prefix) {
      const division = splitOwner(main, parent, {
        review: { reference: "before-population", maxRows: 0, maxSharedRows: 0 }, pathFor,
      });
      parent = bit === "1" ? division.right : division.left;
      main = connect(pathFor(parent));
    }
    assert.equal(parent.prefix, prefix);
    files.set("source", pathFor(parent));
    const store = openWriter(main, parent);
    const start = performance.now();
    const baseline = writeProfiles(store, ids, "baseline");
    store.transaction(tx => {
      tx.put(grant, "withdrawn");
      tx.put(member, erased, pending);
    });
    times.load = Math.round(performance.now() - start);
    const targets = {}, slots = {}, sources = {};
    const src = countSQL(main, () => phase.sql.source);
    for (const side of sides) {
      const path = join(dir, side + ".db");
      const db = connect(path);
      const slot = reserveTransferTarget(db);
      files.set(side, path);
      files.set(slot, path);
      slots[side] = slot;
      targets[side] = db;
      sources[side] = countSQL(db, () => phase.sql[side]);
    }
    const plan = planTransfer(parent, { ...slots, review: { reference: "trial-1", maxRows: ids.length + 2, maxSharedRows: 2 },
      maxBytes: (ids.length + 2)*2048 });
    const config = { plan: Buffer.byteLength(JSON.stringify(plan)), stop: 0 };
    disk.before = sizes();
    function exchange(session) {
      return async (slot, message) => {
        const side = slot === slots.left ? "left" : "right";
        assert.equal(slots[side], slot);
        return hop(phase.wires[side], message, body => receiveTransfer(sources[side], slot, session, body));
      };
    }
    async function copy(session) {
      const send = exchange(session);
      const reports = await Promise.all(sides.map(async side => {
        let result, pages=0, sentRows=0, sentBytes=0, reusedRows=0, reusedBytes=0, trims=0, passes=0;
        do {
          result = await copyTransfer(src, session, side, send, { maxPages: 4096, rowsPerPage: width, strategy });
          pages += result.pages;
          sentRows += result.sentRows;
          sentBytes += result.sentBytes;
          reusedRows += result.reusedRows;
          reusedBytes += result.reusedBytes;
          trims += result.trims;
          passes++;
          assert(passes <= ids.length + 3);
        } while (!result.complete);
        const { scanned, rows, bytes } = result;
        assert.equal(rows, sentRows + reusedRows);
        assert.equal(bytes, sentBytes + reusedBytes);
        assert(phase.wires[side].largestRequest <= 2**21);
        return [side, { scanned, rows, bytes, pages, sentRows, sentBytes, reusedRows, reusedBytes, trims, passes }];
      }));
      return Object.fromEntries(reports);
    }
    const initial = seed ? await run("seed", () => copy(plan)) : null;
    const writes = writeProfiles(store, ids, trace);
    const stop = await run("stop", () => stopTransfer(src, plan));
    assert.throws(() => store.transaction(() => {}));
    config.stop = Buffer.byteLength(JSON.stringify(stop));
    const final = await run("copy", () => copy(stop));
    const change = await run("commit", () => commitTransfer(src, stop, exchange(stop)));
    assert.equal(inspectTransfer(main, parent).state, "committed");
    await run("open", async () => {
      for (const side of sides) {
        const read = async w => hop(phase.wires[side], w, binding => inspectTransfer(src, binding));
        const binding = await activateTransfer(sources[side], plan[side], stop, read);
        assert.deepEqual(binding, change[side]);
      }
    });
    const history = recoverWriters(root, { maxFiles: 32, read: binding => {
      const f = connect(pathFor(binding));
      return writerChange(f, binding);
    } });
    assert.equal(history.leaves.length, prefix.length + 2);
    const images = {};
    for (const side of sides) {
      const { records, ...actual } = image(targets[side], change[side]);
      assert.deepEqual(actual, stop[side]);
      images[side] = { records, ...actual };
    }
    assert.equal(images.left.records + images.right.records, ids.length - (trace==="tail" ? writes.removed : 0));
    const outcome = { name, profiles: ids.length, seed, trace, width, ...(grouped ? { strategy } : {}), baseline, writes, config, initial, final, costs,
      source: { ...stop.counts, bytes: stop.bytes, sharedBytes: stop.sharedBytes }, images };
    const observed = { times, disk, peakRssKiB: process.resourceUsage().maxRSS };
    console.error(name, "completed", times, "ms");
    return { outcome, observed };
  } finally {
    for (const db of open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const file = process.argv.slice(3).find(arg => arg !== "--grouped");
const chosen = file ? peak(file) : fixture(4096);
const baseline = file ? [[false, "spread", 32], [true, "spread", 32]] : [
  [false, "spread", 32], [true, "quiet", 32], [true, "spread", 32], [true, "cluster", 32],
  [true, "replace", 32], [true, "tail", 32], [true, "all", 32],
  ...[16,8,4,1].map(width => [true, "spread", width]),
];
const large = file ? [[false, "spread", 512], [true, "spread", 512]] : [
  [false, "spread", 512], [true, "quiet", 512], [true, "spread", 512], [true, "cluster", 512],
  [true, "replace", 512], [true, "tail", 512], [true, "all", 512], [true, "all", 512, "replace"],
  [true, "spread", 512, "compare"], ...[32,128,1024].map(width => [true, "spread", width]),
];
const results = [];
if (!file) results.push(await trial(fixture(5), false, "quiet", grouped ? 512 : 32));
for (const args of grouped ? large : baseline) results.push(await trial(chosen, ...args));
console.log(JSON.stringify({
  experiment: grouped ? 2 : 1, node: process.version, platform: process.platform, arch: process.arch, sqlite: process.versions.sqlite,
  source: chosen.source, outcomes: results.map(r => r.outcome), observed: results.map(r => r.observed),
}, null, 2));
