// Run from sdk-range-move.mjs with --join. Files, IDs and credentials are synthetic.
// The only process stopped by this fixture is its own dedicated child.
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [project, mode, phase] = process.argv.slice(2);
const base = resolve(project);
const file = createRequire(join(base, "package.json")).resolve("@admetos/sdk/owners");
assert(file.startsWith(base + sep));
const { inspectWriter, joinWriters, openWriter, OwnerUnavailable, recoverWriters, replayWriters, writerChange } = await import(pathToFileURL(file));

const pathFor = (dir, root) => binding => join(dir, binding.ownerId === root.ownerId ? "root.db" : binding.ownerId + ".db");
const rows = db => db.prepare("SELECT k,v,queue,at FROM admetos_sdk_v1 ORDER BY k").all();
const review = { reference: "quiet", maxRows: 400, maxSharedRows: 3, maxBytes: 1 << 20 };

function open(path) {
  assert(existsSync(path));
  const db = new DatabaseSync(path);
  db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000; PRAGMA cache_size=8");
  return db;
}

function interrupt() {
  assert(["copy", "first", "before", "after"].includes(phase));
  const { dir, root, pair } = JSON.parse(readFileSync(0, "utf8"));
  const path = pathFor(dir, root);
  const db = open(path(pair.left));
  let copied = 0, target;
  function stop() {
    assert(target);
    writeSync(1, JSON.stringify({ phase, copied, target }));
    process.kill(process.pid, "SIGKILL");
    throw Error("Expected child termination");
  }
  const adapter = {
    prepare(sql) {
      const statement = db.prepare(sql);
      if (!sql.startsWith("INSERT INTO adm_target.admetos_sdk_v1 SELECT ")) return statement;
      return { run(...args) {
        const result = statement.run(...args);
        if (++copied === 110 && phase === "copy") stop();
        return result;
      }};
    },
    exec(sql) {
      if (sql === "COMMIT") {
        assert.equal(rows(db).length, 1);
        assert.equal(copied, 367);
        if (phase === "after") db.exec(sql);
        stop();
      }
      db.exec(sql);
      if (sql === "BEGIN IMMEDIATE") db.exec("PRAGMA adm_right.cache_size=8; PRAGMA adm_target.cache_size=8");
      if (phase === "first" && sql.startsWith("DELETE FROM main.")) stop();
    },
  };
  joinWriters(adapter, pair, { review, pathFor(w) {
    if (![pair.parent.ownerId, pair.right.ownerId].includes(w.ownerId)) target = w;
    return path(w);
  } });
  throw Error("Interruption missed");
}

function stopAndInspect(when, dir, root, pair, before) {
  const child = spawnSync(process.execPath, ["--no-warnings", import.meta.filename, project, "--interrupt", when], {
    input: JSON.stringify({dir, root, pair}), encoding: "utf8", timeout: 60_000,
  });
  assert(!child.error, child.error?.message);
  assert.equal(child.signal, "SIGKILL", child.stderr);
  const { phase, copied, target } = JSON.parse(child.stdout);
  assert.equal(phase, when);
  assert.equal(copied, phase === "copy" ? 110 : 367);
  const committed = phase === "after", path = pathFor(dir, root);
  const files = [pair.left, pair.right, target].map(w => open(path(w)));
  try {
    const [left, right, dest] = files;
    const decision = writerChange(left, pair.left);
    assert.deepEqual(writerChange(right, pair.right), decision);
    assert.equal(!!decision, committed);
    for (const db of files) assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    if (!committed) {
      assert.deepEqual([rows(left),rows(right)], before);
      assert.equal(dest.prepare("SELECT count(*) AS n FROM sqlite_schema").get().n, 0);
    } else {
      assert.deepEqual(decision.target, target);
      assert.equal(writerChange(dest, target), null);
      assert.equal(rows(dest).length - 1, copied);
      assert.equal(rows(left).length + rows(right).length, 2);
      assert.deepEqual(joinWriters(left, pair, {review, pathFor: path}), decision);
    }
    return { phase, copied, committed, left: rows(left).length - 1, right: rows(right).length - 1,
      target: committed ? copied : 0 };
  } finally {
    for (const db of files) db.close();
  }
}

// Start only from the original binding. Each observed join must have two
// matching witnesses. A replacement may already have been retired in turn.
function readTree(root, path) {
  const seen = new Set(), todo = [root], reports = [], copies = new Map();
  while (todo.length) {
    const leaf = todo.pop();
    if (seen.has(leaf.ownerId)) continue;
    seen.add(leaf.ownerId);
    const db = open(path(leaf));
    try {
      const fact = writerChange(db, leaf);
      if (!fact) continue;
      reports.push(fact);
      if ("joinVersion" in fact) {
        const id = fact.target.ownerId;
        copies.set(id, 1 + (copies.get(id) ?? 0));
        todo.push(fact.target);
      } else todo.push(fact.left, fact.right);
    } finally {
      db.close();
    }
  }
  assert([...copies.values()].every(n => n === 2));
  const index = replayWriters(root, reports.reverse());
  assert.equal(seen.size, reports.length + index.leaves.length);
  const recovered = recoverWriters(root, { maxFiles: seen.size, read(w) {
    const db = open(path(w));
    try { return writerChange(db, w); } finally { db.close(); }
  } });
  assert.deepEqual(recovered.leaves, index.leaves);
  assert.deepEqual(recovered.pairs, index.pairs);
  return recovered;
}

