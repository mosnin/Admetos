// Offline exercise of an installed SDK. Arguments: installed consumer, optional --baseline for 1.23.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = resolve(process.argv[2]);
const source = createRequire(join(root, "package.json")).resolve("@admetos/sdk/ratelimit");
assert(source.startsWith(root + sep));
const { TokenBuckets } = await import(pathToFileURL(source));
const baseline = process.argv[3] === "--baseline";
assert(process.argv.length === (baseline ? 4 : 3));
const origin = Date.UTC(2026, 11, 27);
const rule = (key, max, windowSeconds) => ({ key, max, windowSeconds });

function bursts() {
  const maxima = [
    1, 2, 3, 7, 11, 17, 59, 70, 117, 119, 120, 121, 300, 301, 599, 600, 1_200, 3_000, 8_191, 10_001, 49_999, 50_000,
    65_537, 131_071, 999_999, 1_000_000,
  ];
  const exceptions = [];
  let tested = 0,
    simultaneous = 0;
  for (const start of [0, origin, origin + 8_123])
    for (const seconds of [1, 60])
      for (const max of maxima) {
        const limits = [rule("read", max, seconds)];
        const b = new TokenBuckets(1);
        let accepted = 0;
        while (b.take(limits, start).ok) {
          accepted++;
          assert(accepted <= max * 2 + 2);
        }
        const tick = Math.ceil((1000 * seconds) / max);
        const early = b.take(limits, start + tick - 1);
        const first = b.take(limits, start + tick);
        b.sweep(start + tick + 1000 * seconds);
        const idle = b.size;
        if (accepted !== max || early.ok || early.retryAfterSeconds !== 1 || !first.ok || idle !== 0)
          exceptions.push({ start, seconds, max, accepted, early: early.ok, first: first.ok, idle });
        tested++;
        simultaneous += accepted;
      }
  if (!baseline) assert.deepEqual(exceptions, []);
  return { maxima, tested, simultaneous, exceptions };
}

function histories() {
  const choices = ["a", "b", "c", "ab", "ac", "bc"].map((s) => Array.from(s, (k) => rule(k, 1, 60)));
  let excess = 0,
    forgotten = 0,
    repeated = 0,
    accepted = 0,
    peak = 0;
  for (let n = 0; n < choices.length ** 5; n++) {
    const b = new TokenBuckets(2),
      spent = new Set();
    let high = false,
      lost = false,
      twice = false,
      word = n;
    for (let i = 0; i < 5; i++) {
      const call = choices[word % choices.length];
      word = Math.floor(word / choices.length);
      if (b.take(call, origin).ok) {
        accepted++;
        for (const { key } of call) {
          twice ||= spent.has(key);
          spent.add(key);
        }
      }
      high ||= b.size > 2;
      lost ||= b.size < spent.size;
      peak = Math.max(peak, b.size);
    }
    excess += Number(high);
    forgotten += Number(lost);
    repeated += Number(twice);
  }
  if (!baseline) assert.deepEqual([excess, forgotten, repeated, peak], [0, 0, 0, 2]);
  return { sequences: choices.length ** 5, excess, forgotten, repeated, peak, accepted };
}

// Four counters, including two shared limits. One second frees twelve
// units of work. All costs in this finite model are integers in those units.
const rules = [
  [0, 1, 3],
  [0, 2, 3],
  [1, 2, 2],
  [2, 3, 4],
  [3, 3, 2],
].map(([key, max, seconds]) => rule(String(key), max, seconds));
const calls = [[0], [1], [2], [3], [4], [0, 3], [1, 3], [2, 3], [1, 4], [2, 4], [1, 3, 4], [2, 3, 4], [0, 2, 3, 4]].map(
  (ids) => ids.map((i) => rules[i])
);

function propose(s, call, capacity) {
  const a = s.slice();
  for (const l of call) a[+l.key] += (12 * l.windowSeconds) / l.max;
  const inside = call.map((l) => a[+l.key] - 12 * l.windowSeconds);
  const quota = Math.max(...inside);
  const other = s.filter((_, i) => !call.some((l) => +l.key === i)).sort((a, b) => b - a);
  const room = other[capacity - call.length] ?? 0;
  const delay = Math.max(0, room, quota);
  const key = delay === 0 ? -1 : room > quota ? +call.find((l) => !s[+l.key]).key : +call[inside.indexOf(quota)].key;
  return { a: delay ? s : a, delay, key, wait: Math.ceil(delay / 12), space: room > 0 };
}

// Build every reachable state at integer seconds, retaining one shortest
// trace per state. Rebuild that trace for each next decision. Also try
// explicit cleanup, the last millisecond before refill and the first one
// that should admit. Only public methods of the installed package are used.
function closure(capacity) {
  const queue = [{ s: [0, 0, 0, 0], prefix: [] }],
    seen = new Set(["0,0,0,0"]);
  const batches = calls.filter((row) => row.length <= capacity);
  const hash = createHash("sha256");
  const result = { capacity, states: 0, depth: 0, checks: 0, admitted: 0, needSpace: 0, quotaOnly: 0 };
  for (const { s, prefix } of queue) {
    result.states++;
    result.depth = Math.max(result.depth, prefix.length);
    const visit = (a, step) => {
      const id = String(a);
      if (!seen.has(id)) {
        seen.add(id);
        queue.push({ s: a, prefix: [...prefix, step] });
      }
    };
    visit(
      s.map((x) => Math.max(0, x - 12)),
      null
    );
    for (const call of batches) {
      const { a, key, delay, wait, space } = propose(s, call, capacity);
      result.checks++;
      if (!wait) result.admitted++;
      else if (space) result.needSpace++;
      else result.quotaOnly++;
      const expected = wait ? { ok: false, key: String(key), retryAfterSeconds: wait } : { ok: true };
      for (const clean of [false, true]) {
        const b = new TokenBuckets(capacity);
        let now = origin;
        for (const event of prefix) {
          if (event === null) now += 1000;
          else assert(b.take(event, now).ok);
        }
        if (clean) b.sweep(now);
        const before = b.size;
        assert.deepEqual(b.take(call, now), expected);
        assert(b.size <= capacity);
        if (wait) {
          assert.equal(b.size, before);
          const t = now + Math.ceil((1000 * delay) / 12);
          assert.equal(b.take(call, t - 1).ok, false);
          assert.equal(b.take(call, t).ok, true);
        }
      }
      hash.update(Buffer.from([...s, key + 1, wait, ...a]));
      visit(a, call);
    }
  }
  return { ...result, digest: hash.digest("hex") };
}

const report = { format: 1, runtime: process.version, baseline, bursts: bursts(), histories: histories() };
if (!baseline) report.closure = [1, 2, 3, 4, 8].map(closure);
process.stdout.write(JSON.stringify(report, null, 2) + "\n");
