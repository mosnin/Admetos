import { decide, effectKeyFor, keys, turnWriter } from "./ledger.js";
import type { AlarmPort, EffectEntry, ResidentRecord, ResidentStore, TurnRecord } from "./ports.js";

/**
 * The Cloudflare adapter (ADR 0054): one Durable Object per org holds every
 * resident of that org. Model calls and service requests yield to other
 * work. Use a storage transaction for conditional changes and settlement.
 *
 * Keys: `r:<resident>`, `t:<turn>`, `e:<effect key>`, `a:<resident>` (the
 * resident's next alarm). The object's single alarm is the earliest `a:`.
 */
export function durableStore(storage: DurableObjectStorage): ResidentStore {
  return {
    async get(id) {
      return (await storage.get<ResidentRecord>(`r:${id}`)) ?? null;
    },
    async put(r, expected) {
      return storage.transaction(async tx => {
        const cur = await tx.get<ResidentRecord>(`r:${r.id}`);
        if ((cur?.version ?? null) !== expected) return false;
        await tx.put(`r:${r.id}`, r);
        return true;
      });
    },
    async list(org) {
      const all = await storage.list<ResidentRecord>({ prefix: "r:" });
      return [...all.values()].filter((r) => r.org === org);
    },
    async getTurn(id) {
      return (await storage.get<TurnRecord>(`t:${id}`)) ?? null;
    },
    ...turnWriter(change => storage.transaction(async tx => {
      const { resident, turn } = keys(change);
      const [record, saved] = await Promise.all([
        tx.get<ResidentRecord>(`r:${resident}`), tx.get<TurnRecord>(`t:${turn}`),
      ]);
      const key = effectKeyFor(change, saved);
      const entry = key ? await tx.get<EffectEntry>(`e:${key}`) : undefined;
      const writes = decide(change, record, saved, entry);
      if (!writes) return null;
      if (writes.resident) await tx.put(`r:${resident}`, writes.resident);
      if (writes.turn) await tx.put(`t:${turn}`, writes.turn);
      if (writes.effect) await tx.put(`e:${writes.effect.key}`, writes.effect);
      return writes;
    })),
    async turns(resident, limit) {
      const all = await storage.list<TurnRecord>({ prefix: "t:" });
      return [...all.values()].filter((t) => t.resident === resident).sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
    },
    async getEffect(key) {
      return (await storage.get<EffectEntry>(`e:${key}`)) ?? null;
    },
    async effects(turn) {
      const all = await storage.list<EffectEntry>({ prefix: "e:" });
      return [...all.values()].filter((e) => e.turn === turn).sort((a, b) => a.n - b.n);
    },
  };
}

/** Per-resident alarm times, folded into the object's one alarm. */
export function durableAlarms(storage: DurableObjectStorage): AlarmPort & { due(now: number): Promise<string[]> } {
  async function rearm() {
    const all = await storage.list<number>({ prefix: "a:" });
    const earliest = Math.min(...all.values());
    if (Number.isFinite(earliest)) await storage.setAlarm(earliest);
    else await storage.deleteAlarm();
  }
  return {
    async set(id, at) {
      if (at === null) await storage.delete(`a:${id}`);
      else await storage.put(`a:${id}`, at);
      await rearm();
    },
    async due(now) {
      const all = await storage.list<number>({ prefix: "a:" });
      return [...all.entries()].filter(([, t]) => t <= now).map(([k]) => k.slice(2));
    },
  };
}

/** Turns and effects older than this are pruned by the object's alarm; the bus keeps the record of what happened. */
export const TURN_RETENTION_MS = 30 * 24 * 3600 * 1000;

export async function pruneTurns(storage: DurableObjectStorage, now: number): Promise<number> {
  const turns = await storage.list<TurnRecord>({ prefix: "t:" });
  const old = [...turns.values()].filter((t) => t.endedAt !== undefined && now - t.endedAt > TURN_RETENTION_MS).map((t) => t.id);
  if (!old.length) return 0;
  const gone = new Set(old);
  const effects = await storage.list<EffectEntry>({ prefix: "e:" });
  const keys = [...old.map((id) => `t:${id}`), ...[...effects.values()].filter((e) => gone.has(e.turn)).map((e) => `e:${e.key}`)];
  for (let i = 0; i < keys.length; i += 128) await storage.delete(keys.slice(i, i + 128));
  return old.length;
}
