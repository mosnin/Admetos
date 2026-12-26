import { it, expect } from "vitest";
import { admission, geometry, homeOf, type Admission } from "../src/geometry.js";

type Held = Extract<Admission, { ok: true }>;
const org = "org_example1";
const urn = (id: number) => "urn:admetos:demo:profile:" + id;
const points = new Map<number, string>();
for (let id = 0; points.size < 8 && id < 1024; id++) points.set(homeOf(org, urn(id)) >>> 21, urn(id));
const ids = Array.from({ length: 8 }, (_, i) => i);

function partitions(prefix = ""): string[][] {
  if (prefix.length === 3) return [[prefix]];
  const left = partitions(prefix + "0"), right = partitions(prefix + "1");
  return [[prefix], ...left.flatMap((x) => right.map((y) => [...x, ...y]))];
}

const cuts = partitions().map((leaves) => {
  const cell = ids.map((i) => leaves.find((leaf) => i.toString(2).padStart(3, "0").startsWith(leaf))!);
  const splits = new Set<string>();
  for (const leaf of leaves) for (let i = 0; i < leaf.length; i++) splits.add(leaf.slice(0, i));
  const at = (revision: number) => geometry({ geometryVersion: 1, depth: 0, revision, splits: [...splits] });
  return { cell, at, first: at(1), next: at(2) };
});

function count(cell: string[], active: number[], i: number) {
  let n = 0;
  for (const j of active) if (cell[j] === cell[i]) n++;
  return n;
}

it("projects active charges between every pair of cuts through depth three", () => {
  expect(points.size).toBe(8);
  expect(cuts.length).toBe(26);
  let applied = 0, held = 0;
  for (let mask = 0; mask < 256; mask++) {
    const active = ids.filter((i) => mask & (1 << i));
    for (const start of cuts) {
      if (active.some((i) => count(start.cell, active, i) > 2)) continue;
      for (const target of cuts) {
        const gate = admission({ total: 16, perWorkspace: 16, perCell: 2 }, start.first);
        const tickets = active.map((i) => {
          const t = gate.enter(org, points.get(i)!);
          if (!t.ok || t.route.cell !== start.cell[i]) throw new Error("Initial charge lost");
          return t;
        });
        const fits = active.every((i) => count(target.cell, active, i) <= 2);
        const change = gate.regroup(1, target.next);
        if (fits !== (change.kind === "applied")) throw new Error("Wrong adoption decision");
        const now = fits ? target.cell : start.cell;
        if (change.kind === "applied") {
          if (change.active !== active.length || change.regrouped !== active.filter((i) => now[i] !== start.cell[i]).length) {
            throw new Error("Wrong count on adoption");
          }
          applied++;
        } else {
          if (change.reason !== "cell_capacity") throw new Error("Wrong hold reason");
          held++;
        }
        const stale = gate.regroup(fits ? 1 : 0, target.next);
        if (stale.kind !== "hold" || stale.reason !== "revision") throw new Error("Stale cut accepted");
        for (const i of ids) {
          const probe = gate.enter(org, points.get(i)!);
          if (probe.ok !== (count(now, active, i) < 2)) throw new Error("Incorrect next admission");
          if (probe.ok) {
            if (probe.route.cell !== now[i]) throw new Error("Wrong active cut");
            probe.release();
          }
        }
        for (const t of tickets) {
          if (t.route.revision !== 1) throw new Error("Mutated a ticket");
          t.release();
          t.release();
        }
        const end = gate.stats();
        if (end.active || end.cells || end.workspaces || end.revision !== (fits ? 2 : 1)) throw new Error("Unreleased charge");
      }
    }
  }
  expect([applied, held]).toEqual([127912, 19300]); // independently enumerated totals
}, 60_000);

it("preserves every workspace and group limit over 50,000 mixed steps and out-of-order releases", () => {
  let seed = 20261226;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  let revision = 1, current = cuts[0]!;
  const gate = admission({ total: 17, perWorkspace: 7, perCell: 4 });
  const active: Held[] = [];
  const cell = (home: number) => current.cell[home >>> 21];
  let rolled = 0;
  for (let i = 0; i < 50_000; i++) {
    const step = random(10);
    if (step < 5) {
      const owner = org + random(3), name = urn(random(9)), home = homeOf(owner, name);
      const reason = active.length >= 17 ? "total" :
        active.filter((t) => t.route.orgId === owner).length >= 7 ? "workspace" :
        active.filter((t) => cell(t.route.home) === cell(home)).length >= 4 ? "cell" : null;
      const ticket = gate.enter(owner, name);
      if (ticket.ok ? reason !== null : ticket.reason !== reason) throw new Error("Incorrect admission at " + i);
      if (ticket.ok) active.push(ticket);
    } else if (step < 8) {
      const [leaving] = active.splice(random(active.length), 1);
      leaving?.release();
      leaving?.release();
    } else {
      const next = cuts[random(cuts.length)]!;
      const occupied = active.map((t) => t.route.home >>> 21);
      const fits = occupied.every((j) => count(next.cell, occupied, j) <= 4);
      const applied = gate.regroup(revision, next.at(revision + 1)).kind === "applied";
      if (fits !== applied) throw new Error("Lost capacity at " + i);
      if (applied) { revision++; current = next; if (active.length) rolled++; }
    }
    const stats = gate.stats();
    if (stats.revision !== revision || stats.active !== active.length ||
        stats.workspaces !== new Set(active.map((t) => t.route.orgId)).size ||
        stats.cells !== new Set(active.map((t) => cell(t.route.home))).size) throw new Error("Lost counters at " + i);
  }
  expect(rolled).toBeGreaterThan(1000);
  active.forEach((ticket) => ticket.release());
  expect(gate.stats()).toEqual({ active: 0, workspaces: 0, cells: 0, revision });
});

