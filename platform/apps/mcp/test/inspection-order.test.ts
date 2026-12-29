import { expect, it } from "vitest";
import { earlyListingHints } from "../src/catalog.js";

// A name denotes one client request. "Start" is admission to early
// resolution. "Finish" is arrival at a reusable product listing (possibly
// still loading). All use the same authorized identity, reviewed static
// service and selection. No expiry, eviction, failure or authority drift.
// Once warm, further event order no longer affects the signing count.
it("checks every ordered start and finish through eight overlapping inspections", () => {
  const observations = [];
  for (let size = 1, factorial = 1, orders = 1; size <= 8; size++) {
    factorial *= size;
    orders *= 2 * size - 1;
    const begin = earlyListingHints(() => 1);
    const reads = ["drive_list_files", "drive_search_files"];
    const before = Array<number>(size).fill(0);
    const after = [0, 0];
    // Number the clients by arrival, multiply by the number of labelings
    // at the end. The low bit is the client that arrived first. Keep the
    // early marker through each cold prefix, releasing it on backtracking.
    function walk(accepted: number, pending: number, cold: number, issued: number) {
      if (accepted === size && !pending) {
        before[cold - 1]!++;
        after[issued - 1]!++;
        return;
      }
      if (accepted < size) {
        const mark = !cold && begin("actor", accepted % 2 ? reads.slice().reverse() : reads, 100);
        if (!cold && !!mark !== (accepted === 0)) throw Error("Unexpected speculative admission");
        walk(accepted + 1, pending | (1 << accepted), cold, issued + Number(!!mark));
        if (mark) mark();
      }
      for (let bits = pending; bits; bits &= bits - 1) {
        const done = bits & -bits;
        // If someone else reaches the product first they perform a
        // normal exchange. They cannot use the earlier caller's grant.
        walk(accepted, pending ^ done, cold || accepted, issued + Number(!cold && done !== 1));
      }
    }
    walk(0, 0, 0, 0);
    expect(before.reduce((a, b) => a + b)).toBe(orders);
    expect(after[0]! + after[1]!).toBe(orders);
    expect(after[0]!).toBeGreaterThan(0);
    if (size > 1) expect(after[1]!).toBeGreaterThan(0);
    const labeled = (count: number) => factorial * count;
    observations.push({ size, schedules: labeled(orders), baseline: before.map(labeled), scheduled: after.map(labeled) });
  }
  if (process.env.MCP_EVIDENCE) console.log("MCP_BURST_MODEL " + JSON.stringify(observations));
}, 30_000);
