import { expect, it } from "vitest";
import fc from "fast-check";
import { RangeBinding, RangePartition, RangeSplit, OwnerSplit } from "@admetos/contracts";
import fixtures from "../../../docs/sdk/v1/interop.json";
import { address } from "../src/geometry.js";
import { rangeDirectory, type RangeBoundary } from "../src/ranges.js";
import { writerIndex } from "../src/owners.js";

const value = (name: string) => fixtures.contracts.find(row => row.name === name)!.value;
const home = 16282799;
const x = address("org_💡", "urn:admetos:demo:profile:37400");
const y = address("org_\ue000", "urn:admetos:demo:profile:35");

it("uses the same wire decisions for private persistence and pure routing", () => {
  let tested = 0;
  for (const row of fixtures.contracts) {
    const schema = row.schema.split(".schema")[0];
    const validator = schema === "owner-binding.v2" ? RangeBinding
      : schema === "owner-split.v2" ? RangeSplit : schema === "range-partition.v1" ? RangePartition : null;
    if (!validator) continue;
    const parsed = validator.safeParse(row.value);
    expect(parsed.success, row.name).toBe(row.runtime);
    if (validator === RangePartition) {
      const dir = () => rangeDirectory(row.value as unknown as RangePartition);
      if (parsed.success) expect(dir().partition).toEqual(parsed.data);
      else expect(dir).toThrow();
    }
    tested++;
  }
  expect(tested).toBe(29);
  expect(x.home).toBe(home);
  expect(y.home).toBe(home);
  const dir = rangeDirectory(RangePartition.parse(value("UTF-16 collision order")));
  expect([dir.locate(x), dir.locate(y)]).toEqual([2, 3]);
});

it("derives a reusable partition from a mixed writer history and retains a prefix sibling", () => {
  const split = OwnerSplit.parse(value("committed physical subdivision"));
  const first = RangeSplit.parse(value("prefix to home interval"));
  const second = RangeSplit.parse(value("subdivide inside a shared home"));
  const writers = writerIndex(split.parent, [second, split, first]);
  const encoded = JSON.parse(JSON.stringify(writers.partition));
  const decoded = RangePartition.parse(encoded);
  expect(decoded).toEqual({ rangeVersion: 1, appId: "demo", prefix: "",
    boundaries: [{ home: 2**23 }, { home }, y] });
  const restored = rangeDirectory(decoded);
  expect(writers.leaves).toEqual([split.left, first.left, second.left, second.right]);
  expect(writers.locate(x)).toEqual(second.left);
  expect(writers.locate(y)).toEqual(second.right);
  expect(Object.isFrozen(writers.partition.boundaries)).toBe(true);
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < 1024; i++) {
    const record = address("org_example1", "urn:admetos:demo:profile:" + i);
    const index = record.home < 2**23 ? 0 : record.home < home ? 1 : record.home > home ? 3 : 2;
    counts[index] = counts[index]! + 1;
    expect(restored.locate(record)).toBe(index);
    expect(writers.leaves[index]).toBe(writers.locate(record));
  }
  expect(counts[0]! * counts[1]! * counts[3]!).toBeGreaterThan(0);
});

it("agrees on arbitrary orderings of bare homes and complete records", () => {
  const boundary = fc.oneof(fc.integer({ min: -2, max: 2**24 + 2 }).map(home => ({ home })),
    fc.integer({ min: 0, max: 100000 }).map(i => address("org_example1", "urn:admetos:demo:profile:" + i)),
    fc.constantFrom<RangeBoundary>(x, y, { ...x, home: 34 }, { home: 0 }));
  fc.assert(fc.property(fc.array(boundary, { maxLength: 8 }), fc.constantFrom("", "0", "1", "11"),
    (boundaries, prefix) => {
      const p = { rangeVersion: 1 as const, appId: "demo", prefix, boundaries };
      let pure: RangePartition | undefined;
      try { pure = rangeDirectory(p).partition; } catch { /* refusal */ }
      const wire = RangePartition.safeParse(p);
      expect(wire.success).toBe(!!pure);
      if (wire.success) expect(wire.data).toEqual(pure);
    }), { seed: 548801, numRuns: 1000 });
});
