/** Independent packing oracle for the six-name protocol. Assign actual
 * reads to the first request, recurse on all unassigned counts. Only
 * permutable app labels are collapsed. No assumption about components,
 * divisibility of individual apps, or contiguity within a request. */
export function assignmentOracle() {
  const memo = new Map<string, number>();
  function cost(sizes: number[]): number {
    const sorted = sizes.filter(n => n > 0).sort((a, b) => b - a);
    const key = sorted.join(",");
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    const total = sorted.reduce((a, b) => a + b, 0);
    if (total <= 6) return sorted.length;
    const free = Math.ceil(total / 6) * 6 - total;
    // Every request holds at most six reads of any one app. Every
    // prefix fixes an independently valid lower bound on final cost.
    const lower = sorted.reduce((a, b) => a + Math.ceil(b / 6), 0);
    const remaining = [...sorted];
    let best = Infinity;
    function fill(i: number, space: number, apps: number, previous: number, bound: number) {
      if (bound >= best) return;
      if (!space || i === sorted.length) {
        // More unused slots would force an extra host call.
        if (space <= free) best = Math.min(best, apps + cost(remaining));
        return;
      }
      const n = sorted[i]!;
      const limit = Math.min(n, space, n === sorted[i - 1] ? previous : 6);
      // Some request contains the largest app. Give that request
      // first position and order equal-size apps by amount taken.
      for (let take = limit; take >= (i ? 0 : 1) && bound < best; take--) {
        remaining[i] = n - take;
        const used = Number(take !== 0);
        fill(i + 1, space - take, apps + used, take,
          bound + used + Math.ceil((n - take) / 6) - Math.ceil(n / 6));
      }
      remaining[i] = n;
    }
    fill(0, 6, 0, 0, lower);
    memo.set(key, best);
    return best;
  }
  return cost;
}

/** Every nonempty multiset of at most 12 app sizes in [1,5]. */
export function* remainders(prefix: number[] = []): Generator<number[]> {
  if (prefix.length) yield prefix;
  if (prefix.length < 12) {
    for (let i = prefix.at(-1) ?? 1; i <= 5; i++) yield* remainders([...prefix, i]);
  }
}

export const namesFor = (sizes: readonly number[]) => sizes.flatMap((size, i) =>
  Array.from({ length: size }, (_, j) => "app" + i + "_read." + j));

export function listings(groups: readonly { reads: readonly string[] }[]) {
  return groups.reduce((total, group) => total + new Set(group.reads.map(name => name.split("_")[0])).size, 0);
}
