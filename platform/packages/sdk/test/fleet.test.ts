import { expect, it } from "vitest";
import { argumentsHash, type CellLayout } from "@admetos/contracts";
import { bridgeProfile } from "../src/fleet-bridge.js";
import { FleetWindow, openFleetGate, planFleetTransition, reviewFleet, type FleetBinding } from "../src/fleet.js";
import { homeOf } from "../src/geometry.js";

const layout = (depth: number, splits: string[] = [], revision = 1): CellLayout =>
  ({ geometryVersion: 1, depth, revision, splits });
const limits = (total: number, perWorkspace: number, perCell: number) => ({ total, perWorkspace, perCell });
const profile = (prefix: string, revision: number) => ({
  layout: layout(1, [prefix], revision), limits: limits(3, 2, 1),
});
function exchange(): FleetWindow {
  return {
    fleetVersion: 1, appId: "demo", domain: "production", reference: "pilot-0001",
    expected: { before: 2, after: 2 },
    budget: { layout: layout(1), limits: limits(6, 4, 3) },
    groups: [
      { name: "east", copies: 1, handoff: "exclusive", before: profile("0", 1), after: profile("1", 3) },
      { name: "west", copies: 1, handoff: "exclusive", before: profile("1", 1), after: profile("0", 3) },
    ],
  };
}

const bind = (windowHash: string): FleetBinding =>
  ({ windowHash, appId: "demo", domain: "production", group: "east", index: 0, side: "after" });
function fits() {
  const input = exchange();
  input.budget.limits.perCell = 4;
  return input;
}

it("finds a mixed deployment hazard even when all the steady limits fit", async () => {
  const input = exchange(), review = await reviewFleet(input);
  expect(review).toMatchObject({ kind: "hold", cells: 2 });
  for (const endpoint of [review.before, review.after]) {
    expect(endpoint).toEqual({ ...limits(6, 4, 3), exceeded: [], excessCells: 0, prefix: "0" });
  }
  expect(review.rolling).toEqual({ ...limits(6, 4, 4), exceeded: ["perCell"], excessCells: 2, prefix: "0" });
  await expect(openFleetGate(input, bind(review.windowHash))).rejects.toThrow();
  // A new, reviewed intermediate cut for both cohorts. Complete one wave before starting the next.
  for (const side of ["after", "before"] as const) {
    const wave = exchange();
    for (const role of wave.groups) role[side]!.layout = layout(1, [], 2);
    const stage = await reviewFleet(wave);
    expect(stage.kind).toBe("fits");
    expect(stage.rolling).toEqual(review.before);
  }
});

it("counts every simultaneous copy and handles creation and retirement", async () => {
  const input = exchange();
  for (const group of input.groups) group.handoff = "overlap";
  expect((await reviewFleet(input)).rolling).toEqual({
    ...limits(12, 8, 6), prefix: "0", excessCells: 2, exceeded: ["total", "perWorkspace", "perCell"],
  });
  input.groups[0]!.before = null;
  input.groups[1]!.after = null;
  input.expected = { before: 1, after: 1 };
  input.budget.limits.perCell = 4;
  const overlap = await reviewFleet(input);
  expect(overlap.rolling).toEqual({ ...limits(6, 4, 4), prefix: "1", excessCells: 0, exceeded: [] });
  const place = bind(overlap.windowHash);
  await expect(openFleetGate(input, { ...place, side: "before" })).rejects.toThrow();
  input.groups[1]!.before = null;
  input.groups.pop();
  input.expected.before = 0;
  expect((await reviewFleet(input)).before).toEqual({ ...limits(0, 0, 0), prefix: "0", excessCells: 0, exceeded: [] });
});

