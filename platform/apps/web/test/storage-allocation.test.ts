import { describe, expect, it } from "vitest";
import { allocation } from "../src/pages/files/storage-allocation";

const usage = { bytes: 60, quota: 200, reservedBytes: 15, freeBytes: 80 };
const totals = { current: 10, history: 30, trash: 20, maxQuota: 200 };
describe("Storage capacity", () => {
  it("keeps every part relative to the entire workspace and describes the remaining space", () => {
    const plan = allocation(usage, totals);
    expect(plan.parts.map((p) => [p.label, p.bytes, p.percent])).toEqual([
      ["Current files", 10, 5],
      ["Older versions", 30, 15],
      ["Trash", 20, 10],
      ["Reserved", 15, 7.5],
    ]);
    expect(plan.used).toBe(37.5);
    expect(plan.text).toBe("60 B used of 200 B, 15 B reserved, 125 B available");
    expect(plan.available).toBe(125);
    expect(plan.writable).toBe(125);
  });
  it("only uses the authorized totals and does not fit the wrong breakdown to a new number", () => {
    const waiting = allocation(usage);
    expect(waiting.parts.map((p) => p.key)).toEqual(["saved", "reserved"]);
    const changed = allocation(usage, { ...totals, trash: 21 });
    expect(changed.stale).toBe(true);
    expect(changed.parts).toEqual(waiting.parts);
  });
  it("reflects the effective write ceiling and zero-byte limits separately from available storage", () => {
    const held = { ...usage, writesHeld: true };
    expect(allocation(held)).toMatchObject({ available: 125, writable: 5 });
    expect(allocation({ ...held, freeBytes: 70 })).toMatchObject({ available: 125, writable: 0, status: "held" });
    expect(allocation({ bytes: 0, quota: 0 })).toMatchObject({ available: 0, writable: 0, status: "full", used: 0 });
    expect(allocation({ ...usage, quota: 80 })).toMatchObject({ available: 5, status: "low" });
    expect(allocation({ ...usage, quota: 75 })).toMatchObject({ available: 0, status: "full", used: 100 });
  });
  it("represents small files without turning a single current file into an apparently full account", () => {
    const quota = 100 * 1024 ** 3;
    const value = allocation({ bytes: 20, quota }, { ...totals, current: 20, history: 0, trash: 0 });
    expect(value.parts[0]!.percent).toBeGreaterThan(0);
    expect(value.parts[0]!.percent).toBeLessThan(0.001);
    expect(value.available).toBe(quota - 20);
  });
});
