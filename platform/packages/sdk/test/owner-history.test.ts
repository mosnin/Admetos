import { expect, it } from "vitest";
import fc from "fast-check";
import { OwnerSplit, RangeSplit, WriterJoin, WriterPair } from "@admetos/contracts";
import fixtures from "../../../docs/sdk/v1/interop.json";
import { address } from "../src/geometry.js";
import { replayWriters, writerIndex } from "../src/owners.js";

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
