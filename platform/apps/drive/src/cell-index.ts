// A document can contain far more worksheet values than a single D1 row
// can fit as JSON tuples. Give each small group a searchable inclusive range.
// SQLite can return just the group containing a hit. The cell stream contains
// no values or formulas. Older readers ignore objects rather than mistaking a
// group for a single address, and old four-number tuples are still accepted.
export type Cell = [from: number, to: number, row: number, column: number];
export type Block = { from: number; to: number; cellsV1: string };
const blockSize = 256;
const rowMax = 1048576;
const columnMax = 16384;
export const cellBudget = 150000;

function pack(batch: Cell[]): Block {
  const from = batch[0]![0];
  let previous = from - 1;
  const bytes: number[] = [];
  const add = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 0 || n >= 1 << 21) throw Error("Invalid worksheet position");
    while (n > 127) {
      bytes.push(128 | (n & 127));
      n >>>= 7;
    }
    bytes.push(n);
  };
  for (const [a, b, r, c] of batch) {
    // Gap, length minus one and the exact zero-based row and column.
    add(a - previous - 1);
    add(b - a);
    add(r);
    add(c);
    previous = b;
  }
  return { from, to: previous, cellsV1: btoa(String.fromCharCode(...bytes)) };
}

export class CellIndex {
  private batch: Cell[] = [];
  private groups: Block[] = [];
  private count = 0;
  add(from: number, to: number, row: number, column: number) {
    if (this.count >= cellBudget || !inside(row, column)) return false;
    this.count++;
    this.batch.push([from, to, row, column]);
    if (this.batch.length === blockSize) {
      this.groups.push(pack(this.batch));
      this.batch = [];
    }
    return true;
  }
  finish(): (Cell | Block)[] {
    if (!this.groups.length) return this.batch;
    if (this.batch.length) {
      this.groups.push(pack(this.batch));
      this.batch = [];
    }
    return this.groups;
  }
}

const inside = (row: number, column: number) =>
  Number.isSafeInteger(row) && Number.isSafeInteger(column) && row >= 0 && row < rowMax && column >= 0 && column < columnMax;

/** Never substitute a neighbouring cell for separators, corrupt blocks,
 * positions outside the text budget, or sheet names. */
export function cellAt(value: string, at: number): Cell | undefined {
  if (!Number.isSafeInteger(at) || at < 1 || value.length > 4608) return;
  try {
    const data = JSON.parse(value) as Cell | Block;
    if (Array.isArray(data)) {
      if (data.length === 4 && inside(data[2], data[3]) && at >= data[0] && at <= data[1]) return data;
      return;
    }
    if (
      !Number.isSafeInteger(data.from) ||
      !Number.isSafeInteger(data.to) ||
      data.from < 1 ||
      at < data.from ||
      at > data.to ||
      typeof data.cellsV1 !== "string"
    )
      return;
    const bytes = atob(data.cellsV1);
    let head = 0,
      previous = data.from - 1;
    function take() {
      let n = 0;
      for (let shift = 0; shift < 21 && head < bytes.length; shift += 7) {
        const b = bytes.charCodeAt(head++);
        n |= (b & 127) << shift;
        if (b < 128) return n;
      }
      throw Error("Invalid worksheet block");
    }
    let result: Cell | undefined;
    for (let i = 0; head < bytes.length; i++) {
      if (i >= blockSize) return;
      const start = previous + take() + 1,
        end = start + take(),
        row = take(),
        column = take();
      if ((!i && start !== data.from) || end > data.to || !inside(row, column)) return;
      if (at >= start && at <= end) result = [start, end, row, column];
      previous = end;
    }
    if (previous === data.to) return result;
  } catch {
    // A damaged derived index must not prevent opening the worksheet.
  }
}
