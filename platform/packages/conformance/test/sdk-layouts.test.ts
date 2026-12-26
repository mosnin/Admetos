import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { capacitySurvey } from "@admetos/sdk/capacity";
import { admission, geometry } from "@admetos/sdk/geometry";
import { layoutJournal, LayoutEntry } from "@admetos/sdk/layouts";
import { memoryStore, sqliteStore, StoreFull, storeKey } from "@admetos/sdk/storage";

const scope = { appId: "demo", domain: "production" };
const first = geometry();
const refined = first.split("");
const restore = refined.merge("");

describe("private layout journal", () => {
  it("compares and records once across competing SQLite connections, restart and a later reversal", () => {
    const directory = mkdtempSync(join(tmpdir(), "admetos-layouts-"));
    const open = () => new DatabaseSync(join(directory, "control.sqlite"));
    const a = open(), b = open();
    const alpha = layoutJournal({ ...scope, store: sqliteStore(a) });
    const store = sqliteStore(b);
    const beta = layoutJournal({ ...scope, store });
    try {
      expect(beta.read()).toBeNull();
      expect(alpha.record(0, first.layout, "initial")).toMatchObject({ kind: "recorded" });
      expect(beta.read()).toEqual(alpha.read());
      expect(alpha.read(2)).toBeNull();
      const candidate = beta.read()!;
      const change = alpha.record(candidate.layout.revision, refined.layout, "review-23");
      expect(change.kind).toBe("recorded");
      if (change.kind === "conflict") throw new Error("Lost revision");
      expect(LayoutEntry.safeParse(change.entry).success).toBe(true);
      expect(beta.record(candidate.layout.revision, { ...refined.layout, depth: 2, splits: [] }, "review-24"))
        .toEqual({ kind: "conflict", revision: 2 });
      expect(beta.record(2, restore.layout, "review-23")).toEqual({ kind: "conflict", revision: 2 });
      expect(beta.record(2, restore.layout, "review-25")).toMatchObject({ kind: "recorded" });
      const again = open();
      try {
        const fresh = layoutJournal({ ...scope, store: sqliteStore(again) });
        expect(fresh.read(1)?.layout).toEqual(first.layout);
        expect(fresh.read()?.layout).toEqual(restore.layout);
        expect(fresh.record(1, refined.layout, "review-23")).toEqual({ kind: "existing", entry: change.entry });
        expect(fresh.read()?.layout.revision).toBe(3);
        expect(fresh.read(2)).toEqual(change.entry);
        expect(Object.isFrozen(fresh.read()!.layout.splits)).toBe(true);
      } finally { again.close(); }
      for (const alternative of [{ appId: "other" }, { domain: "staging" }]) {
        const unrelated = layoutJournal({ ...scope, ...alternative, store });
        expect(unrelated.read()).toBeNull();
        expect(unrelated.record(0, first.layout, "initial").kind).toBe("recorded");
        expect(unrelated.read()?.layout).toEqual(first.layout);
      }
      expect(beta.read()?.layout).toEqual(restore.layout);
    } finally {
      a.close(); b.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("separates an operator decision from a live gate's ability to adopt it", () => {
    const journal = layoutJournal({ ...scope, store: memoryStore() });
    journal.record(0, first.layout, "initial");
    const gate = admission({ total: 8, perWorkspace: 8, perCell: 1 }, first);
    const one = gate.enter("org_example1", "urn:admetos:demo:profile:0");
    if (!one.ok) throw new Error("Expected ticket");
    const sample = capacitySurvey(first, { expectedHomes: 2, expectedUnits: 12, maxNewSplits: 1, capacity: 6 });
    sample.add(0, 6);
    sample.add(0xffffff, 6);
    const plan = sample.finish();
    if (plan.kind !== "review") throw new Error("Expected plan");
    expect(journal.record(plan.expectedRevision, plan.proposed.layout, "split").kind).toBe("recorded");
    expect(gate.stats().revision).toBe(1);
    expect(gate.regroup(1, geometry(journal.read()!.layout)).kind).toBe("applied");
    let other = gate.enter("org_example1", "urn:admetos:demo:profile:1");
    for (let n = 2; !other.ok && n < 50; n++) other = gate.enter("org_example1", "urn:admetos:demo:profile:" + n);
    if (!other.ok) throw new Error("Expected the other cell");
    journal.record(2, restore.layout, "revert");
    expect(gate.regroup(2, geometry(journal.read()!.layout))).toEqual({ kind: "hold", revision: 2, reason: "cell_capacity" });
    expect(gate.stats().active).toBe(2);
    one.release();
    expect(gate.regroup(2, geometry(journal.read()!.layout))).toEqual({ kind: "applied", revision: 3, active: 1, regrouped: 1 });
    other.release();
    expect(gate.stats()).toEqual({ active: 0, workspaces: 0, cells: 0, revision: 3 });
  });

  it("refuses partial, malformed or inconsistent journal writes", () => {
    const small = memoryStore({ maxRows: 2 });
    const limited = layoutJournal({ ...scope, store: small });
    expect(() => limited.record(0, first.layout, "valid")).toThrow(StoreFull);
    expect(small.stats().rows).toBe(0);
    const store = memoryStore();
    const journal = layoutJournal({ ...scope, store });
    expect(() => journal.read(-1)).toThrow();
    expect(() => journal.record(0, restore.layout, "jump")).toThrow();
    expect(() => journal.record(0, { ...first.layout, splits: ["00"] }, "gap")).toThrow();
    expect(() => journal.record(0, first.layout, "bad id")).toThrow();
    expect(store.stats().rows).toBe(0);
    journal.record(0, first.layout, "initial");
    store.transaction((tx) => tx.delete(storeKey("layout-reference", scope.appId, scope.domain, "initial")));
    expect(() => journal.read()).toThrow();
    expect(() => journal.record(1, refined.layout, "following")).toThrow();
  });
});
