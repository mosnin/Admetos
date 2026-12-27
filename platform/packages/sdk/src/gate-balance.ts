// Private integer construction for a fresh batch. Vertices are anonymous within the batch.
// Missing classifications use one synthetic vertex on that side with no real load limit.
export interface UnitRow {
  row: number;
  org: number;
  cell: number;
  count: number;
}

export interface GateAssignment {
  /** Zero-based position in a fresh list of surviving identical gates. */
  readonly index: number;
  readonly total: number;
  /** Input row indices and the positive count assigned here. */
  readonly rows: readonly { readonly row: number; readonly count: number }[];
}

// Round a fractional circulation to integer flows within floor/ceil on every arc.
// Removing the lower bounds leaves unit optional arcs and integer imbalances.
// Dinic's level search uses an explicit path, including on long alternating chains.
function circulation() {
  const out: number[][] = [];
  const to: number[] = [], capacity: number[] = [], excess: number[] = [];
  function vertex() {
    out.push([]);
    return excess.push(0) - 1;
  }
  function edge(from: number, dest: number, size: number) {
    const id = to.length;
    to.push(dest, from);
    capacity.push(size, 0);
    out[from]!.push(id);
    out[dest]!.push(id + 1);
    return id;
  }
  function round(from: number, dest: number, floor: number, optional: boolean) {
    excess[from]! -= floor;
    excess[dest]! += floor;
    return optional ? edge(from, dest, 1) : -1;
  }
  function solve() {
    const start = vertex(), end = vertex();
    let needed = 0;
    for (let i = 0; i < start; i++) {
      const n = excess[i]!;
      if (n > 0) { edge(start, i, n); needed += n; }
      if (n < 0) edge(i, end, -n);
    }
    if (!needed) return;
    const depth = new Int32Array(out.length), next = new Int32Array(out.length);
    const queue = new Int32Array(out.length), path: number[] = [];
    while (needed) {
      depth.fill(-1);
      depth[start] = 0;
      next.fill(0);
      queue[0] = start;
      let filled = 1;
      for (let at = 0; at < filled; at++) {
        const from = queue[at]!;
        if (from === end) break;
        for (const id of out[from]!) {
          const dest = to[id]!;
          if (capacity[id] && depth[dest] === -1) {
            depth[dest] = depth[from]! + 1;
            queue[filled++] = dest;
          }
        }
      }
      if (depth[end] === -1) throw new Error("No integral gate assignment");
      let v = start;
      while (needed) {
        if (v === end) {
          // At least one internal unit edge lies on every augmenting path.
          for (const id of path) { capacity[id]! -= 1; capacity[id ^ 1]! += 1; }
          needed--;
          path.length = 0;
          v = start;
          continue;
        }
        const edges = out[v]!;
        let i = next[v]!;
        while (i < edges.length) {
          const id = edges[i]!;
          if (capacity[id] && depth[to[id]!] === depth[v]! + 1) break;
          i++;
        }
        next[v] = i;
        if (i < edges.length) {
          const id = edges[i]!;
          path.push(id);
          v = to[id]!;
        } else {
          if (!path.length) break;
          v = to[path.pop()! ^ 1]!;
          next[v]! += 1;
        }
      }
    }
  }
  return { vertex, round, solve, extra: (id: number) => id < 0 ? 0 : capacity[id ^ 1]! };
}

// Divide k copies into left and right. Keep every row, workspace, cell and the
// combined load within floor/ceil of its proportion. Repeating the operation
// preserves [floor(n / k), ceil(n / k)] per final copy for the original n.
function divide(rows: readonly UnitRow[], k: number, left: number): [UnitRow[], UnitRow[]] {
  const flow = circulation();
  const source = flow.vertex(), sink = flow.vertex();
  type Entry = { id: number; count: number };
  const orgs = new Map<number, Entry>(), cells = new Map<number, Entry>();
  function node(map: Map<number, Entry>, label: number, count: number) {
    let v = map.get(label);
    if (!v) { v = { id: flow.vertex(), count: 0 }; map.set(label, v); }
    v.count += count;
    return v.id;
  }
  function share(a: number, b: number, n: number) {
    // The full product n * left can exceed 2^53. Multiply only a remainder
    // below k (at most a million) and the exact quotient separately.
    const r = n % k;
    const part = r * left;
    const low = ((n - r) / k) * left + Math.floor(part / k);
    return { low, edge: flow.round(a, b, low, part % k !== 0) };
  }
  let total = 0;
  const pending = rows.map(({ org, cell, count }) => {
    total += count;
    return share(node(orgs, org, count), node(cells, cell, count), count);
  });
  for (const { id, count } of orgs.values()) share(source, id, count);
  for (const { id, count } of cells.values()) share(id, sink, count);
  share(sink, source, total);
  flow.solve();
  const a: UnitRow[] = [], b: UnitRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const { low, edge } = pending[i]!;
    const n = low + flow.extra(edge);
    if (n) a.push({ ...row, count: n });
    if (n < row.count) b.push({ ...row, count: row.count - n });
  }
  return [a, b];
}

function assignment(index: number, part: readonly UnitRow[]): GateAssignment {
  let sum = 0;
  const rows = part.map(({ row, count }) => {
    sum += count;
    return Object.freeze({ row, count });
  });
  return Object.freeze({ index, total: sum, rows: Object.freeze(rows) });
}

/** Return allocation views over anonymous counts, without retaining workspace ids. */
export function distribute(rows: readonly UnitRow[], copies: number) {
  function* nonempty(start: number, k: number, part: readonly UnitRow[]): IterableIterator<GateAssignment> {
    if (!part.length) return;
    if (k === 1) { yield assignment(start, part); return; }
    const left = Math.floor(k / 2);
    const [a, b] = divide(part, k, left);
    yield* nonempty(start, left, a);
    yield* nonempty(start + left, k - left, b);
  }

  return {
    gate(index: number): GateAssignment {
      if (!Number.isSafeInteger(index) || index < 0 || index >= copies) throw new RangeError("Unknown gate index");
      let start = 0, k = copies, part = rows;
      while (k > 1 && part.length) {
        const left = Math.floor(k / 2);
        const [a, b] = divide(part, k, left);
        if (index < start + left) { part = a; k = left; }
        else { part = b; start += left; k -= left; }
      }
      return assignment(index, part);
    },
    assignments: () => nonempty(0, copies, rows),
  };
}
