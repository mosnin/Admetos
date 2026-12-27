import { describe, expect, it } from "vitest";
import { admitsCommandOrder, verifyMcpCommandOrder, type McpCommandSample } from "../src/mcp-command-order.js";

type Row = McpCommandSample;
const pairs = [
  ...(["absent", "pending0", "pending1", "done0", "done1"] as const).map(result => ({ action: "read", result } as const)),
  ...(["claim0", "claim1"] as const).flatMap(action =>
    (["start", "submitted", "complete", "conflict"] as const).map(result => ({ action, result }))),
  ...(["finish0", "finish1"] as const).flatMap(action =>
    (["recorded", "refused"] as const).map(result => ({ action, result }))),
];
function permutations(a: number[]): number[][] {
  if (!a.length) return [[]];
  return a.flatMap(h => permutations(a.filter(x => x !== h)).map(rest => [h, ...rest]));
}
const orders = permutations([0, 1, 2]);
const intervals = permutations([0, 1, 2, 3, 4, 5]).filter(([a, b, c, d, e, f]) =>
  a! < b! && c! < d! && e! < f! && a! < c! && c! < e!);

// Brute-force oracle independent of the memoized checker. Replay each
// total order on one mutable record and compare the replies afterwards.
function replay(rows: Row[], order: number[]) {
  let claimed: number | undefined;
  let complete = false;
  const replies: string[] = [];
  for (const i of order) {
    const r = rows[i]!;
    for (const j of order) if (rows[j]!.end < r.begin && replies[j] === undefined) return false;
    const input = Number(r.action.slice(-1));
    if (r.action === "read") {
      replies[i] = claimed === undefined ? "absent" : (complete ? "done" : "pending") + claimed;
    } else if (r.action.startsWith("claim")) {
      if (claimed === undefined) { claimed = input; replies[i] = "start"; }
      else if (claimed !== input) replies[i] = "conflict";
      else replies[i] = complete ? "complete" : "submitted";
    } else {
      if (claimed === input && !complete) { complete = true; replies[i] = "recorded"; }
      else replies[i] = "refused";
    }
  }
  return replies.every((answer, i) => answer === rows[i]!.result);
}

describe("the mixed command history check", () => {
  it("agrees with brute force for all three-call histories with two inputs", () => {
    expect(intervals).toHaveLength(15);
    expect(pairs).toHaveLength(17);
    const bits = Buffer.alloc(Math.ceil(intervals.length * pairs.length ** 3 / 8));
    let count = 0, accepted = 0;
    for (const endpoints of intervals) for (const x of pairs) for (const y of pairs) for (const z of pairs) {
      const rows = [x, y, z].map((item, i) => ({ ...item, begin: endpoints[2 * i]!, end: endpoints[2 * i + 1]! }));
      const expected = orders.some(order => replay(rows, order));
      const actual = admitsCommandOrder(rows);
      if (actual !== expected) throw Error("Disagreement on " + JSON.stringify(rows));
      if (actual) {
        bits[count >> 3] = bits[count >> 3]! | (1 << (count & 7));
        accepted++;
      }
      count++;
    }
    expect(count).toBe(73_695);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_ORDER_GRID " + JSON.stringify({
      intervals, pairs, count, accepted, bitOrder: "lsb0", values: bits.toString("base64"),
    }));
  }, 30_000);
  it("allows an overlapping read and refuses it after an acknowledged change", () => {
    const history: Row[] = [
      { begin: 0, end: 1, action: "claim0", result: "start" },
      { begin: 2, end: 4, action: "finish0", result: "recorded" },
      { begin: 3, end: 5, action: "read", result: "pending0" },
    ];
    expect(admitsCommandOrder(history)).toBe(true);
    expect(admitsCommandOrder([...history].reverse())).toBe(true);
    history[1]!.end = 3;
    history[2]!.begin = 4;
    expect(admitsCommandOrder(history)).toBe(false);
    history[2]!.result = "done1";
    expect(admitsCommandOrder(history)).toBe(false);
    history[2]!.result = "done0";
    expect(admitsCommandOrder(history)).toBe(true);
    history[0]!.end = 2;
    expect(admitsCommandOrder(history)).toBe(false);
    expect(admitsCommandOrder([])).toBe(false);
    expect(admitsCommandOrder(Array(15).fill(history[0]))).toBe(false);
  });
  it("does not return driver data on malformed or unavailable acknowledgements", async () => {
    const report = await verifyMcpCommandOrder({ open: () => ({
      async reserve() { throw Error("private"); },
      async complete() { throw Error("private"); },
      async observe(operation) { return { operation, state: "absent" }; },
    }) });
    expect(report).toEqual({ ok: false, format: "admetos.mcp-command-order/v1", approved: false });
  });
});