it("retains two distinct charges for colliding names where a fresh gate would exceed the limit", () => {
  const first = urn(3642), second = urn(6899);
  expect(homeOf(org, first)).toBe(homeOf(org, second));
  const limits = { total: 4, perWorkspace: 4, perCell: 2 };
  const gate = admission(limits), left = gate.enter(org, first), right = gate.enter(org, second);
  if (!left.ok || !right.ok) throw new Error("Expected two admissions");
  const singleton = geometry({ geometryVersion: 1, revision: 2, depth: 24, splits: [] });
  expect(gate.regroup(1, singleton)).toEqual({ kind: "applied", revision: 2, active: 2, regrouped: 2 });
  expect(gate.enter(org, first)).toEqual({ ok: false, reason: "cell" });
  // Negative control. Creating a replacement gate loses the active charges.
  expect(admission(limits, singleton).enter(org, first).ok).toBe(true);
  right.release();
  const third = gate.enter(org, second);
  if (!third.ok) throw new Error("Released charge missing");
  left.release();
  third.release();
  expect(gate.stats().cells).toBe(0);
});

it("preserves an unverified and a verified reservation while regrouping and charges each only once", () => {
  const gate = admission({ total: 3, perWorkspace: 1, perCell: 1 });
  const early = gate.prepare()!, known = gate.prepare()!;
  expect(known.identify(org)).toBe(true);
  expect(gate.enter(org, urn(1))).toEqual({ ok: false, reason: "workspace" });
  expect(gate.stats()).toEqual({ active: 2, cells: 0, workspaces: 1, revision: 1 });
  const busy = gate.enter("org_other", urn(1));
  if (!busy.ok) throw new Error("Unrelated workspace should be admitted");
  expect(gate.prepare()).toBeUndefined();
  const next = geometry().split("");
  expect(gate.reconfigure(1, next)).toBe(false);
  expect(gate.regroup(1, next)).toEqual({ kind: "applied", revision: 2, active: 3, regrouped: 1 });
  const cell = next.cell(busy.route.home);
  const fromOtherCell = points.get(cell === "0" ? 7 : 0)!;
  const held = known.enter(fromOtherCell);
  if (!held.ok) throw new Error("New cell should have spare capacity");
  expect(held.route.revision).toBe(2);
  expect(held.route.cell).not.toBe(cell);
  expect(early.identify("org_last")).toBe(true);
  expect(early.enter(urn(0))).toEqual({ ok: false, reason: "cell" });
  expect(gate.stats()).toMatchObject({ active: 2, cells: 2, workspaces: 2 });
  expect(gate.regroup(2, next.merge(""))).toMatchObject({ kind: "hold", reason: "cell_capacity" });
  early.release();
  held.release();
  known.release();
  busy.release();
  expect(gate.stats()).toEqual({ active: 0, cells: 0, workspaces: 0, revision: 2 });
});

it("makes preparation single-use, including early cancellations, invalid names and refused assignments", () => {
  const gate = admission({ total: 2, perWorkspace: 1, perCell: 2 });
  const cancelled = gate.prepare()!;
  expect(() => cancelled.enter(urn(0))).toThrow();
  cancelled.release();
  expect(() => cancelled.identify(org)).toThrow();
  const badOrg = gate.prepare()!;
  expect(() => badOrg.identify("")).toThrow();
  const one = gate.prepare()!;
  expect(one.identify(org)).toBe(true);
  expect(() => one.identify("elsewhere")).toThrow();
  const duplicate = gate.prepare()!;
  expect(duplicate.identify(org)).toBe(false);
  expect(() => duplicate.identify("elsewhere")).toThrow();
  expect(() => one.enter("bad")).toThrow();
  expect(gate.stats()).toEqual({ active: 0, cells: 0, workspaces: 0, revision: 1 });
  const last = gate.prepare()!;
  last.identify(org);
  expect(last.enter(urn(1)).ok).toBe(true);
  expect(() => last.enter(urn(1))).toThrow();
  expect(gate.stats().active).toBe(1);
  last.release();
  expect(gate.stats().active).toBe(0);
});
