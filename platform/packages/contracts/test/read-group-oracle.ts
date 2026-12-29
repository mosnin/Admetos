/** Independent first-request recurrence. No product reduction, assumptions
 * about shape, number of calls or optimization over same-product triples.
 * Use two base-100 digits per count to bound memory for the full check. */
export const score = (requests: number, listings: number, mixed: number) => requests * 10_000 + listings * 100 + mixed;

function covers(a: number, b: number) {
  return Math.floor(a / 10_000) <= Math.floor(b / 10_000) && Math.floor(a / 100) % 100 <= Math.floor(b / 100) % 100 &&
    a % 100 <= b % 100;
}

/** Dense index of the exact descending tuple. Count prefixes before
 * each choice of largest remaining part, including the empty suffix.
 * The released solver can visit >4.6M states. Intern equal result arrays
 * to avoid a separate array, key string and map entry at every state. */
function stateIndex() {
  const stride = 65 * 65;
  const table = new Uint32Array(13 * stride).fill(1);
  for (let slots = 1; slots <= 12; slots++) {
    for (let total = 0; total <= 64; total++) {
      const offset = slots * stride + total * 65;
      for (let first = 1; first <= 64; first++) {
        const suffix = offset - stride - 64 * first;
        table[offset + first] = table[offset + first - 1]! + (first <= total ? table[suffix]! : 0);
      }
    }
  }
  const states = table.at(-1)!;
  const ids = new Uint32Array(states);
  const shared = new Map<string, number>();
  const values: number[][] = [[]];
  return {
    states,
    key(sizes: number[]) {
      let at = 12 * stride + 64 * 65, rank = 0;
      for (const size of sizes) {
        rank += table[at + size - 1]!;
        at -= stride + size * 65;
      }
      return rank;
    },
    get(key: number) { return ids[key] === 0 ? undefined : values[ids[key]!]; },
    put(key: number, result: number[]) {
      const k = result.join(",");
      let id = shared.get(k);
      if (!id) { id = values.push(result) - 1; shared.set(k, id); }
      ids[key] = id;
    },
  };
}

export function groupOracle(fixedRequests = false) {
  const memo = stateIndex();
  if (memo.states !== 4_636_059) throw Error("Unexpected number of assignment states");
  const empty = [0];
  function visit(sizes: number[]): number[] {
    if (!sizes.length) return empty;
    const key = memo.key(sizes);
    const known = memo.get(key);
    if (known) return known;
    const best: number[] = [];
    function use(products: number, ...members: number[]) {
      const remaining = sizes.slice();
      for (const i of members) remaining[i]!--;
      // At most three decrements in a descending list.
      for (let i = remaining.length - 2; i >= 0; i--) {
        const n = remaining[i]!;
        let j = i;
        while (j + 1 < remaining.length && remaining[j + 1]! > n) {
          remaining[j] = remaining[j + 1]!;
          j++;
        }
        remaining[j] = n;
      }
      while (remaining.at(-1) === 0) remaining.pop();
      const change = score(1, products, Number(products > 1));
      for (const tail of visit(remaining)) {
        const candidate = change + tail;
        let accepted = true;
        for (let i = best.length - 1; i >= 0; i--) {
          if (fixedRequests && Math.floor(best[i]! / 10_000) !== Math.floor(candidate / 10_000)) continue;
          if (covers(best[i]!, candidate)) { accepted = false; break; }
          if (covers(candidate, best[i]!)) best.splice(i, 1);
        }
        if (accepted) best.push(candidate);
      }
    }
    // Every partition has a request containing product zero. Equal
    // remaining sizes are interchangeable within each of these roles.
    if (sizes[0]! >= 2) use(1, 0, 0);
    if (sizes[0]! >= 3) use(1, 0, 0, 0);
    for (let i = 1; i < sizes.length; i++) {
      if (i > 1 && sizes[i] === sizes[i - 1]) continue;
      use(2, 0, i);
      if (sizes[0]! >= 2) use(2, 0, 0, i);
      if (sizes[i]! >= 2) use(2, 0, i, i);
      for (let j = i + 1; j < sizes.length; j++) {
        if (j > i + 1 && sizes[j] === sizes[j - 1]) continue;
        use(3, 0, i, j);
      }
    }
    best.sort((a, b) => a - b);
    memo.put(key, best);
    return best;
  }
  return (sizes: number[]) => visit([...sizes].sort((a, b) => b - a));
}
