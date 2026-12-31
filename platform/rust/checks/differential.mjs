// Synthetic, reproducible cross-language corpus. Run through field.sh with
// the differential binary and the generated app from an installed SDK kit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { argumentsHash, canonicalJson } from "@admetos/contracts";
import { compareRangeBounds } from "@admetos/contracts/placement";
import { address, geometry, homeName } from "@admetos/sdk/geometry";
import { rangeDirectory } from "@admetos/sdk/ranges";
import { recordEtag } from "@admetos/sdk/records";

const BATCHES = 128, ROWS = 128;
const transcript = createHash("sha256");
const corpus = createHash("sha256");
const sizes = new Set();
const glyphs = ['割', 'α', 'α\u0345', 'é', 'e\u0301', '𠀀', '🛶', '\u2028', '\u2029',
                '"', '\\', '⌘', ' ', '🌋', 'œ', 'A', '~', '.', '0', 'ह', '\uE000', '𐀀'];
const nums = [-0, Number.MIN_VALUE, -Number.MIN_VALUE, 1e-6, 1e-7, 1e-22,
              Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 1.2345678901234567];
let seed = 0xdbc01171;
function next() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed;
}
const sample = (n) => next() % n;
const word = (n) => Array.from({ length: n }, () => glyphs[sample(glyphs.length)]).join("");
const text = (length) => Array.from({ length }, () =>
  "a~b.A_01-x"[sample(10)]).join("");
let validBatches = 0, refusals = 0;
function check(input, expected) {
  const response = spawnSync("/differential", [], {
    encoding: "utf8", timeout: 90000, maxBuffer: 1024 * 1024,
    input: JSON.stringify(input), stdio: ["pipe", "pipe", "pipe"]
  });
  assert.ifError(response.error);
  assert.equal(response.stderr, "");
  if (expected === undefined) {
    assert.equal(response.status, 1);
    assert.equal(response.stdout, "");
    refusals++;
    return;
  }
  assert.equal(response.status, 0);
  const raw = canonicalJson(expected) + "\n";
  if (response.stdout !== raw) {
    const actual = JSON.parse(response.stdout);
    for (const [index, row] of expected.rows.entries()) {
      assert.deepEqual(actual.rows[index], row, "Batch " + validBatches + " row " + index);
    }
    assert.deepEqual(actual.layout, expected.layout);
    assert.deepEqual(actual.partition, expected.partition);
    assert.fail("Noncanonical result bytes");
  }
  transcript.update(raw);
  validBatches++;
}

for (let batch = 0; batch < BATCHES; batch++) {
  const depth = batch % 25;
  const rows = Array.from({ length: ROWS }, (_, i) => {
    const orgId = i === 0 ? "🛶".repeat(64) : i === 1 ? "割".repeat(128) : word(1 + sample(60));
    const subject = "urn:admetos:field-notes:note:" + i + text(sample(126));
    const version = i === 0 ? 0 : i === 1 ? Number.MAX_SAFE_INTEGER : next();
    // Decimal conversion is reproducible across supported engines. Evaluating
    // a fractional power of ten can round differently before serialization.
    const value = i < nums.length ? nums[i] :
      (next() / (2 ** 32) - 0.5) * Number("1e" + (15 - sample(339)));
    const data = {
      ["k" + word(4)]: word(6), "\uE000": [1, "\u0000\u0001\n\t", value],
      "𐀀": [true, false, null, { "0":"", "2": -1, "10": [i] }], ["__proto__"]: {}
    };
    return { orgId, subject, version, data };
  });
  corpus.update(JSON.stringify(rows) + "\n");
  const points = rows.map(({ orgId, subject }) => address(orgId, subject));
  const prefix = points[0].home.toString(2).padStart(24, "0");
  const splits = Array.from({ length: batch % 3 === 0 ? 0 : 24 - depth },
    (_, n) => prefix.slice(0, depth + n)).reverse();
  const layout = { geometryVersion: 1, revision: batch + 1, depth, splits };
  const g = geometry(layout);
  sizes.add(depth);
  const boundaries = points.filter((_p, i) => i % 5 === 0);
  for (let i = 1; i < 16; i++) boundaries.push({ home: i << 20 });
  boundaries.sort(compareRangeBounds);
  const partition = { rangeVersion: 1, appId: "field-notes", prefix: "", boundaries };
  const p = rangeDirectory(partition);
  const answers = await Promise.all(rows.map(async ({ orgId, subject, version, data }, i) => {
    const { home, cell, revision } = g.route(orgId, subject);
    return { home, name: homeName(home), cell, revision, position: p.locate(points[i]),
             json: canonicalJson(data), digest: await argumentsHash(data), etag: recordEtag(version) };
  }));
  check({ rows, layout, partition }, { rows: answers, layout: g.layout,
        partition: p.partition, cells: g.cellCount, positions: p.size });
  if (batch % 8 === 0) {
    const badPoint = { ...points[0], home: points[0].home ^ 1 };
    const invalid = { ...partition, boundaries:[badPoint] };
    assert.throws(() => rangeDirectory(invalid));
    check({ rows, layout, partition: invalid });
    const bad = { ...layout, splits: [prefix.slice(0, depth), prefix.slice(0, depth)] };
    assert.throws(() => geometry(bad));
    check({ rows, layout: bad, partition });
  }
}
assert.equal(sizes.size, 25);
assert.equal(refusals, 32);
assert.equal(validBatches, BATCHES);
const inputSha256 = corpus.digest("hex");
assert.equal(inputSha256, "a140784c895ae5ffc9735e23b08456641977919c76ec61e193e9b10ffcc24129");
console.log(JSON.stringify({ inputSha256, runtime: process.version, batches: validBatches, depths: sizes.size,
  rows: validBatches * ROWS, refusals, sha256: transcript.digest("hex") }));
