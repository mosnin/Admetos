import { expect, it } from "vitest";
import fc from "fast-check";
import { AlarmError, ownerAlarms, type AlarmPort, type OwnerAlarmOptions } from "../src/alarms.js";
import { memoryStore, storeKey, type StoreReader } from "../src/storage.js";

const appId = "demo";
const pending = storeKey("pending", appId);
const erasure = storeKey("person-erasure", appId);
const retirement = storeKey("receipt-retirements", appId);

function latch() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { open, promise };
}

class Clock implements AlarmPort {
  time = 1_000;
  at: number | null = null;
  writes: (number | null)[] = [];
  fail?: "get" | "set" | "delete";
  async getAlarm() {
    if (this.fail === "get") throw new Error("unavailable");
    return this.at;
  }
  async setAlarm(at: number) {
    if (this.fail === "set") throw new Error("unavailable");
    this.writes.push(this.at = at);
  }
  async deleteAlarm() {
    if (this.fail === "delete") throw new Error("unavailable");
    this.writes.push(this.at = null);
  }
  fire() {
    if (this.at === null) throw new Error("No timer");
    this.time = Math.max(this.time, this.at);
    this.at = null; // Native getAlarm() while firing, until set again.
  }
}

function setup(options: Partial<OwnerAlarmOptions> = {}) {
  const timer = new Clock();
  const store = memoryStore();
  const config = { appId, store, timer, now: () => timer.time, recoveryMs: 100, yieldMs: 5, ...options };
  const alarms = ownerAlarms(config);
  const put = (queue = pending, at = timer.time, key = queue) => store.transaction((tx) => tx.put(key, "x", { at, queue }));
  const drop = (key = pending) => store.transaction((tx) => tx.delete(key));
  return { alarms, timer, store, config, put, drop };
}

it("keeps inactive owners idle and covers work before its first effect", async () => {
  const { alarms, timer, store, put, drop } = setup();
  expect(Object.isFrozen(alarms)).toBe(true);
  expect(alarms.next()).toBeUndefined();
  expect(await alarms.repair()).toBeUndefined();
  expect(timer.writes).toEqual([]);
  const started = latch(), proceed = latch();
  const set = timer.setAlarm.bind(timer);
  timer.setAlarm = async (at) => { started.open(); await proceed.promise; await set(at); };
  const value = alarms.protect(() => { put(); return 42; });
  await started.promise;
  expect(store.stats().rows).toBe(0);
  proceed.open();
  expect(await value).toBe(42);
  expect(timer.writes).toEqual([1100, 1005]);
  expect(alarms.next()).toBe(1000);
  timer.fire();
  const result = await alarms.wake(() => { expect(timer.at).toBe(1105); drop(); return "drained"; });
  expect(result).toBe("drained");
  expect(timer.writes).toEqual([1100, 1005, 1105, null]);
  expect(await alarms.repair()).toBeUndefined();
  expect(timer.writes).toHaveLength(4);
});

it("preserves an active writer across an early empty alarm, even if the writer then disappears", async () => {
  const { alarms, timer, config, put, drop } = setup({ maxActive: 1 });
  const entered = latch(), release = latch();
  const lost = new Error("lost reply");
  const writer = alarms.protect(async () => {
    entered.open();
    await release.promise;
    put();
    throw lost;
  });
  await entered.promise;
  await expect(alarms.protect(() => put())).rejects.toMatchObject({ phase: "busy" });
  timer.fire();
  await alarms.wake(() => expect(alarms.next()).toBeUndefined());
  expect(timer.at).toBe(1200);
  release.open();
  await expect(writer).rejects.toBe(lost);
  expect(timer.at).toBe(1200);
  const fresh = ownerAlarms(config);
  timer.fire();
  await fresh.wake(() => drop());
  expect(timer.at).toBeNull();
  expect(fresh.next()).toBeUndefined();
});