it("binds the app, domain, reviewed reference, role, side and inventory with stable ordering", async () => {
  const input = fits();
  const review = await reviewFleet(input);
  expect(review.windowHash).toBe(await argumentsHash({ protocol: "admetos.fleet.window.v1", window: input }));
  expect(Object.isFrozen(review.rolling.exceeded)).toBe(true);
  const place = bind(review.windowHash);
  const invalid = [
    { index: -1 }, { index: 0.1 }, { index: 1 }, { group: "north" }, { appId: "other" },
    { side: "else" as never }, { domain: "staging" }, { windowHash: "other" },
  ];
  for (const diff of invalid) await expect(openFleetGate(input, { ...place, ...diff })).rejects.toThrow();
  input.groups.reverse();
  expect(await reviewFleet(input)).toEqual(review);
  const pending = openFleetGate(input, place);
  input.reference = "new";
  input.groups[1]!.after!.limits.total = 111;
  Object.assign(place, { index: 999 });
  const gate = await pending;
  expect(gate.binding.index).toBe(0);
  expect([gate.prepare(), gate.prepare(), gate.prepare(), gate.prepare()].filter(Boolean)).toHaveLength(3);
  expect((await reviewFleet(input)).windowHash).not.toEqual(review.windowHash);
  await expect(openFleetGate(input, bind(review.windowHash))).rejects.toThrow();
});

it("keeps pending identity and body work charged and closes permanently after the last release", async () => {
  const input = fits();
  const g = await openFleetGate(input, bind((await reviewFleet(input)).windowHash));
  const a = g.prepare()!, b = g.prepare()!, c = g.prepare()!;
  expect(b.identify("demo")).toBe(true);
  expect(c.identify("demo")).toBe(true);
  const held = c.enter("urn:admetos:demo:profile:7");
  if (!held.ok) throw Error(held.reason);
  expect(held.route.revision).toBe(3);
  expect(g.stats()).toMatchObject({ active: 3, workspaces: 1, cells: 1, phase: "live" });
  g.retire();
  expect(g.prepare()).toBeUndefined();
  held.release();
  c.release();
  expect(g.stats()).toMatchObject({ active: 2, cells: 0, phase: "draining" });
  expect(a.identify("demo")).toBe(true);
  expect(b.enter("urn:admetos:demo:profile:1").ok).toBe(true);
  expect(a.enter("urn:admetos:demo:profile:1")).toEqual({ ok: false, reason: "cell" });
  g.retire();
  expect(g.stats()).toMatchObject({ active: 1, phase: "draining" });
  b.release();
  expect(g.stats()).toMatchObject({ active: 0, cells: 0, workspaces: 0, phase: "retired" });
  expect(g.prepare()).toBeUndefined();
});

it("recovers the predicted excess in a deliberate extra-instance control", async () => {
  const input = fits();
  const pin = bind((await reviewFleet(input)).windowHash);
  const calls = [];
  // The absent external supervisor is an explicit failure condition. Both
  // processes can instantiate the same credential-free sizing information.
  for (const group of ["east", "west", "east"]) {
    const g = await openFleetGate(input, { ...pin, group, side: group === "east" ? "before" : "after" });
    for (const quarter of [0, 1]) {
      let i = 0, name: string;
      do { name = "urn:admetos:demo:profile:" + i++; } while ((homeOf("demo", name) >>> 22) !== quarter && i < 512);
      const slot = g.prepare()!;
      expect(slot.identify("demo")).toBe(true);
      expect(slot.enter(name).ok).toBe(true);
      calls.push(slot);
    }
  }
  expect(calls.length).toBeGreaterThan(input.budget.limits.perCell);
  for (const slot of calls) slot.release();
});

it("accounts for implicit and explicit leaf depths, root cells, ties and peak transfer", async () => {
  const input = fits();
  input.budget.layout = layout(0, ["1", "", "00", "0", "01"]);
  input.budget.limits.perCell = 2;
  const a = input.groups[0]!, b = input.groups[1]!;
  a.before!.layout = layout(0);
  a.after!.layout = layout(3, ["111", "000", "101"], 2);
  b.before!.layout = layout(3, ["111"], 1);
  b.after!.layout = layout(1, ["1", "10", "11", "100"], 2);
  const report = await reviewFleet(input);
  expect(report.cells).toBe(6);
  expect(report.before).toMatchObject({ perCell: 4, prefix: "11", excessCells: 2 });
  expect(report.after).toMatchObject({ perCell: 6, prefix: "10", excessCells: 3 });
  expect(report.rolling).toMatchObject({ perCell: 6, prefix: "10", excessCells: 3 });
  input.budget.layout.splits.reverse();
  expect(await reviewFleet(input)).toEqual(report);
  input.budget.layout = layout(0);
  expect((await reviewFleet(input)).rolling).toMatchObject({ perCell: 6, prefix: "", excessCells: 1 });
});

