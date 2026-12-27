import { expect, it } from "vitest";
import { geometry } from "../src/geometry.js";
import {
  planGatePair, verifyGateConflict, type GatePairInput, type GatePairRow, type GatePool,
} from "../src/fleet.js";

const halves = geometry().split("");
const a = "org_mixed_alpha", b = "org_mixed_bravo";
const limits = { total: 2, perWorkspace: 1, perCell: 1 };
const left = { layout: halves.split("0").layout, copies: 1, limits };
const right = { ...left, layout: halves.split("1").layout };
const task = (orgId: string, quarter: number, count = 1) => ({ orgId, home: quarter * 2**22, count });
function sample(rows: readonly GatePairRow[], l: GatePool = left, r: GatePool = right): GatePairInput {
  const n = (include: (row: GatePairRow) => boolean) => rows.reduce((t,row) => t + (include(row) ? row.count : 0), 0);
  return { left: l, right: r, expected: {
    rows: rows.length, total: n(() => true), identified: n(x => !!x.orgId), placed: n(x => x.home !== undefined),
    leftOnly: n(x => x.only==="left"), rightOnly: n(x => x.only==="right"), running: n(x => !!x.running),
  } };
}

it("explains a conflict invisible when looking at workspace and cell separately", () => {
  // A1 is fixed on the left gate. A0 needs the right one by workspace.
  // B1 also needs the right one by cell. The right gate groups 0 and 1.
  const rows = [task(a,0), { ...task(a,1), only: "left", running: true }, task(b,1)] satisfies GatePairRow[];
  const input = sample(rows);
  const miss = planGatePair(input,rows);
  if (miss.kind !== "shortfall") throw Error("Coupled admission failed");
  const proof = miss.conflict;
  expect(proof.minimum).toBeGreaterThan(proof.maximum);
  expect(verifyGateConflict(input,rows,JSON.parse(JSON.stringify(proof)))).toBe(true);
  expect(JSON.stringify(proof)).not.toContain(a);
  for (const bad of [null, [], 1, {}, { ...proof, extra: true }, { ...proof, minimum: proof.minimum+1 },
    { ...proof, maximum: proof.maximum-1 }, { ...proof, upper: [] }, { ...proof, lower: [...proof.lower,...proof.lower] },
    { ...proof, lower: [undefined] }, { ...proof, lower: [{scope:"cell", row: rows.length, side:"left"}] },
    { ...proof, lower: [{scope:"workspace", row:-1}] }, { ...proof, lower: [{scope:"row", row:1.5}] }]) {
    expect(verifyGateConflict(input,rows,bad)).toBe(false);
  }
  for (const l of [{ ...left, limits: { ...limits, perCell: 2 } },
                    { ...left, limits: { ...limits, perWorkspace: 2 } }]) {
    const other = sample(rows,l);
    expect(planGatePair(other,rows).kind).toBe("fits");
    expect(verifyGateConflict(other,rows,proof)).toBe(false);
  }
});

it("keeps running requests at the sole survivor and plans every attainable total", () => {
  const rows = [
    { ...task(a,0), only:"left", running:true },
    { ...task(b,2), only:"right", running:true }, { count: 1 }, { orgId: "org_other", count: 1 },
  ] satisfies GatePairRow[];
  const l = { ...left, copies: 3, unavailable: 2, limits: { ...limits, total: 3 } };
  const r = { ...right, limits: { ...limits, total: 3 } };
  const pair = planGatePair(sample(rows,l,r),rows);
  if (pair.kind !== "fits") throw Error("Expected valid pair");
  expect([pair.minLeft, pair.maxLeft]).toEqual([1,3]);
  expect(JSON.stringify(pair)).not.toContain(a);
  // The calculation captures its input, including the loss and row multiplicity.
  rows[0]!.count = 7;
  l.unavailable = 0;
  for (const total of [3,1,2,1]) {
    const trial = pair.at(total);
    expect(trial.left.total).toBe(total);
    expect(trial.right.total).toBe(4-total);
    expect(trial.left.gate(0).rows[0]).toEqual({row:0,count:1});
    expect(trial.right.gate(0).rows[0]).toEqual({row:1,count:1});
    expect(() => trial.left.gate(1)).toThrow();
  }
  for (const bad of [-1,0,1.2,4,NaN,Infinity]) expect(() => pair.at(bad)).toThrow();
});

it("supports the largest demand without expanding units or unused cells", () => {
  const large = { copies:1_000_000, layout: { ...left.layout, depth:24, splits:[] },
    limits: { total: 1e9, perWorkspace: 1e9, perCell: 1e9 } };
  const rows = [{ orgId:a, home:2**24-1, count:1e15 }];
  const plan = planGatePair(sample(rows,large,large),rows);
  if (plan.kind!=="fits") throw Error("Missing large plan");
  expect([plan.minLeft,plan.maxLeft]).toEqual([0,1e15]);
  const trial = plan.at(1e15-1);
  expect(trial.left.total).toBe(1e15-1);
  expect(trial.left.gate(999999).total).toBeGreaterThanOrEqual(999999999);
  expect([...trial.right.assignments()].map(g => g.total)).toEqual([1]);
});

