// Reproducible CPU benchmark. Measures search in a single Node process, never
// network, authorization or an external model. Do not set a CI timing gate.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { rank, searchPage } from "../src/search.ts";

const small = process.argv.includes("--check");
const diverse = process.argv.includes("--diverse");
const baseline = process.argv.indexOf("--baseline");
if (baseline >= 0 && !process.argv[baseline+1]) throw Error("--baseline needs a trusted local copy of the old search.ts");
const prior = baseline >= 0 ? (await import(pathToFileURL(process.argv[baseline+1]))).rank : undefined;
const verbs = ["add", "create", "get", "edit", "remove", "lookup", "read", "find", "list", "post"];
const nouns = ["message", "file", "ticket", "note", "person", "event", "document", "table", "invoice", "contact", "page"];
const queries = ["find", "lookup file", "show all tickets", "new event", "query documents by title", "owner", "post a message", "missingterm"];
const k = 8;
const repeats = small ? 1 : 10;

function generate(size) {
  // Deterministic permutation for these sizes, independent of search order.
  return Array.from({ length: size }, (_, j) => {
    const i = (j * 613 + 137) % size;
    const app = { id: "app-" + Math.floor(i/100), name: "Office " + Math.floor(i/100) };
    const verb = verbs[i%verbs.length];
    const noun = nouns[i%nouns.length];
    const name = [verb, noun, i].join("_");
    const tool = {
      name, title: verb + " " + noun,
      description: "Using the current workspace, " + verb + " a " + noun + " by title or reference.",
      inputSchema: { type: "object", properties: { title: { type: "string" }, owner: { type: "string" }, reference: { type: "string" } } },
    };
    if (diverse) {
      // Stress the index when description text is unique for every tool.
      tool.description += " In " + app.id + " use " + name +
        " to access a private record and verify its owner before displaying any related documents.";
    }
    return { name: app.id+"_"+name, app, tool };
  });
}

function check(hits) { return hits.map(h => [h.tool.name,h.score]); }
function stats(values) {
  const sorted = values.sort((a,b) => a-b);
  const p = percentile => +sorted[Math.ceil(sorted.length * percentile / 100)-1].toFixed(3);
  return { p50Ms:p(50), p95Ms:p(95) };
}

// A separate mode avoids perturbing the latency samples. JSON materialization
// mirrors a parsed product result and avoids measuring V8 flattening the
// generator's concatenated strings as a negative cost for the index.
if (process.argv.includes("--heap")) {
  if (!globalThis.gc) throw Error("Use node --expose-gc to measure retained heap");
  const retained = async () => {
    // Drop temporaries on the current stack before each collection.
    await new Promise(resolve => setImmediate(resolve));
    globalThis.gc();
    globalThis.gc();
    return process.memoryUsage().heapUsed;
  };
  const size = 10000;
  for (const q of queries) searchPage(generate(500), q, k);
  const rows = JSON.parse(JSON.stringify(generate(size)));
  const start = await retained();
  const first = searchPage(rows, "find", k);
  const afterFirst = await retained();
  for (const q of queries) searchPage(rows, q, k);
  const afterRepeat = await retained();
  assert.deepEqual(check(searchPage(rows, "find", k).hits), check(first.hits));
  console.log(JSON.stringify({ node: process.version, corpus: diverse ? "unique" : "templated",
    size, firstBytes: afterFirst - start, repeatBytes: afterRepeat - start }));
} else {
  benchmark();
}

function benchmark() {
  console.log(JSON.stringify({ node:process.version, corpus: diverse ? "unique" : "templated", samples:repeats*queries.length, k, queries }));
  for (const size of small ? [100, 1000] : [100, 1000, 10000]) {
    const rows = generate(size);
    const reference = new Map();
    for (const q of queries) {
      const expected = rank(rows,q);
      const result = searchPage(rows,q,k);
      assert.equal(result.matches,expected.length);
      assert.deepEqual(check(result.hits),check(expected.slice(0,k)));
      if (prior) assert.deepEqual(check(expected),check(prior(rows,q)));
      reference.set(q,check(result.hits));
    }
    if (small) continue;
    const metrics = {};
    for (const [name,fn,cold] of [
      ...(prior ? [["prior", (rows,q) => prior(rows,q).slice(0,k), false]] : []),
      ["cold", (rows,q) => searchPage(rows,q,k).hits, true],
      ["warmFullSort", (rows,q) => rank(rows,q).slice(0,k), false],
      ["warmTopK", (rows,q) => searchPage(rows,q,k).hits, false],
    ]) {
      const times=[];
      for (const query of queries) fn(cold ? generate(size) : rows,query);
      globalThis.gc?.();
      for (let i=0; i<repeats; i++) {
        for (const q of queries) {
          // New tool identities force a cold index without timing fixture creation.
          const input = cold ? generate(size) : rows;
          const start=performance.now();
          const hits=fn(input,q);
          times.push(performance.now()-start);
          assert.deepEqual(check(hits),reference.get(q));
        }
      }
      metrics[name]=stats(times);
    }
    console.log(JSON.stringify({ size, ...metrics }));
  }
}
