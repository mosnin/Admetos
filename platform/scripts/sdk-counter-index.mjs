// Repository-only instrumentation. Inspect the built index, never install these probes in a service.
// Count numeric heap accesses. JS Map, array allocation and garbage collection are outside this measure.
import assert from "node:assert/strict";
import { TokenBuckets } from "../packages/sdk/dist/ratelimit.js";
import { earlier } from "../packages/sdk/dist/counter-index.js";
const start = Date.UTC(2026, 11, 27);

function inspect(capacity) {
  const b = new TokenBuckets(capacity);
  const old = (i) => ({ key: "a" + i, max: 2, windowSeconds: 2 * (1 + ((i * 71) % 300)) });
  const rows = Array.from({ length: capacity }, (_, i) => old(i));
  for (let i = 0; i < capacity; i += 8) assert(b.take(rows.slice(i, i + 8), start).ok);
  assert.equal(b.size, capacity);
  // This test deliberately depends on the TS-private representation.
  const index = b.tat,
    heap = index.heap;
  const check = () => {
    assert.equal(index.keys.size, heap.length);
    assert(heap.length <= capacity);
    for (let i = 0; i < heap.length; i++) {
      assert.equal(heap[i].index, i);
      assert.equal(index.keys.get(heap[i].key), heap[i]);
      if (i) assert(!earlier(heap[i], heap[Math.floor((i - 1) / 2)]));
    }
  };
  check();
  let reads = 0,
    writes = 0;
  const tracked = (k) => typeof k === "string" && /^\d+$/.test(k);
  index.heap = new Proxy(heap, {
    get(target, k) {
      if (tracked(k)) reads++;
      return Reflect.get(target, k);
    },
    set(target, k, value) {
      if (tracked(k)) writes++;
      return Reflect.set(target, k, value);
    },
    deleteProperty(target, k) {
      if (tracked(k)) writes++;
      return Reflect.deleteProperty(target, k);
    },
  });
  const bound = 96 + 16 * (5 * Math.ceil(Math.log2(capacity)) + 8);
  const probes = [];
  const run = (name, rules, elapsed, ok) => {
    reads = writes = 0;
    const result = b.take(rules, start + elapsed);
    assert.equal(result.ok, ok);
    assert(reads + writes <= bound);
    if (!ok) {
      assert.equal(writes, 0);
      assert(reads <= 64);
    }
    probes.push({ name, reads, writes, ok, places: b.size });
    check();
  };
  rows.sort((a, b) => a.windowSeconds - b.windowSeconds);
  const batch = Array.from({ length: 8 }, (_, i) => ({ key: "b" + i, max: 1, windowSeconds: 6 }));
  run("eight missing", batch, 0, false);
  run("seven occupied", [...rows.slice(0, 7), batch[0]], 0, false);
  run("four occupied", [...rows.slice(0, 4), ...batch.slice(0, 4)], 0, false);
  run("eight known", rows.slice(0, 8), 0, true);
  run("quota", rows.slice(0, 8), 0, false);
  run("eight replacements", batch, 600_000, true);
  run("known after refill", batch, 606_000, true);
  run("one replacement", [old(capacity + 1)], 612_000, true);
  b.sweep(start + 1_300_000);
  check();
  assert.equal(b.size, 0);
  return { capacity, bound, probes };
}

const rows = [8, 32, 128, 1024, 4096, 50000, 262144].map(inspect);
process.stdout.write(JSON.stringify({ format: 1, runtime: process.version, rows }, null, 2) + "\n");