it("holds the requested side when the pool contains several fresh gates", () => {
  const l = { ...left, copies: 4, unavailable: 1 };
  const r = { ...right, copies: 7, unavailable: 3 };
  const rows = [
    { ...task(a, 0, 3), only: "left" }, { ...task(a, 1, 2), only: "right" },
    task(b, 2, 4), { count: 5 },
  ] satisfies GatePairRow[];
  const trial = planGatePair(sample(rows,l,r), rows);
  if (trial.kind !== "fits") throw Error("Expected a full assignment");
  expect([trial.minLeft, trial.maxLeft]).toEqual([6, 6]);
  const plan = trial.at(6);
  expect(plan.left.available).toBe(3);
  expect(plan.right.available).toBe(4);
  const sums = [0,0,0,0];
  for (const side of ["left", "right"] as const) {
    const items = [...plan[side].assignments()];
    expect(items).toHaveLength(plan[side].available);
    for (const item of items) {
      expect(item).toEqual(plan[side].gate(item.index));
      expect(item.total).toBe(2);
      expect(Object.isFrozen(item.rows)).toBe(true);
      for (const {row, count} of item.rows) {
        if (row === 0) expect(side).toBe("left");
        if (row === 1) expect(side).toBe("right");
        sums[row]! += count;
      }
    }
  }
  expect(sums).toEqual([3,2,4,5]);
});

it("allows zero survivors, but does not silently move their work", () => {
  const offline = { ...left, unavailable: 1 };
  const empty = planGatePair(sample([], offline, offline), []);
  if (empty.kind !== "fits") throw Error("Expected an empty assignment");
  expect([empty.minLeft, empty.maxLeft]).toEqual([0,0]);
  const none = empty.at(0);
  expect(none.left.available).toBe(0);
  expect([...none.left.assignments()]).toEqual([]);
  expect(() => none.right.gate(0)).toThrow();
  const row = { count: 1 };
  const ok = planGatePair(sample([row],offline), [row]);
  if (ok.kind !== "fits") throw Error("Expected the right survivor");
  expect(ok.at(0).right.total).toBe(1);
  const rows = [{ count: 1, only: "left" as const }];
  const input = sample(rows,offline);
  const miss = planGatePair(input,rows);
  if (miss.kind !== "shortfall") throw Error("Expected a conflict");
  expect(verifyGateConflict(input,rows,miss.conflict)).toBe(true);
  expect(verifyGateConflict(sample(rows),rows,miss.conflict)).toBe(false);
});

it("locates a simple overrun and rejects inconsistent or noncanonical proof terms", () => {
  const rows = [task(a,0), task(b,0), task("org_mixed_charlie",0)];
  const same = sample(rows,left,left);
  const pair = planGatePair(same,rows);
  if (pair.kind !== "shortfall") throw Error("Expected a cell overrun");
  const { conflict } = pair;
  expect(conflict).toEqual({ minimum: 2, maximum: 1,
    lower: [{scope:"cell", row:0, side:"left"}], upper: [{scope:"cell", row:0, side:"left"}] });
  expect(verifyGateConflict(same,rows,conflict)).toBe(true);
  for (const term of [
    {}, {scope:"bad", row:0}, {scope:"cell", row:0}, {scope:"cell", row:1, side:"left"},
    {scope:"cell", row:0, side:"right"}, {scope:"cell", row:0, side:"none"},
    {scope:"total", row:0}, {scope:"row", row:1, side:"left"},
    Object.create(conflict.upper[0]!), {scope:"workspace", row:0},
  ]) expect(verifyGateConflict(same,rows,{ ...conflict, upper:[term] })).toBe(false);
  // A row bound of 1 gives the same arithmetic but covers only one of three rows.
  expect(verifyGateConflict(same,rows,{ ...conflict, upper:[{scope:"row", row:1}] })).toBe(false);
  expect(verifyGateConflict(same,rows,{ ...conflict, upper:new Array(1000) })).toBe(false);
});

it("rejects ambiguous holds, damaged inputs, and inconsistent controls before solving", () => {
  const row = { ...task(a, 1), only: "left" as const, running: true as const };
  const input = sample([row]);
  const both = (i: unknown, r: unknown) => {
    const args = [i as GatePairInput, r as readonly GatePairRow[]] as const;
    expect(() => planGatePair(...args)).toThrow();
    expect(() => verifyGateConflict(...args,{})).toThrow();
  };
  for (const bad of [undefined, null, {}, 37, [row], { ...row, field: "unexpected" }, { ...row, running:false },
    { ...row, only:undefined }, { ...row, only:"both" }, { ...row, only:null }, { ...row, orgId:undefined },
    { ...row, orgId:"" }, { ...row, home:-1 }, { ...row, home:2**24 }, { ...row, home:0.5 }, { ...row, home:null },
    { ...row, count:0 }, { ...row, count:-1 }, { ...row, count:0.5 }, { ...row, count:NaN }, Object.create(row),
  ]) both(input,[bad]);
  for (const bad of [undefined,null,0,"",{},new Array(65_537),new Array(1)]) both(input,bad);
  for (const bad of [undefined,null,{},[],{ ...input, labels:[] },{ ...input, expected:null }]) both(bad,[row]);
  for (const bad of [null, { ...left, layout:null }, { ...left, layout:{ ...left.layout, splits:["00"] } },
    { ...left, copies:0 }, { ...left, copies:2 }, { ...left, copies:1.5 }, { ...left, copies:1_000_001 },
    { ...left, unavailable:1 }, { ...left, unavailable:2 }, { ...left, unavailable:-1 },
    { ...left, limits:{ ...limits, total:0 } }, { ...left, limits:{ ...limits, perCell:Infinity } },
    { ...left, limits:{ ...limits, perWorkspace:1e9+1 } },
  ]) both({...input,left:bad},[row]);
  for (const key of Object.keys(input.expected)) {
    for (const value of [undefined, -1, NaN, 3, 1e15+1]) {
      both({...input, expected:{ ...input.expected, [key]:value }},[row]);
    }
  }
  const loose = [{count:1,only:"left" as const}];
  const unstarted = sample(loose);
  both(unstarted,[{...loose[0],running:false}]);
  both(unstarted,[{...loose[0],home:0}]);
});