it("does not serialize unrelated writers behind a network drain or let a lease displace a nearer wake", async () => {
  const { alarms, timer, put, drop } = setup();
  await alarms.protect(() => put());
  timer.fire();
  const claim = latch(), response = latch();
  const handler = alarms.wake(async () => {
    put(pending, 4000); // leased
    claim.open();
    await response.promise;
    drop();
  });
  await claim.promise;
  await expect(alarms.wake(() => {})).rejects.toMatchObject({ phase: "busy" });
  expect(await alarms.repair()).toBe(1105);
  await alarms.protect(() => put(pending, 1030, "second"));
  expect(timer.at).toBe(1030);
  await alarms.protect(() => put(pending, 1600, "third"));
  expect(timer.at).toBe(1030);
  response.open();
  await handler;
  expect(timer.at).toBe(1030);
  timer.fire();
  await alarms.wake(() => drop("second"));
  expect(timer.at).toBe(1600);
  timer.fire();
  await alarms.wake(() => drop("third"));
  expect(timer.at).toBeNull();
});

it("prevents a stale empty timer deletion from crossing the next producer guard", async () => {
  const { alarms, timer, put } = setup();
  timer.at = 1040;
  const paused = latch(), resume = latch();
  const del = timer.deleteAlarm.bind(timer);
  timer.deleteAlarm = async () => { paused.open(); await resume.promise; await del(); };
  const cleaning = alarms.repair();
  expect(alarms.repair()).toBe(cleaning);
  await paused.promise;
  let started = false;
  const writing = alarms.protect(() => { started = true; put(); });
  await Promise.resolve();
  expect(started).toBe(false);
  resume.open();
  await Promise.all([cleaning, writing]);
  expect(timer.writes).toEqual([null, 1100, 1005]);
  expect(alarms.next()).toBe(1000);
});

it("uses only this app's live queues, plus explicit retirement and read-only custom work", async () => {
  const { timer, store, config, alarms, put, drop } = setup();
  put(storeKey("pending", "other"), 0);
  put(storeKey("dead", appId, "org_test0001"), 0);
  put(storeKey("person-receipts", appId, "org_test0001", "person"), 0);
  put(retirement, 1400);
  put("app/remind", 1300);
  expect(alarms.next()).toBeUndefined();
  put(pending, 2000);
  put(erasure, 0);
  expect(await alarms.repair()).toBe(1005);
  drop(erasure);
  expect(await alarms.repair()).toBe(2000);
  let reader: StoreReader | undefined;
  const extra = ownerAlarms({ ...config, includeRetirement: true, additional(tx) {
    reader = tx;
    return tx.get("app/remind") ? tx.due("app/remind", 9999, 1)[0]?.at : undefined;
  } });
  expect(await extra.repair()).toBe(1300);
  expect(Object.keys(reader!).sort()).toEqual(["due", "get"]);
  expect(Object.isFrozen(reader)).toBe(true);
  expect(() => reader!.get("app/remind")).toThrow(/ended/);
  drop("app/remind");
  expect(await extra.repair()).toBe(1400);
  expect(timer.at).toBe(1400);
  expect(store.stats().rows).toBe(5);
});

it("distinguishes refused, completed and unknown work, and permits repair after a restart", async () => {
  const { config, timer, alarms, put, drop, store } = setup({ maxActive: 1 });
  for (const fail of ["get", "set"] as const) {
    timer.fail = fail;
    await expect(alarms.protect(() => put())).rejects.toMatchObject({ name: "AlarmError", phase: "arm" });
    await expect(alarms.wake(() => put())).rejects.toBeInstanceOf(AlarmError);
    expect(store.stats().rows).toBe(0);
  }
  timer.fail = undefined;
  await expect(alarms.protect(() => { put(); timer.fail = "set"; })).rejects.toMatchObject({ phase: "settle" });
  expect(alarms.next()).toBe(1000);
  expect(timer.at).toBe(1100);
  timer.fire();
  await expect(alarms.wake(() => drop())).rejects.toMatchObject({ phase: "arm" });
  expect(timer.at).toBeNull();
  await expect(alarms.repair()).rejects.toMatchObject({ phase: "repair" });
  timer.fail = undefined;
  const restart = ownerAlarms(config);
  expect(await restart.repair()).toBe(1105);
  timer.fire();
  await expect(restart.wake(() => { drop(); timer.fail = "delete"; })).rejects.toMatchObject({ phase: "settle" });
  expect(timer.at).toBe(1205);
  timer.fail = undefined;
  timer.fire();
  await restart.wake(() => {});
  expect(timer.at).toBeNull();
});

