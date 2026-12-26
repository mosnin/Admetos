import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { CellLayout, HOME_BITS } from "@admetos/contracts";
import { address, admission, geometry, homeName, homeOf } from "../src/geometry.js";
import vectors from "./fixtures/geometry-v1.json";

const subject = "urn:admetos:demo:profile:0";

describe("v1 placement", () => {
  it("matches the independent vectors, including escaping, Unicode and an intentional collision", () => {
    const g = geometry({ geometryVersion: 1, depth: 12, revision: 7, splits: [] });
    for (const { orgId, subject, home, name, cell } of vectors) {
      expect(g.route(orgId, subject)).toEqual({ orgId, subject, home, cell, revision: 7 });
      expect(homeName(home)).toBe(name);
    }
    const [a, b] = vectors.slice(-2);
    expect(a!.home).toBe(b!.home);
    expect(a!.subject).not.toBe(b!.subject);
  });

  it("uses the same layout validation as the public schema and never changes a supplied snapshot", () => {
    const inputs = fc.oneof(fc.jsonValue(), fc.record({
      geometryVersion: fc.constant(1), revision: fc.integer({ min: -1, max: 10 }),
      depth: fc.integer({ min: -1, max: HOME_BITS + 1 }),
      splits: fc.array(fc.oneof(fc.constantFrom("", "0", "1", "01", "11", "x"), fc.string()), { maxLength: 6 }),
    }));
    fc.assert(fc.property(inputs, (raw) => {
      const parsed = CellLayout.safeParse(raw);
      const before = JSON.stringify(raw);
      let accepted = false;
      try { geometry(raw as CellLayout); accepted = true; } catch {}
      expect(accepted).toBe(parsed.success);
      expect(JSON.stringify(raw)).toBe(before);
    }), { seed: 20261226, numRuns: 1000 });
    for (const raw of [
      { ...geometry().layout, field: 2 }, { ...geometry().layout, revision: 2 ** 53 },
      { ...geometry().layout, splits: Array(4097).fill("") },
    ]) {
      expect(CellLayout.safeParse(raw).success).toBe(false);
      expect(() => geometry(raw)).toThrow();
    }
  });

  it("keeps one owner across growth, narrow changes and forward-only reversal", () => {
    const base = geometry().split("").split("0");
    const larger = base.split("01");
    const reversed = larger.merge("01");
    expect(larger.cellCount).toBe(4);
    expect(reversed.layout.revision).toBe(5);
    fc.assert(fc.property(fc.nat(), fc.nat(), (org, person) => {
      const key = address("org_" + org, subject + person);
      const before = base.route(key.orgId, key.subject);
      const after = larger.route(key.orgId, key.subject);
      const undo = reversed.route(key.orgId, key.subject);
      expect(after.home).toBe(key.home);
      expect(undo.home).toBe(key.home);
      expect(undo.cell).toBe(before.cell);
      if (before.cell === "01") expect(after.cell).toMatch(/^01[01]$/);
      else expect(after.cell).toBe(before.cell);
    }), { seed: 20261226, numRuns: 500 });
  });

  it("partitions the entire coordinate space without a population-sized table", () => {
    const g = geometry({ geometryVersion: 1, depth: HOME_BITS, revision: 1, splits: [] });
    expect(g.layout.splits).toHaveLength(0);
    expect(g.cellCount).toBe(16_777_216);
    expect(g.cell(0)).toBe("0".repeat(HOME_BITS));
    expect(g.cell(g.cellCount - 1)).toBe("1".repeat(HOME_BITS));
    expect(() => g.split(g.cell(0))).toThrow();
    const cut = geometry().split("").split("0").split("01").split("1");
    const leaves = new Set(Array.from({ length: 256 }, (_, i) => cut.cell(i << 16)));
    expect([...leaves]).toEqual(["00", "010", "011", "10", "11"]);
    expect([...leaves].reduce((n, p) => n + 2 ** -p.length, 0)).toBe(1);
  });

  it("rejects holes, duplicate splits, invalid owners, revisions and non-leaf edits", () => {
    const g = geometry();
    for (const splits of [["1"], ["", "00"], ["", ""], ["2"], ["1".repeat(HOME_BITS)]]) {
      expect(CellLayout.safeParse({ ...g.layout, splits }).success).toBe(false);
    }
    expect(() => geometry({ ...g.layout, revision: 0 })).toThrow();
    expect(() => g.split("0")).toThrow();
    expect(() => g.split("").split("0").merge("")).toThrow();
    expect(() => g.split("").split("")).toThrow();
    expect(() => g.merge("")).toThrow();
    for (const n of [1.5, NaN, -1, 2 ** HOME_BITS]) expect(() => homeName(n)).toThrow();
    expect(() => homeOf("", subject)).toThrow();
    expect(() => homeOf("org", "not a record")).toThrow();
    expect(() => homeOf("org", subject.replace("demo", "x".repeat(41)))).toThrow();
    expect(() => homeOf("org", subject.replace("demo", "x"))).toThrow();
  });
});

describe("bounded admission", () => {
  it("limits a noisy tenant, reserves space for a peer and forgets released dimensions", () => {
    const gate = admission({ total: 2, perWorkspace: 1, perCell: 2 });
    const a = gate.enter("a", subject);
    expect(gate.enter("a", subject + "2")).toEqual({ ok: false, reason: "workspace" });
    const b = gate.enter("b", subject);
    if (!a.ok || !b.ok) throw new Error("lost capacity");
    expect(gate.enter("c", subject)).toEqual({ ok: false, reason: "total" });
    const next = geometry().split("");
    expect(gate.reconfigure(1, next)).toBe(false);
    a.release();
    a.release();
    expect(gate.stats().active).toBe(1);
    b.release();
    expect(gate.reconfigure(2, next)).toBe(false);
    expect(gate.reconfigure(1, next)).toBe(true);
    expect(gate.reconfigure(2, geometry())).toBe(false);
    expect(gate.stats()).toEqual({ active: 0, cells: 0, workspaces: 0, revision: 2 });
  });

  it("reports the shared bottleneck even for distinct tenants", () => {
    const gate = admission({ total: 2, perWorkspace: 1, perCell: 1 });
    const ticket = gate.enter("a", subject);
    expect(gate.enter("b", subject)).toEqual({ ok: false, reason: "cell" });
    if (ticket.ok) ticket.release();
    expect(() => admission({ total: Infinity, perWorkspace: 1, perCell: 1 })).toThrow();
  });
});
