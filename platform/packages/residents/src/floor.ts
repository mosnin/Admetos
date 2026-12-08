import type { FloorAnswer, FloorPort } from "./ports.js";

/**
 * Turn-taking for residents in a shared thread (ADR 0054), adapted from
 * Podium's floor manager (`packages/floor`, docs/FLOOR_CONTROL.md): the same
 * three rules, reduced to what a text thread needs.
 *
 * 1. A person always wins. While a person spoke in the last `humanGraceMs`,
 *    no agent is granted the floor.
 * 2. One agent holds the floor at a time, for at most `leaseMs`. A lease that
 *    is not released lapses, so a crashed host cannot hold a thread.
 * 3. Agents answering agents stop after `maxChain` turns in a row until a
 *    person speaks again: two residents can never talk to each other forever.
 */
export interface FloorOptions {
  leaseMs?: number;
  humanGraceMs?: number;
  maxChain?: number;
}

export const DEFAULT_FLOOR = { leaseMs: 120_000, humanGraceMs: 8_000, maxChain: 3 } as const;

interface ThreadFloor {
  holder?: string;
  until: number;
  humanAt: number;
  chain: number;
  last?: string;
}

/** A floor kept in memory: one per host process, or per Durable Object that owns the thread. */
export function memoryFloor(opts: FloorOptions = {}): FloorPort & { state(thread: string): Readonly<ThreadFloor> | undefined } {
  const o = { ...DEFAULT_FLOOR, ...opts };
  const threads = new Map<string, ThreadFloor>();
  const get = (t: string) => {
    let f = threads.get(t);
    if (!f) threads.set(t, (f = { until: 0, humanAt: -Infinity, chain: 0 }));
    return f;
  };
  return {
    async request(thread, who, now): Promise<FloorAnswer> {
      const f = get(thread);
      if (now - f.humanAt < o.humanGraceMs) return { granted: false, reason: "human_speaking" };
      if (f.holder && f.holder !== who && f.until > now) return { granted: false, reason: "held" };
      // The same agent taking a second turn in a row is still a chain: it is answering itself.
      if (f.chain >= o.maxChain) return { granted: false, reason: "chain" };
      f.holder = who;
      f.until = now + o.leaseMs;
      f.chain += 1;
      f.last = who;
      return { granted: true, until: f.until };
    },
    async release(thread, who) {
      const f = threads.get(thread);
      if (f && f.holder === who) {
        delete f.holder;
        f.until = 0;
      }
    },
    async human(thread, now) {
      const f = get(thread);
      f.humanAt = now;
      f.chain = 0;
      delete f.holder;
      f.until = 0;
    },
    state: (t) => threads.get(t),
  };
}