it("preserves exact large values and implicit depth 24 without a table of homes", async () => {
  const input = exchange();
  const group = input.groups[0]!;
  input.groups.pop();
  group.handoff = "overlap";
  input.expected.before = input.expected.after = group.copies = 1_000_000;
  for (const side of [group.before!, group.after!]) side.limits = limits(1e9, 1e9, 1e9);
  input.budget.layout = layout(24);
  const { rolling, cells } = await reviewFleet(input);
  expect(cells).toBe(2 ** 24);
  expect(rolling).toMatchObject({ ...limits(2e15, 2e15, 2e15), prefix: "0".repeat(24), excessCells: cells });
  group.after!.layout = layout(24, [], 3);
  group.after!.limits = limits(1e9, 1e9, 999_999_999);
  input.budget.layout = layout(0);
  expect((await reviewFleet(input)).rolling.perCell).toBe(2e15);
});

it("rejects missing and duplicate groups, unknown fields, lost counts and invalid or reversed cuts", () => {
  const edits: ((w: FleetWindow) => void)[] = [
    (w) => { w.groups.pop(); }, (w) => { w.groups[0]!.name = "west"; },
    (w) => { w.groups[0]!.before = w.groups[0]!.after = null; w.expected = { before: 1, after: 1 }; },
    (w) => { w.groups[1]!.after!.layout.revision = 1; },
    (w) => { w.groups[1]!.after!.layout.revision = 2; w.groups[1]!.before!.layout.revision = 3; },
    (w) => { w.groups[0]!.handoff = "implicit" as never; },
    (w) => { w.groups[0]!.before!.limits.total = 1_000_000_001; },
    (w) => { w.budget.limits.perCell = 0; }, (w) => { w.groups[1]!.after!.layout.splits = ["001"]; },
    (w) => { w.expected.before = 2 ** 53; }, (w) => { Object.assign(w, { over: true }); },
  ];
  for (const edit of edits) {
    const input = exchange();
    edit(input);
    expect(FleetWindow.safeParse(input).success).toBe(false);
  }
});

const proposal = { first: "wave-1", second: "wave-2", intermediateRevision: 2 };

it("checks both halves of a staged change and requires a common middle inventory", async () => {
  const input = exchange();
  const refs = { ...proposal };
  const pending = planFleetTransition(input, refs);
  refs.second = "later";
  input.groups.pop();
  const plan = await pending;
  if (plan.kind !== "staged") throw new Error(plan.kind);
  const { first, second } = plan;
  expect(plan.direct.kind).toBe("hold");
  expect(first.window.reference).toBe("wave-1");
  expect(second.window.reference).toBe("wave-2");
  expect(first.review.after).toEqual(second.review.before);
  expect(first.review.rolling).toEqual(plan.direct.before);
  expect(second.review.rolling).toEqual(plan.direct.after);
  expect(first.window.groups.map(g => g.after)).toEqual(second.window.groups.map(g => g.before));
  expect(first.window.groups.every(g => g.after?.layout.depth === 1 && !g.after.layout.splits.length)).toBe(true);
  expect(Object.isFrozen(first.window.groups[0]?.after?.limits)).toBe(true);
  for (const { window, review } of [first, second]) {
    expect(await reviewFleet(window)).toEqual(review);
    expect(review.kind).toBe("fits");
    await expect(openFleetGate(window, bind(plan.direct.windowHash))).rejects.toThrow();
    expect((await openFleetGate(window, bind(review.windowHash))).stats().phase).toBe("live");
  }
  const reverse = exchange();
  reverse.groups.reverse();
  expect(await planFleetTransition(reverse, proposal)).toEqual(plan);
});

