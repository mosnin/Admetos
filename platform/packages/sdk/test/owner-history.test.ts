import { expect, it } from "vitest";
import fc from "fast-check";
import { OwnerSplit, RangeSplit, WriterJoin, WriterPair } from "@admetos/contracts";
import fixtures from "../../../docs/sdk/v1/interop.json";
import { address } from "../src/geometry.js";
import { recoverWriters, replayWriters, writerIndex, type WriterChange, type WriterBinding } from "../src/owners.js";

const value = (name: string) => fixtures.contracts.find(row => row.name === name)!.value;
const split = OwnerSplit.parse(value("committed physical subdivision"));
const first = RangeSplit.parse(value("prefix to home interval"));
const second = RangeSplit.parse(value("subdivide inside a shared home"));
const inner = WriterJoin.parse(value("two sides of a shared home"));
const prefix = WriterJoin.parse(value("two intervals back to a prefix"));
const last = WriterJoin.parse(value("two prefix siblings to a fresh tree"));
const cuts = [split, first, second];
const all = [...cuts, inner, prefix, last];
const x = address("org_💡", "urn:admetos:demo:profile:37400");
const y = address("org_\ue000", "urn:admetos:demo:profile:35");
const fresh = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

it("checks all 17 portable join cases, including lifecycle identity and copy limits", () => {
  const rows = fixtures.contracts.filter(r => r.schema === "owner-join.v1.schema.json");
  expect(rows).toHaveLength(17);
  for (const row of rows) expect(WriterJoin.safeParse(row.value).success, row.name).toBe(row.runtime);
});

it("restores an exact cut and its possible sibling pairs after every intermediate decision", () => {
  const root = split.parent;
  for (let n = 0; n <= cuts.length; n++) {
    const sequence = cuts.slice(0, n);
    const before = writerIndex(root, sequence);
    const now = replayWriters(root, sequence);
    expect(now.partition).toEqual(before.partition);
    expect(now.leaves).toEqual(before.leaves);
  }
  const tree = replayWriters(root, cuts);
  expect(tree.locate(x)).toEqual(second.left);
  expect(tree.locate(y)).toEqual(second.right);
  expect(tree.pairs).toEqual([inner.pair]);
  const joined = replayWriters(root, [...cuts, inner]);
  expect(joined.locate(x)).toEqual(inner.target);
  expect(joined.locate(y)).toEqual(inner.target);
  expect(joined.pairs).toEqual([prefix.pair]);
  const two = replayWriters(root, [...cuts, inner, prefix]);
  expect(two.leaves).toEqual([split.left, prefix.target]);
  expect(two.pairs).toEqual([last.pair]);
  const one = replayWriters(root, all);
  expect(one.leaves).toEqual([last.target]);
  expect(one.pairs).toEqual([]);
  expect(one.partition.boundaries).toHaveLength(0);
  expect(one.locate(y).treeId).not.toBe(root.treeId);
  expect(Object.isFrozen(joined.pairs[0]?.parent)).toBe(true);
  expect(Object.isFrozen(joined.pairs)).toBe(true);
  expect(Object.isFrozen(joined)).toBe(true);
});

it("is independent of presentation order and accepts the identical decision at both files", () => {
  const bag = [...all, inner, prefix, last];
  fc.assert(fc.property(fc.shuffledSubarray(bag, { minLength: bag.length }), batch => {
    const view = replayWriters(split.parent, batch);
    expect(view.leaves).toEqual([last.target]);
    expect(view.locate(x)).toBe(view.leaves[0]);
  }), { seed: 4900187, numRuns: 60 });
});

it("supports another split after returning to the root, with independent active pairs", () => {
  const root = last.target;
  const left = { ...root, prefix: "0", ownerId: fresh };
  const right = { ...root, prefix: "1", ownerId: other };
  const next = OwnerSplit.parse({ ...split, parent: root, left, right });
  const proposal = (branch: "left" | "right") => {
    const parent = next[branch];
    const child = (bit: string) => ({ ...parent, prefix: parent.prefix + bit, ownerId: crypto.randomUUID() });
    return OwnerSplit.parse({ ...split, parent, left: child("0"), right: child("1") });
  };
  const a = proposal("left"), b = proposal("right");
  const view = replayWriters(split.parent, [b, a, next, ...all]);
  expect(view.leaves).toEqual([a.left, a.right, b.left, b.right]);
  expect(view.pairs).toEqual([a, b].map(({ parent, left, right }) => ({ parent, left, right })));
  expect(view.partition).toEqual(writerIndex(next.parent, [a, b, next]).partition);
});

