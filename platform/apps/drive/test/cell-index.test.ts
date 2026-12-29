import { describe, it, expect } from "vitest";
import { cellAt, CellIndex, cellBudget, type Block } from "../src/cell-index.js";

describe("packed worksheet coordinates", () => {
  it("keeps every legal address well below the D1 row ceiling, even for extreme sparse address values", () => {
    const index = new CellIndex();
    for (let i = 0; i < cellBudget; i++) {
      const a = i * 3 + 1;
      if (!index.add(a, a + 1, 1048575, 16383)) throw Error("Budget lost at " + i);
    }
    expect(index.add(cellBudget * 3 + 1, cellBudget * 3 + 1, 1, 1)).toBe(false);
    const rows = index.finish();
    expect(rows).toHaveLength(Math.ceil(cellBudget / 256));
    expect(JSON.stringify(rows).length).toBeLessThan(1_500_000);
    for (const i of [0, 1, 255, 256, 257, 15999, 16000, 16001, 89547, cellBudget - 1]) {
      const block = JSON.stringify(rows[Math.floor(i / 256)]);
      const n = i * 3 + 1;
      expect(cellAt(block, n)).toEqual([n, n + 1, 1048575, 16383]);
      expect(cellAt(block, n + 1)).toEqual([n, n + 1, 1048575, 16383]);
      expect(cellAt(block, n - 1)).toBeUndefined();
      expect(cellAt(block, n + 2)).toBeUndefined();
    }
  });
  it("returns no cell for padding, partial blocks, bad ordinals or malformed inputs", () => {
    const idx = new CellIndex();
    for (let i = 0; i < 256; i++) {
      const n = i < 125 ? i * 2 + 1 : i * 2 + 32768;
      idx.add(n, n + (i === 124 ? 16389 : 0), i, i * 2);
    }
    const row = idx.finish()[0] as Block;
    expect(cellAt(JSON.stringify(row), 16400)).toEqual([249, 16638, 124, 248]);
    expect(cellAt(JSON.stringify(row), 16639)).toBeUndefined();
    expect(cellAt(JSON.stringify(row), 33018)).toEqual([33018, 33018, 125, 250]);
    for (const s of [
      null,
      {},
      { ...row, to: row.to - 1 },
      { ...row, from: 0 },
      { ...row, cellsV1: row.cellsV1.slice(0, -8) },
      { ...row, cellsV1: "//" },
      [1, 2, -1, 0],
      [1, 2, 0, 16384],
      [1, 2, 1048576, 0],
      [1, 2, 1, "1"],
    ])
      expect(cellAt(JSON.stringify(s), 1)).toBeUndefined();
    expect(cellAt("not JSON", 1)).toBeUndefined();
    expect(cellAt("[1,2,0,4]", 1)).toEqual([1, 2, 0, 4]);
  });
});
