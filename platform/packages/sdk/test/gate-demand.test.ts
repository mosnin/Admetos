import { expect, it } from "vitest";
import { admission, geometry, type Geometry } from "../src/geometry.js";
import { planGateBatch, reviewGateDemand, type GateDemandInput, type GateDemandRow } from "../src/fleet.js";

const halves = geometry().split("");
const a = "org_example1", b = "org_example2";
const left = 0, right = 1 << 23;
const pending = { count: 1 };
const row = (orgId: string, home: number, count = 1) => ({ orgId, home, count });
function sample(rows: readonly GateDemandRow[], copies = 2, cut = halves, limit = 2): GateDemandInput {
  const units = (selected: (r: GateDemandRow) => boolean) =>
    rows.reduce((n, r) => n + (selected(r) ? r.count : 0), 0);
  return {
    copies, layout: cut.layout, limits: { total: limit + 1, perWorkspace: limit, perCell: limit },
    expected: { rows: rows.length, total: units(() => true),
      identified: units(r => !!r.orgId), placed: units(r => r.home !== undefined) },
  };
}

it("counts every reservation at exactly its current stage", () => {
  const rows = [pending, pending, { orgId: a, count: 3 }, row(a, right), row(b, right, 2)];
  const input = sample(rows);
  const expected = { kind: "shortfall", minimum: 3, available: 2,
    required: { total: 3, perWorkspace: 2, perCell: 2 },
    peak: { total: 8, perWorkspace: 4, perCell: 3 } };
  expect(reviewGateDemand(input, rows)).toEqual(expected);
  expect(planGateBatch(input, [...rows].reverse())).toEqual(expected);
  expect(JSON.stringify(planGateBatch({ ...input, copies: 3 }, rows))).not.toContain(a);
});

it("counts every cell on the supplied cut, including exceptions and the root", () => {
  const rows = [row(a, left, 7), row(b, right, 5), row(b, right / 2, 7)];
  const result = (cut: Geometry) => reviewGateDemand(sample(rows, 1, cut), rows);
  expect(result(geometry()).peak.perCell).toBe(19);
  expect(result(halves).peak.perCell).toBe(14);
  expect(result(halves.split("0")).peak.perCell).toBe(7);
  const deep = geometry({ geometryVersion: 1, depth: 23, revision: 4, splits: ["0".repeat(23)] });
  const nearby = [row(a, 0), row(a, 1), row(b, 2), row(b, 3), row(b, 2 ** 24 - 1)];
  expect(reviewGateDemand(sample(nearby, 1, deep), nearby).peak.perCell).toBe(2);
});

it("witnesses the first-fit counterexample and tests a loss before placement", () => {
  const rows = [row(a, left, 2), row(a, right, 2), row(b, left, 2)];
  const input = { ...sample(rows, 3), unavailable: 1 };
  const plan = planGateBatch(input, rows);
  if (plan.kind !== "fits") throw Error("Missing feasible plan");
  const first = { index: 0, total: 3, rows: [0, 1, 2].map(row => ({ row, count: 1 })) };
  expect(plan.gate(0)).toEqual(first);
  expect([...plan.assignments()]).toEqual([first, { ...first, index: 1 }]);
  expect(() => plan.gate(2)).toThrow();
  expect(() => plan.gate(-1)).toThrow();
  expect(() => plan.gate(0.5)).toThrow();
  expect(planGateBatch({ ...input, unavailable: 2 }, rows)).toMatchObject({ kind: "shortfall", minimum: 2 });
});

it("distinguishes an empty fleet from a nonempty demand", () => {
  const idle = planGateBatch({ ...sample([]), unavailable: 2 }, []);
  if (idle.kind !== "fits") throw Error("Expected an empty distribution");
  expect(idle.minimum).toBe(0);
  expect([...idle.assignments()]).toEqual([]);
  expect(() => idle.gate(0)).toThrow();
  const rows = [pending];
  expect(planGateBatch({ ...sample(rows), unavailable: 2 }, rows).kind).toBe("shortfall");
  const many = planGateBatch(sample(rows, 1_000_000), rows);
  if (many.kind !== "fits") throw Error("No capacity");
  const [used, extra] = [...many.assignments()];
  expect(used!.total).toBe(1);
  expect(many.gate(used!.index)).toEqual(used);
  expect(many.gate( (used!.index + 1) % 1_000_000).rows).toEqual([]);
  expect(extra).toBeUndefined();
});

