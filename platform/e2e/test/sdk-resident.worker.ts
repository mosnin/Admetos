// Private local test for overlapping hosts and a durable turn boundary.
import { DurableObject } from "cloudflare:workers";
import { ResidentSpec, RESIDENT_EVENT_TYPES } from "@admetos/contracts";
import { durableStore } from "../../packages/residents/src/durable.js";
import { ResidentHost } from "../../packages/residents/src/host.js";
import type { EffectEntry, ResidentRecord, ResidentStore, TurnRecord } from "../../packages/residents/src/ports.js";

interface Env { LEDGER: DurableObjectNamespace }
const id = "res_" + "a".repeat(26), turnId = "trn_" + "b".repeat(26);
const other = "res_" + "e".repeat(26), org = "org_example1";
const key = "eff_" + "c".repeat(32), now = Date.UTC(2026, 11, 27, 12, 0);
const person = "usr_example1";
const record: ResidentRecord = {
  id, org, state: "active", epoch: 1, version: 1, specHash: "reviewed", createdBy: person,
  spec: ResidentSpec.parse({
    name: "Reader", instructions: "Read a status", owner: { kind: "person", sub: person },
    model: { via: "admetos", model: "offline/analyst" }, wakes: [],
  }),
  createdAt: now, updatedAt: now, memory: "", day: "2026-12-27", month: "2026-12",
  turnsToday: 2, microsToday: 10, microsMonth: 40, recent: [], recentStarts: [], holdSeq: 0,
  pending: [], seen: [],
};
const turn: TurnRecord = {
  resident: id, org, id: turnId, state: "running", wake: "summons", wakeKey: "call", steps: 1,
  toolCalls: 0, micros: 17, startedAt: now, traceId: "1".repeat(32), epoch: 1, specHash: record.specHash, holdId: "fixture",
};
const marker: EffectEntry = { key, resident: id, turn: turnId, n: 0, tool: "jobdesk_status", state: "sending", at: now };

function observe(storage: DurableObjectStorage) {
  const counts = { transactions: 0, reads: 0, writes: 0, lists: 0 };
  function wrap<T extends DurableObjectStorage | DurableObjectTransaction>(target: T): T {
    return new Proxy(target, {
      get(object, property) {
        if (property === "transaction") return (fn: (tx: DurableObjectTransaction) => Promise<unknown>) => {
          counts.transactions++;
          return storage.transaction(tx => fn(wrap(tx)));
        };
        const fn = Reflect.get(object, property);
        if (typeof fn !== "function") return fn;
        return (...args: unknown[]) => {
          if (property === "get") counts.reads += Array.isArray(args[0]) ? args[0].length : 1;
          if (property === "put") counts.writes++;
          if (property === "list") counts.lists++;
          return Reflect.apply(fn, object, args);
        };
      },
    });
  }
  return { counts, store: durableStore(wrap(storage)) };
}

function host(store: ResidentStore, calls: { releases: number; ended: number }) {
  const unused = async (): Promise<never> => { throw Error("Unexpected service request"); };
  return new ResidentHost({
    store, gateway: { listTools: unused, call: unused }, model: { complete: unused },
    principals: { provision: unused, token: unused }, prices: {}, clock: () => now + 11 * 60_000,
    alarms: { set: unused }, floor: { request: unused, release: unused, human: unused },
    wallet: { hold: unused, capture: unused, release: async () => { calls.releases++; } },
    bus: { async publish(_org, events) {
      calls.ended += events.filter(e => e.type === RESIDENT_EVENT_TYPES.turnFailed).length;
    } },
  });
}

export class ResidentLedger extends DurableObject<Env> {
  override async fetch(request: Request) {
    const url = new URL(request.url);
    const { counts, store } = observe(this.ctx.storage);
    const copies = Array.from({ length: 8 });
    if (url.pathname === "/stage") {
      const pairs = Number(url.searchParams.get("pairs"));
      if (![0, 64, 2048].includes(pairs)) return new Response(null, { status: 400 });
      for (let offset = 0; offset < pairs; offset += 32) {
        const block: Record<string, EffectEntry | TurnRecord> = {};
        for (let k = offset; k < offset + 32; k++) {
          const history = "trn_" + String(k).padStart(26, "0");
          const prior = "eff_" + k.toString(16).padStart(32, "0");
          block["t:" + history] = { ...turn, id: history, state: "completed", endedAt: now };
          block["e:" + prior] = { ...marker, key: prior, turn: history, state: "done" };
        }
        await this.ctx.storage.put(block);
      }
      await store.put(record, null);
      await store.put({ ...record, id: other }, null);
      const next = { ...record, running: { turn: turnId, startedAt: now }, version: 2 };
      const starts = await Promise.all(copies.map(() => store.claimTurn(next, 1, turn)));
      const sends = await Promise.all(copies.map(() => store.casEffect(marker, null, 1)));
      const overlap = await store.casEffect({ ...marker, key: "eff_" + "f".repeat(32) }, null, 2);
      return Response.json({ starts: starts.filter(Boolean).length, sends: sends.filter(Boolean).length, overlap });
    }
    if (url.pathname === "/end") {
      const calls = { releases: 0, ended: 0 };
      const winners = await Promise.all((url.searchParams.has("race") ? copies : [0]).map(() => host(store, calls).recover(id)));
      return Response.json({ ...calls, winners: winners.filter(Boolean).length, counts });
    }
    if (url.pathname === "/delayed") {
      const writes = await Promise.all([
        store.casEffect({ ...marker, state: "done", result: "late" }, "sending"),
        store.putTurn({ ...turn, steps: 2, micros: 34 }),
        store.settleTurn(turn, "completed", now + 12 * 60_000, false),
        store.casEffect({ ...marker, key: "eff_" + "d".repeat(32) }, null, 2),
      ]);
      const current = await store.get(id), saved = await store.getTurn(turnId);
      return Response.json({
        accepted: writes.filter(Boolean).length, turn: saved?.state, effect: (await store.getEffect(key))?.state,
        steps: saved?.steps, tools: saved?.toolCalls, sending: saved?.sending ?? null, running: current?.running ?? null,
        cost: current?.microsToday, month: current?.microsMonth, turns: current?.turnsToday, recent: current?.recent,
        other: (await store.get(other))?.microsToday,
      });
    }
    return new Response(null, { status: 404 });
  }
}

export default {
  fetch(req: Request, env: Env) {
    return env.LEDGER.getByName(new URL(req.url).searchParams.get("owner")!).fetch(req);
  },
};