it("keeps the retry covered and preserves a handler failure after a lease claim", async () => {
  const { alarms, timer, put, drop } = setup();
  await alarms.protect(() => put());
  timer.fire();
  const outage = new Error("ack lost");
  await expect(alarms.wake(async () => { put(pending, 2000); throw outage; })).rejects.toBe(outage);
  expect(timer.at).toBe(1105);
  timer.fire();
  await alarms.wake(() => {});
  expect(timer.at).toBe(2000);
  timer.fire();
  await alarms.wake(() => drop());
  expect(timer.at).toBeNull();
});

it("does not starve an overdue queue under a stream of earlier, later and duplicate work", async () => {
  const { alarms, timer, put, drop } = setup();
  for (let i = 0; i < 5; i++) {
    await Promise.all([alarms.protect(() => put()), alarms.protect(() => put(pending, 3000, "later"))]);
    timer.time++;
    expect(timer.at).toBe(1005);
  }
  timer.fire();
  await alarms.wake(() => drop());
  expect(timer.at).toBe(3000);
  expect(timer.writes).toEqual([1100, 1005, 1105, 3000]);
});

it("validates bounds and clocks and rejects asynchronous schedule selectors", async () => {
  const { config, timer } = setup();
  for (const invalid of [
    { recoveryMs: 0 }, { recoveryMs: 86_400_001 }, { yieldMs: 101 }, { yieldMs: 0 }, { maxActive: 4097 },
    { maxActive: 1.1 }, { appId: "" }, { timer: {} }, { store: {} }, { additional: "x" }, { includeRetirement: 1 },
  ]) expect(() => ownerAlarms({ ...config, ...invalid } as OwnerAlarmOptions)).toThrow();
  for (const bad of [NaN, -1, 2.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const alarm = ownerAlarms({ ...config, additional: () => bad });
    expect(() => alarm.next()).toThrow();
    await expect(alarm.repair()).rejects.toMatchObject({ phase: "repair" });
    await expect(ownerAlarms({ ...config, now: () => bad }).protect(() => {})).rejects.toMatchObject({ phase: "arm" });
    timer.at = bad;
    await expect(alarm.wake(() => {})).rejects.toMatchObject({ phase: "arm" });
    timer.at = null;
  }
  const asyncDeadline = async () => { throw new Error("not synchronous"); };
  const invalid = ownerAlarms({ ...config, additional: asyncDeadline as unknown as () => number });
  expect(() => invalid.next()).toThrow("synchronous");
  await expect(invalid.repair()).rejects.toMatchObject({ phase: "repair" });
  const defaults = ownerAlarms({ appId, timer, store: config.store, now: config.now });
  await defaults.protect(() => expect(timer.at).toBe(31_000));
  await expect(defaults.wake(null as never)).rejects.toThrow(TypeError);
  await expect(ownerAlarms({ ...config, now: () => Number.MAX_SAFE_INTEGER }).protect(() => {})).rejects.toMatchObject({ phase: "arm" });
});

it("selects the local minimum again after a crash or a new queue within the same owner", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.record({
    q: fc.integer({ min: 0, max: 3 }), delay: fc.integer({ min: -10, max: 250 }), remove: fc.boolean(),
    elapsed: fc.integer({ min: 0, max: 25 }), loseClock: fc.boolean(),
  }), { maxLength: 32 }), async (changes) => {
    const { timer, config, put, drop } = setup({ includeRetirement: true });
    const queues = [pending, erasure, retirement, "app/skip"];
    const deadlines = new Map<number, number>();
    for (const { q, delay, remove, elapsed, loseClock } of changes) {
      timer.time += elapsed;
      if (loseClock) timer.at = null; // simulated import or explicit repair after delivery is lost
      if (remove) { drop(queues[q]); deadlines.delete(q); }
      else {
        put(queues[q], timer.time + delay);
        if (q !== 3) deadlines.set(q, timer.time + delay);
      }
      const expected = deadlines.size ? Math.min(...deadlines.values()) : undefined;
      const restarted = ownerAlarms(config);
      expect(restarted.next()).toBe(expected);
      const prior = timer.at;
      const wake = await restarted.repair();
      if (expected === undefined || expected > timer.time) expect(wake).toBe(expected);
      else expect(wake).toBe(Math.min(prior ?? Infinity, timer.time + config.yieldMs));
      expect(timer.at).toBe(wake ?? null);
    }
  }), { seed: 6673451, numRuns: 320 });
});