it("balances odd and prime numbers of copies exactly even when share products exceed safe integers", () => {
  const k = 999983, n = k * 1_000_000_000 - 1;
  const rows = [row(a, 0, 500_000_000_000_001), row(b, right, n - 500_000_000_000_001)];
  const input = { ...sample(rows, k), limits: { total: 1e9, perWorkspace: 1e9, perCell: 1e9 } };
  const plan = planGateBatch(input, rows);
  if (plan.kind !== "fits") throw Error("No large distribution");
  expect(plan.minimum).toBe(k);
  for (const index of [0, 1, 529, Math.floor(k / 2), k - 1]) {
    const part = plan.gate(index);
    expect([999_999_999,1e9]).toContain(part.total);
    for (const item of part.rows) {
      const v = BigInt(rows[item.row]!.count);
      expect([v / BigInt(k), (v + BigInt(k - 1)) / BigInt(k)]).toContain(BigInt(item.count));
    }
  }
  const most = [row(a, left, 1e15)];
  expect(reviewGateDemand({ ...input, copies: 1e6, expected: sample(most).expected }, most).minimum).toBe(1e6);
});

it("does not retain a source alias or assign an amount twice", () => {
  const rows = [row(b, right, 4), row(a, right), row(b, left), row(a, right, 4), row(a, left)];
  const plan = planGateBatch(sample(rows, 5), rows);
  if (plan.kind !== "fits") throw Error("No plan");
  rows[0]!.count = 5;
  rows.length = 1;
  const totals = [0, 0, 0, 0, 0];
  for (const v of plan.assignments()) {
    expect(v).toEqual(plan.gate(v.index));
    expect(Object.isFrozen(v.rows) && Object.isFrozen(v.rows[0])).toBe(true);
    for (const item of v.rows) totals[item.row]! += item.count;
  }
  expect(totals).toEqual([4, 1, 1, 4, 1]);
});

it("can verify assignments on real gates at all three stages", () => {
  const keys = Array.from({ length: 61 }, (_, i) => {
    const id = i % 2 ? a : b, urn = "urn:admetos:demo:job:" + i;
    return { id, urn, home: halves.route(id, urn).home };
  });
  const rows: GateDemandRow[] = keys.map(({id, home}, i) => i % 7 === 1 ? pending :
    i % 11 === 0 ? { orgId: id, count: 2 } : row(id, home, i % 5 + 1));
  const input = sample(rows, 17, halves, 11);
  const plan = planGateBatch(input, rows);
  if (plan.kind !== "fits") throw Error("Expected capacity");
  for (const v of plan.assignments()) {
    const gate = admission(input.limits, halves);
    const active = [];
    for (const { row, count } of v.rows) for (let i = 0; i < count; i++) {
      const r = rows[row]!;
      const slot = gate.prepare();
      if (!slot) throw Error("No slot");
      active.push(slot);
      if (r.orgId) expect(slot.identify(r.orgId)).toBe(true);
      if (r.home !== undefined) expect(slot.enter(keys[row]!.urn).ok).toBe(true);
    }
    expect(gate.stats().active).toBe(v.total);
    for (const slot of active) slot.release();
    expect(gate.stats().active).toBe(0);
  }
});

it("requires a closed observation and a well-formed stream", () => {
  const rows = [pending, row(a, 0), row(b, 1)];
  const input = sample(rows);
  const run = (patch: Partial<GateDemandInput>, data = rows) => () => reviewGateDemand({ ...input, ...patch }, data);
  expect(run({}, [...rows].reverse())).toThrow();
  expect(run({}, [rows[1]!, pending, rows[2]!])).toThrow();
  expect(run({}, rows.slice(0, 2))).toThrow();
  expect(run({}, [...rows, pending])).toThrow();
  for (const field of ["rows", "total", "identified", "placed"]) {
    expect(run({ expected: { ...input.expected, [field]: 1 } })).toThrow();
  }
  for (const n of [NaN, 1.5, -1, 1_000_001, Infinity]) {
    expect(run({ copies: n })).toThrow();
    expect(run({ unavailable: n })).toThrow();
  }
  for (const n of [0, -1, 1e9 + 1, 1.25]) {
    expect(run({ limits: { ...input.limits, perCell: n } })).toThrow();
  }
  for (const invalid of [row(a, -1), row(a, 2 ** 24), row("", left), { home: right, count: 1 },
    { count: 0 }, { count: 1.5 }, { count: 1, extra: "field" }, null ]) {
    expect(run({}, [invalid as GateDemandRow, row(a, 0), row(b, 1)])).toThrow();
  }
  expect(() => planGateBatch(input, Array(65_537).fill(pending))).toThrow();
});

it("supports a one-pass ordered inventory without retaining each new workspace", () => {
  function* stream() {
    for (let i = 0; i < 100_000; i++) yield row("id-" + (100_000 + i), i, 10_000);
  }
  const n = 1e9;
  const result = reviewGateDemand({
    layout: geometry({ geometryVersion: 1, revision: 1, depth: 24, splits: [] }).layout,
    limits: { total: 1e6, perWorkspace: 100, perCell: 10 },
    expected: { rows: 100_000, total: n, identified: n, placed: n }, copies: 1_200, unavailable: 200,
  }, stream());
  expect(result.minimum).toBe(1_000);
  expect(result.kind).toBe("fits");
});
