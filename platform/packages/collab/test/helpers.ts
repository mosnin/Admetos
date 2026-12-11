import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { memoryProvider } from "@admetos/sdk/realtime";
import { CollabServer, type EventSink } from "../src/server.js";
import { memoryStore, type CollabStore } from "../src/store.js";
import type { EventEnvelope } from "@admetos/contracts";
import type { Principal } from "../src/rooms.js";

export const ORG = "org_acme";
export const ada: Principal = { orgId: ORG, id: "usr_ada", kind: "person", role: "member", name: "Ada", teams: ["tm_design"] };
export const bo: Principal = { orgId: ORG, id: "usr_bo", kind: "person", role: "member", name: "Bo" };
export const owner: Principal = { orgId: ORG, id: "usr_own", kind: "person", role: "owner", name: "Own" };
export const scout: Principal = { orgId: ORG, id: "agt_scout", kind: "agent", name: "Scout" };
export const mallory: Principal = { orgId: "org_other", id: "usr_mal", kind: "person", role: "owner", name: "Mal" };

/** A deterministic clock and id source. */
export function setup(opts: { store?: CollabStore } = {}) {
  let t = 1_000_000;
  let n = 0;
  const events: EventEnvelope[] = [];
  const sink: EventSink = { publish: async (e) => void events.push(...e) };
  const realtime = memoryProvider();
  const clock = { now: () => t, advance: (ms: number) => (t += ms) };
  const server = new CollabServer({
    store: opts.store ?? memoryStore(),
    realtime,
    tokens: realtime,
    events: sink,
    now: clock.now,
    newId: (p) => `${p}_${String(++n).padStart(4, "0")}`,
  });
  return { server, realtime, events, clock };
}

/** D1's API over node:sqlite, so the D1 adapter runs offline. */
export function fakeD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_collab.sql", import.meta.url), "utf8"));
  const norm = (v: unknown) => (v === undefined ? null : v) as never;
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    async first<T>() {
      return (db.prepare(sql).get(...args.map(norm)) as T | undefined) ?? null;
    },
    async all<T>() {
      return { results: db.prepare(sql).all(...args.map(norm)) as T[], success: true, meta: {} };
    },
    async run() {
      db.prepare(sql).run(...args.map(norm));
      return { success: true, meta: {} };
    },
    _exec() {
      db.prepare(sql).run(...args.map(norm));
    },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    async batch(list: { _exec(): void }[]) {
      db.exec("BEGIN");
      try {
        for (const s of list) s._exec();
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return [];
    },
  } as unknown as D1Database;
}
