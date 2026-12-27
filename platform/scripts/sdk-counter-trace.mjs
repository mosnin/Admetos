// Independent whole-work reference. One key keeps one rate throughout a trace.
// Runs locally against an installed consumer. No I/O from the application.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const base = resolve(process.argv[2]);
const file = createRequire(join(base, "package.json")).resolve("@admetos/sdk/ratelimit");
assert(file.startsWith(base + sep));
const { TokenBuckets } = await import(pathToFileURL(file));
const origin = Date.UTC(2026, 11, 27);
const ranks = (a, b) => {
  const diff = a.due * b.p - b.due * a.p;
  return diff === 0n ? 0 : diff < 0n ? -1 : 1;
};

function replay(capacity) {
  let seed = 0x362a577c;
  function draw(n) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % n;
  }
  const rates = [1, 2, 3, 7, 17, 29, 120, 300, 1_200, 999_983, 1_000_000];
  const windows = [1, 7, 60, 121, 1003, 7_200, 86_400];
  const rules = Array.from({ length: capacity * 3 + 8 }, (_, i) => ({
    key: "counter." + i,
    max: rates[i % rates.length],
    windowSeconds: windows[i % windows.length],
  }));
  const full = new TokenBuckets(capacity);
  const tidy = new TokenBuckets(capacity);
  const work = new Map();
  const hash = createHash("sha256");
  const report = {
    capacity,
    calls: capacity === 8 ? 262_144 : 131_072,
    granted: 0,
    quota: 0,
    storage: 0,
    peak: 0,
    keys: rules.length,
  };
  let t = 0;
  for (let i = 0; i < report.calls; i++) {
    if (i % 4096 === 4095) t += 86_400_000;
    else if (i % 512 === 511) t += 120_010;
    else t += [0, 0, 0, 0, 1, 2, 7, 19, 43, 101][draw(10)];
    const now = BigInt(t);
    const width = 1 + draw(Math.min(capacity, 8));
    const requested = new Set();
    while (requested.size < width) {
      const index = draw(3) === 0 ? draw(Math.min(8, rules.length)) : draw(rules.length);
      requested.add(rules[index]);
    }
    const packet = [...requested];
    let firstCold,
      reason,
      wait = { due: 0n, p: 1n },
      storage = false;
    const later = [];
    for (const [rule, old] of work) {
      if (old.done <= now * old.p) work.delete(rule);
      else if (!requested.has(rule)) later.push({ due: old.done - now * old.p, p: old.p });
    }
    // Slow, complete sort with exact BigInt products. Expired keys vanish
    // before each decision. Every permission adds W units, every ms pays p.
    const pending = [];
    for (const rule of packet) {
      const previous = work.get(rule);
      if (!previous) firstCold ??= rule.key;
      const p = BigInt(rule.max),
        w = BigInt(rule.windowSeconds * 1000);
      const done = (previous?.done ?? now * p) + w;
      const owed = { due: done - (now + w) * p, p };
      if (ranks(owed, wait) > 0) {
        wait = owed;
        reason = rule.key;
      }
      pending.push([rule, { done, p }]);
    }
    if (later.length + width > capacity) {
      later.sort(ranks);
      const room = later[later.length + width - capacity - 1];
      if (ranks(room, wait) > 0) {
        storage = true;
        wait = room;
        reason = firstCold;
      }
    }
    const expected =
      wait.due === 0n
        ? { ok: true }
        : {
            ok: false,
            key: reason,
            retryAfterSeconds: Number((wait.due + wait.p * 1000n - 1n) / (wait.p * 1000n)),
          };
    if (expected.ok) {
      report.granted++;
      for (const [rule, value] of pending) work.set(rule, value);
    } else if (storage) report.storage++;
    else report.quota++;
    const first = full.take(packet, origin + t);
    tidy.sweep(t);
    const second = tidy.take(packet, t);
    for (const result of [first, second]) {
      if (
        result.ok !== expected.ok ||
        result.key !== expected.key ||
        result.retryAfterSeconds !== expected.retryAfterSeconds
      )
        assert.deepEqual(result, expected, `capacity ${capacity}, step ${i}`);
    }
    assert.equal(tidy.size, work.size);
    assert(full.size >= tidy.size && full.size <= capacity);
    report.peak = Math.max(report.peak, full.size);
    hash.update(first.ok ? "1\n" : `${first.key}/${first.retryAfterSeconds}\n`);
  }
  return { ...report, digest: hash.digest("hex") };
}

console.log(
  JSON.stringify({ format: 1, runtime: process.version, rows: [1, 2, 3, 8, 32, 128, 256].map(replay) }, null, 2)
);
