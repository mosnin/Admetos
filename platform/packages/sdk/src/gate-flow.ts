// Private bounded circulation shared by fresh and mixed gate assignments.
// Edges have nonnegative integer capacities. Vertex balances may have either sign.
// One reverse edge per forward edge records how much can be given back.
export function circulation() {
  const out: number[][] = [];
  const to: number[] = [], capacity: number[] = [], balance: number[] = [];
  function vertex() {
    out.push([]);
    return balance.push(0) - 1;
  }
  function edge(from: number, dest: number, size: number) {
    const id = to.length;
    to.push(dest, from);
    capacity.push(size, 0);
    out[from]!.push(id);
    out[dest]!.push(id + 1);
    return id;
  }
  function bound(from: number, dest: number, lower: number, upper: number) {
    balance[from]! -= lower;
    balance[dest]! += lower;
    return upper > lower ? edge(from, dest, upper - lower) : -1;
  }

  // Dinic's layered search with an explicit path. Long alternating chains
  // must not exhaust the JS stack. Send a bottleneck at once, even for 10^15.
  function send(start: number, end: number, limit: number) {
    const depth = new Int32Array(out.length), next = new Int32Array(out.length);
    const queue = new Int32Array(out.length), path: number[] = [];
    let sent = 0;
    while (sent < limit) {
      depth.fill(-1);
      next.fill(0);
      queue[0] = start;
      depth[start] = 0;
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
      if (depth[end] === -1) break;
      let v = start;
      while (sent < limit) {
        if (v === end) {
          let n = limit - sent;
          for (const id of path) n = Math.min(n, capacity[id]!);
          for (const id of path) {
            capacity[id]! -= n;
            capacity[id ^ 1]! += n;
          }
          sent += n;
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
    return { sent, depth };
  }

  // A failed solve leaves the reachable side of a cut. Across its boundary
  // the required incoming lower bounds exceed all outgoing upper bounds.
  function solve(): Int32Array | undefined {
    const start = vertex(), end = vertex();
    let needed = 0;
    for (let i = 0; i < start; i++) {
      const n = balance[i]!;
      if (n > 0) { edge(start, i, n); needed += n; }
      if (n < 0) edge(i, end, -n);
    }
    if (!needed) return;
    const { sent, depth } = send(start, end, needed);
    return sent === needed ? undefined : depth;
  }
  const extra = (id: number) => id < 0 ? 0 : capacity[id ^ 1]!;

  // Consume the solved network to find the feasible interval on the closing
  // arc. The saturated auxiliary source and sink cannot relay more flow.
  function interval(id: number, low: number, high: number) {
    if (id < 0) return [low, low] as const;
    const tail = to[id ^ 1]!, head = to[id]!, initial = extra(id);
    capacity[id] = capacity[id ^ 1] = 0;
    const min = low + initial - send(tail, head, initial).sent;
    return [min, min + send(head, tail, high - min).sent] as const;
  }
  return { vertex, bound, solve, extra, interval };
}
