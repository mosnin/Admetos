import { decide, effectKeyFor, keys, turnWriter } from "./ledger.js";
import type { AlarmPort, EffectEntry, ResidentRecord, ResidentStore, TurnRecord } from "./ports.js";

const clone = <T>(v: T): T => structuredClone(v);

/** The local adapter: everything in maps. For tests and for running the host on one machine. */
export function memoryStore(): ResidentStore & { crashAfterSending?: boolean } {
  const residents = new Map<string, ResidentRecord>();
  const turns = new Map<string, TurnRecord>();
  const effects = new Map<string, EffectEntry>();
  return {
    async get(id) {
      const r = residents.get(id);
      return r ? clone(r) : null;
    },
    async put(r, expected) {
      const cur = residents.get(r.id);
      if ((cur?.version ?? null) !== expected) return false;
      residents.set(r.id, clone(r));
      return true;
    },
    async list(org) {
      return [...residents.values()].filter((r) => r.org === org).map(clone).sort((a, b) => a.id.localeCompare(b.id));
    },
    async getTurn(id) {
      const t = turns.get(id);
      return t ? clone(t) : null;
    },
    ...turnWriter(async change => {
      const { resident, turn } = keys(change);
      const saved = turns.get(turn);
      const key = effectKeyFor(change, saved);
      const writes = decide(change, residents.get(resident), saved, key ? effects.get(key) : undefined);
      if (!writes) return null;
      // Copy before changing any of the maps. No yield in the transaction.
      const copy = clone(writes);
      if (copy.resident) residents.set(resident, copy.resident);
      if (copy.turn) turns.set(turn, copy.turn);
      if (copy.effect) effects.set(copy.effect.key, copy.effect);
      return clone(copy);
    }),
    async turns(resident, limit) {
      return [...turns.values()].filter((t) => t.resident === resident).sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id)).slice(0, limit).map(clone);
    },
    async getEffect(key) {
      const e = effects.get(key);
      return e ? clone(e) : null;
    },
    async effects(turn) {
      return [...effects.values()].filter((e) => e.turn === turn).sort((a, b) => a.n - b.n).map(clone);
    },
  };
}

/** Alarms held in a map; a test fires them by advancing its clock. */
export function memoryAlarms(): AlarmPort & { due(now: number): string[]; at(id: string): number | undefined } {
  const at = new Map<string, number>();
  return {
    async set(id, when) {
      if (when === null) at.delete(id);
      else at.set(id, when);
    },
    due: (now) => [...at.entries()].filter(([, t]) => t <= now).map(([id]) => id).sort(),
    at: (id) => at.get(id),
  };
}