it("blocks a failed endpoint, overlap, missing revision or repeated reference and admits a direct change", async () => {
  const input = exchange();
  expect((await planFleetTransition(fits(), proposal)).kind).toBe("direct");
  for (const intermediateRevision of [1, 3, 4, undefined]) {
    expect(await planFleetTransition(input, { ...proposal, intermediateRevision })).toMatchObject({
      kind: "hold", reason: "revision_gap",
    });
  }
  for (const update of [{ first: "wave-2" }, { second: input.reference }, { first: "?" }, { intermediateRevision: 0 }]) {
    await expect(planFleetTransition(input, { ...proposal, ...update })).rejects.toThrow();
  }
  input.groups[0]!.handoff = "overlap";
  expect(await planFleetTransition(input, proposal)).toMatchObject({ kind: "hold", reason: "overlap" });
  input.budget.limits.perWorkspace = 3;
  expect(await planFleetTransition(input, proposal)).toMatchObject({ kind: "hold", reason: "endpoint" });
});

it("retires removed positions first, adds new ones last and avoids proposing a full stop", async () => {
  const input = exchange();
  input.groups[0]!.after = null;
  input.groups[1]!.before = null;
  input.expected = { before: 1, after: 1 };
  expect(await planFleetTransition(input, proposal)).toMatchObject({ kind: "hold", reason: "no_retained_group" });
  const role = { layout: layout(0), limits: limits(1, 1, 1) };
  input.groups.push({ name: "steady", copies: 1, handoff: "exclusive", before: role, after: role });
  input.expected = { before: 2, after: 2 };
  const plan = await planFleetTransition(input, { first: proposal.first, second: proposal.second });
  if (plan.kind !== "staged") throw Error(plan.kind);
  expect(plan.first.window.groups.map(g => g.name)).toEqual(["east", "steady"]);
  expect(plan.second.window.groups.map(g => g.name)).toEqual(["steady", "west"]);
  expect(plan.first.window.expected.after).toBe(1);
  expect(plan.second.window.expected.before).toBe(1);
});

it("preserves exactly the commonly supported internal prefixes across implicit and exceptional levels", () => {
  const chain = (n: number, end: number) => Array.from({ length: end - n }, (_, i) => "0".repeat(n + i));
  const layouts = [
    layout(0), layout(1), layout(2), layout(0, ["", "0"]), layout(1, ["1"]), layout(0, ["", "0", "1"]),
    layout(12), layout(12, chain(12, 15)), layout(13, chain(13, 24)), layout(0, chain(0, 17)), layout(24),
  ];
  for (const first of layouts) for (const last of layouts) {
    const a = { layout: first, limits: limits(3, 2, 1) };
    const b = { layout: { ...last, revision: 3 }, limits: limits(2, 1, 2) };
    const candidate = bridgeProfile(a, b, 2)!;
    expect(candidate.limits).toEqual(limits(2, 1, 1));
    const probes = new Set([...first.splits, ...last.splits, ...candidate.layout.splits,
      ...chain(0, 24), ...chain(0, 24).map(p => p.replaceAll("0", "1"))]);
    const internal = (cut: CellLayout, p: string) => p.length < cut.depth || cut.splits.includes(p);
    for (const p of probes) {
      if (internal(candidate.layout, p) !== (internal(first, p) && internal(last, p))) throw Error(p);
    }
  }
  // Reuse a uniform representation instead of inventing an intermediate revision.
  const a = { layout: layout(0, ["", "0"]), limits: limits(2, 1, 2) };
  const b = { ...a, layout: layout(1, [], 2) };
  expect(bridgeProfile(a, b)).toEqual(b);
});

it("stops if a valid intersection would exceed the maximum description of either stage", async () => {
  const input = exchange();
  const parts = Array.from({ length: 4096 }, (_, i) => i.toString(2).padStart(16, "0"));
  input.groups = Array.from({ length: 9 }, (_, n) => ({
    name: "worker-" + n, copies: 1, handoff: "exclusive",
    before: { layout: layout(16, parts), limits: limits(n === 0 ? 4 : 2, 2, 1) },
    after: { layout: layout(17, [], 3), limits: limits(n === 1 ? 4 : 2, 2, 1) },
  }));
  input.expected = { before: 9, after: 9 };
  input.budget = { layout: layout(0), limits: limits(20, 18, 24) };
  expect(await planFleetTransition(input, proposal)).toMatchObject({ kind: "hold", reason: "description_limit" });
});