function price(index, path) {
  const snapshot = "paused";
  let shared;
  const loads = index.leaves.map(w => {
    const db = open(path(w));
    try {
      db.exec("PRAGMA query_only=ON");
      const image = inspectWriter(db,w,review);
      const local = rows(db).filter(r => ["installation","agent","member"].includes(JSON.parse(r.k)[2]));
      assert.equal(local.length,3);
      shared ??= local;
      assert.deepEqual(local,shared);
      return { ...image, snapshot, agreement:"compared", units:image.records };
    } finally { db.close(); }
  });
  const {maxRows,maxSharedRows,maxBytes} = review;
  const quote = (maxCopiedBytes, maxUnits=104) => index.planJoins({
    loads, snapshot, targetWriters:1, maxCopiedBytes, maxUnits, maxRows, maxSharedRows, maxBytes,
  });
  const full = quote(1<<20);
  const installation = shared.find(r=>JSON.parse(r.k)[2]==="installation");
  const refresh = Buffer.byteLength(installation.k+installation.v+(installation.queue??""));
  function sample(plan) {
    const { after, copiedBytes, recordCopies, savedSharedRows, savedSharedBytes, reason } = plan;
    // One unchanged-size installation observation refreshed in each writer.
    // Include a later inverse split under identical row sizes as a second case.
    const saved = refresh*(loads.length-after);
    const reverse = plan.steps.reduce((s,x)=>s+x.counts.sourceBytes,0);
    return { budget:plan.window.maxCopiedBytes,maxUnits:plan.window.maxUnits,after,reason,
      copiedBytes,recordCopies,savedSharedRows,savedSharedBytes,reverse,avoidedPerRefresh:saved,
      recoverAfter:saved?Math.ceil(copiedBytes/saved):null,
      withReturn:saved?Math.ceil((copiedBytes+reverse)/saved):null };
  }
  const spans = full.steps.map(({ first, middle, end })=>[first,middle,end]);
  const data = { refresh, spans, cases:[...[0,100000,210000,400000,full.copiedBytes-1,full.copiedBytes].map(n=>sample(quote(n))),
    sample(quote(1<<20,26)),sample(quote(1<<20,52))] };
  return { data, full };
}

export function reunite(dir, root, points, sourceRows) {
  const path = pathFor(dir, root);
  let index = readTree(root, path);
  const steps = [], stops = [];
  assert.equal(index.leaves.length, 8);
  const estimate = mode==="--plan" ? price(index,path) : undefined;
  while (index.leaves.length > 1) {
    const step = estimate?.full.steps[steps.length];
    if (estimate) assert(step);
    const pair = step ? index.pairs.find(p=>p.parent.ownerId===step.parentId) : index.pairs[0];
    assert(pair);
    const touched = points.filter(p => [pair.left, pair.right].includes(index.locate(p)));
    const left = open(path(pair.left)), right = open(path(pair.right));
    try {
      const cached = [openWriter(left, pair.left), openWriter(right, pair.right)];
      if (index.leaves.length === 2) {
        const original = [rows(left),rows(right)];
        for (const when of ["copy","first","before","after"]) {
          stops.push(stopAndInspect(when, dir, root, pair, original));
        }
      }
      const fact = joinWriters(left, pair, { review, pathFor: path, expectedCounts:step?.counts });
      if (step) {
        assert.equal(touched.length,step.records);
        assert.deepEqual(fact.counts,step.counts);
      }
      for (const store of cached) assert.throws(() => store.transaction(() => {}), OwnerUnavailable);
      const next = readTree(root, path);
      assert.equal(next.leaves.length, index.leaves.length - 1);
      for (const point of points) {
        assert.deepEqual(next.locate(point), touched.includes(point) ? fact.target : index.locate(point));
      }
      steps.push({ active: next.leaves.length, records: touched.length, ...fact.counts });
      index = next;
    } finally {
      left.close(); right.close();
    }
  }
  const last = index.leaves[0];
  assert.equal(last.ownerVersion, 1);
  assert.notEqual(last.treeId, root.treeId);
  const db = open(path(last));
  try {
    const data = r => r.k !== '["admetos",1,"physical-owner"]';
    assert.deepEqual(rows(db).filter(data), sourceRows.filter(data));
  } finally { db.close(); }
  const files = JSON.parse(execFileSync("python3", ["-IBS", join(import.meta.dirname, "sdk-range-files.py"), dir, "--join"],
    { encoding: "utf8" }));
  const sum = key => steps.reduce((n, step) => n + step[key], 0);
  assert.equal(files.recordsCopied, sum("records"));
  assert.equal(files.rowsCopied, sum("target"));
  assert.equal(files.bytesCopied, sum("targetBytes"));
  if (estimate) {
    assert.equal(files.rowsCopied,estimate.full.copiedRows);
    assert.equal(files.bytesCopied,estimate.full.copiedBytes);
    assert.equal(files.recordsCopied,estimate.full.recordCopies);
  }
  return { index, path, data: { steps, stops, files, ...(estimate ? {prices:estimate.data} : {}) } };
}

if (process.argv[1] === import.meta.filename && mode === "--interrupt") interrupt();
