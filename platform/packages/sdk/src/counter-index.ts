/** Internal deadline queue for TokenBuckets. A key has one heap position even after many updates. */
export interface Clock {
  /** Ceiling of the theoretical arrival time in integer milliseconds. */
  ready: number;
  /** The exact arrival time is ready - spare / rate. 0 <= spare < rate. */
  spare: number;
  rate: number;
}
/** Compare unreduced fractions exactly. Each product stays below 10^12. */
export function earlier(a: Clock, b: Clock): boolean {
  return a.ready !== b.ready ? a.ready < b.ready : a.spare * b.rate > b.spare * a.rate;
}

interface Entry extends Clock {
  key: string;
  index: number;
}

/**
 * Key lookup and a binary heap on ready. Inspecting the first r entries of
 * the heap needs at most r+1 frontier positions. Entries are updated in place.
 */
export class CounterIndex {
  private readonly keys = new Map<string, Entry>();
  private readonly heap: Entry[] = [];

  get size(): number {
    return this.heap.length;
  }
  get(key: string): Clock | undefined {
    return this.keys.get(key);
  }

  private put(i: number, entry: Entry): void {
    this.heap[i] = entry;
    entry.index = i;
  }

  private raise(i: number, entry: Entry): void {
    while (i > 0) {
      const p = Math.floor((i - 1) / 2);
      const parent = this.heap[p]!;
      if (!earlier(entry, parent)) break;
      this.put(i, parent);
      i = p;
    }
    this.put(i, entry);
  }

  private lower(i: number, entry: Entry): void {
    for (;;) {
      let child = i * 2 + 1;
      if (child >= this.size) break;
      if (child + 1 < this.size && earlier(this.heap[child + 1]!, this.heap[child]!)) child++;
      if (!earlier(this.heap[child]!, entry)) break;
      this.put(i, this.heap[child]!);
      i = child;
    }
    this.put(i, entry);
  }

  advance(key: string, value: Clock): void {
    const entry = this.keys.get(key);
    if (entry) {
      // An accepted request only pushes this deadline forward.
      entry.ready = value.ready;
      entry.spare = value.spare;
      entry.rate = value.rate;
      this.lower(entry.index, entry);
    } else {
      const added = { key, index: this.size, ready: value.ready, spare: value.spare, rate: value.rate };
      this.keys.set(key, added);
      this.raise(this.size, added);
    }
  }

  /**
   * Find the earliest count deadlines outside keep without changing any
   * counter. count + number of present protected keys <= batch width.
   */
  firstOutside(keep: ReadonlyMap<string, Clock>, count: number): Entry[] {
    const found: Entry[] = [];
    const frontier = [0];
    while (found.length < count) {
      let first = 0;
      for (let i = 1; i < frontier.length; i++) {
        if (earlier(this.heap[frontier[i]!]!, this.heap[frontier[first]!]!)) first = i;
      }
      const index = frontier[first]!;
      frontier[first] = frontier[frontier.length - 1]!;
      frontier.pop();
      const entry = this.heap[index]!;
      if (!keep.has(entry.key)) found.push(entry);
      const left = index * 2 + 1;
      if (left < this.size) frontier.push(left);
      if (left + 1 < this.size) frontier.push(left + 1);
    }
    return found;
  }

  forget(entry: Entry): void {
    this.keys.delete(entry.key);
    const last = this.heap.pop()!;
    if (entry === last) return;
    if (earlier(last, entry)) this.raise(entry.index, last);
    else this.lower(entry.index, last);
  }

  expire(now: number, limit = this.size): void {
    while (limit-- > 0 && this.size && this.heap[0]!.ready <= now) this.forget(this.heap[0]!);
  }
}