it("refuses adjacent leaves from different splits, even with a valid geometric union", () => {
  const parent = { ...first.left, upper: second.cut.at, ownerId: fresh };
  const adjacent = WriterPair.parse({ parent, left: first.left, right: second.left });
  const invented = WriterJoin.parse({ ...inner, pair: adjacent, target: { ...parent, ownerId: other } });
  expect(() => replayWriters(split.parent, [...cuts, invented])).toThrow(/two current leaves/);
  const pair = { ...inner.pair, parent: { ...inner.pair.parent, ownerId: fresh } };
  const wrong = WriterJoin.parse({ ...inner, pair });
  expect(() => replayWriters(split.parent, [...cuts, wrong])).toThrow(/two current leaves/);
});

it("refuses a missing dependency, two retirements, a changed report or an old writer id", () => {
  for (let i = 0; i < all.length - 1; i++) {
    expect(() => replayWriters(split.parent, all.filter((_, j) => j !== i))).toThrow();
  }
  expect(() => replayWriters(split.parent, [split, split])).toThrow(/Conflicting/);
  expect(() => replayWriters(split.parent, [...all, inner, inner])).toThrow(/Conflicting/);
  const otherClaim = WriterJoin.parse({ ...inner, review: { ...inner.review, reference: "changed" } });
  expect(() => replayWriters(split.parent, [...all, otherClaim])).toThrow(/Conflicting/);
  const reuse = WriterJoin.parse({ ...prefix, target: { ...prefix.target, ownerId: second.right.ownerId } });
  expect(() => replayWriters(split.parent, [...cuts, inner, reuse])).toThrow(/identity reused/);
  const early = WriterJoin.parse({ ...last, pair: { ...last.pair, right: split.right } });
  expect(() => replayWriters(split.parent, [...cuts, early])).toThrow(/Conflicting/);
});

function files(facts: WriterChange[]) {
  const image = new Map<string, WriterChange>();
  for (const fact of facts) {
    if ("splitVersion" in fact) image.set(fact.parent.ownerId, fact);
    else {
      image.set(fact.pair.left.ownerId, fact);
      image.set(fact.pair.right.ownerId, fact);
    }
  }
  const seen: string[] = [];
  return {
    image, seen,
    read(w: WriterBinding) {
      expect(Object.isFrozen(w)).toBe(true);
      seen.push(w.ownerId);
      return structuredClone(image.get(w.ownerId) ?? null);
    },
  };
}

it("opens each reached participant once and reads a target only after two matching observations", () => {
  for (let i = 0; i <= all.length; ++i) {
    const facts = all.slice(0, i);
    const { read, seen } = files(facts);
    const expected = replayWriters(split.parent, facts);
    const maxFiles = 1 + 2 * Math.min(i, 3) + Math.max(0, i - 3);
    const view = recoverWriters(split.parent, { maxFiles, read });
    expect(view.leaves).toEqual(expected.leaves);
    expect(view.pairs).toEqual(expected.pairs);
    expect(view.partition).toEqual(expected.partition);
    expect(new Set(seen).size).toBe(maxFiles);
    expect(seen).toHaveLength(maxFiles);
    for (const fact of facts) if ("joinVersion" in fact) {
      const target = seen.indexOf(fact.target.ownerId);
      for (const w of [fact.pair.left, fact.pair.right]) {
        expect(seen.indexOf(w.ownerId)).toBeGreaterThanOrEqual(0);
        expect(seen.indexOf(w.ownerId)).toBeLessThan(target);
      }
    }
  }
});

it("stops on disagreement at either file, a missing read, unexpected source or exhausted review", () => {
  const root = split.parent;
  for (const use of [inner.pair.left,inner.pair.right]) {
    for (const replacement of [null, { ...inner, recordedAt: "2024-01-01T00:00:00Z" }, prefix, first]) {
      const { read, seen, image } = files(all);
      if (replacement) image.set(use.ownerId, replacement);
      else image.delete(use.ownerId);
      expect(() => recoverWriters(root, { maxFiles: 10, read })).toThrow();
      expect(seen).not.toContain(inner.target.ownerId);
    }
  }
  for (const limit of [0, 0.5, NaN, 1, 2, 8, 9]) {
    const { read, seen } = files(all);
    expect(() => recoverWriters(root, { maxFiles: limit, read })).toThrow(/file budget/);
    expect(seen).toHaveLength(Number.isInteger(limit) ? limit : 0);
  }
  expect(() => recoverWriters(root, { maxFiles: 10, read() { throw Error("file absent"); } })).toThrow(/absent/);
  expect(() => recoverWriters(root, { maxFiles: 10, read() { return first; } })).toThrow(/split source/);
  expect(() => recoverWriters(root, { maxFiles: 10, read() { return last; } })).toThrow(/join source/);
  expect(() => recoverWriters(root, { maxFiles: 10, read() { return undefined as never; } })).toThrow();
});
