import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QueueMessage } from "../src/app.js";
import { admit, finish, hold, MAX_HELD, HELD_MAX_AGE_MS, pump, tickBackpressure } from "../src/backpressure.js";
import { testD1 } from "./d1.js";

type Message = Extract<QueueMessage, { kind: "deliver" }>;
const now = 20 * HELD_MAX_AGE_MS;
const org = "org_first";
const other = "org_second";
const event = (subscriptionId: string, eventId = "A", orgid = org) => ({ orgid, eventId, subscriptionId });
let store: ReturnType<typeof testD1>;
let messages: Message[];
let batches: number[];
let attempt: ((items: Message[]) => Promise<void>) | undefined;
const queue = {
  async sendBatch(items: {body: Message}[]) {
    const bodies = items.map(x => x.body);
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.length).toBeLessThanOrEqual(100);
    expect(new Set(bodies.map(x => x.orgid)).size).toBe(1);
    batches.push(items.length);
    await attempt?.(bodies);
    messages.push(...bodies);
  },
} as unknown as Queue<QueueMessage>;

function subscribe(id: string, paused = false, orgid = org) {
  store.raw.prepare(`INSERT INTO subscriptions(id,orgid,app,filter,endpoint,secret,created_at,paused_until)
     VALUES(?,?,'notes','com.admetos.*','https://test.invalid','unused',1,?)`).run(id, orgid, paused ? now+100 : null);
}
function pending(id: string, n: number, at = now-2) {
  store.raw.prepare(`WITH RECURSIVE items(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM items WHERE i+1<?1)
    INSERT INTO held_deliveries (orgid,subscription_id,event_id,held_at)
    SELECT ?2,?3,'before'||i,?4 FROM items`).run(n, org, id, at);
}

function counts() {
  return store.raw.prepare(`SELECT count(*) AS rows, count(inflight_at) AS active, count(delivery_claim) AS tagged
    FROM held_deliveries`).get();
}

beforeEach(() => {
  store = testD1();
  attempt = undefined;
  messages = [];
  batches = [];
});
afterEach(() => {
  try {
    const drift = store.raw.prepare(`SELECT s.id AS id FROM subscriptions s WHERE s.delivery_waiting <> (
      SELECT count(*) FROM held_deliveries h WHERE h.orgid = s.orgid
        AND h.subscription_id = s.id AND h.inflight_at IS NULL
    )`).all();
    expect(drift).toEqual([]);
  } finally {
    store.raw.close();
  }
});

describe("webhook reservations", () => {
  it("atomically reserves the last waiting place and records the other offer", async () => {
    subscribe("one", true);
    pending("one", MAX_HELD-1);
    const results = await Promise.all(["A","B"].map(id =>
      admit(store.d1, queue, [event("one",id)], () => 1, now)));
    expect(messages).toEqual([]);
    expect(results.map(r => r.shed).sort()).toEqual([0,1]);
    expect(counts()).toEqual({ rows:MAX_HELD,active:0,tagged:0 });
    const last = store.raw.prepare("SELECT event_id AS event FROM held_deliveries ORDER BY seq DESC LIMIT 1").get();
    const overflow = store.raw.prepare("SELECT event_id AS event, attempts, redelivered_at FROM dead_letters").get();
    expect(new Set([last!.event, overflow!.event])).toEqual(new Set(["A","B"]));
    expect(overflow).toMatchObject({ attempts:0, redelivered_at:null });
  });

  it("ranks new events after removing existing rows and duplicate keys", async () => {
    subscribe("one",true);
    pending("one",MAX_HELD-2);
    const ids = ["before0","D","D","C","B","before5","A"];
    expect(await admit(store.d1, queue, ids.map(id=>event("one",id)),()=>100,now)).toEqual({sent:0,shed:2});
    expect(counts()).toMatchObject({ rows:MAX_HELD });
    expect(store.raw.prepare("SELECT event_id AS id FROM dead_letters ORDER BY seq").all()).toEqual([{id:"B"},{id:"A"}]);
    expect(store.raw.prepare("SELECT event_id AS id FROM held_deliveries WHERE held_at=? ORDER BY seq").all(now))
      .toEqual([{id:"D"},{id:"C"}]);
  });

  it("rolls back the whole page when overflow cannot be recorded", async () => {
    subscribe("one",true);
    pending("one",MAX_HELD-1);
    store.raw.exec("CREATE TRIGGER decline BEFORE INSERT ON dead_letters BEGIN SELECT RAISE(ABORT, 'fixture outage'); END");
    await expect(admit(store.d1,queue,["A","B"].map(id=>event("one",id)),()=>1,now)).rejects.toThrow("fixture outage");
    expect(counts()).toMatchObject({rows:MAX_HELD-1});
    expect(messages).toEqual([]);
  });

  it("rechecks old claims including a delayed failure at the same time", async () => {
    subscribe("one");
    subscribe("two");
    let original: Message | undefined;
    attempt = async items => {
      original=items[0]!;
      attempt=undefined;
      await hold(store.d1,original);
      expect(await pump(store.d1,queue,org,"one",1,now)).toBe(1);
      throw Error("reply lost");
    };
    await expect(admit(store.d1,queue,[event("one"),event("two")],()=>1,now)).rejects.toThrow("reply lost");
    expect(messages).toHaveLength(1);
    expect(messages[0]!.claim).not.toEqual(original!.claim);
    await finish(store.d1,original!);
    await hold(store.d1,original!);
    expect(counts()).toEqual({rows:2,active:1,tagged:1});
    expect(await admit(store.d1,queue,[event("one"),event("two")],()=>1,now)).toEqual({sent:1,shed:0});
    expect(messages.map(m=>m.subscriptionId)).toEqual(["one","two"]);
  });

  it("leaves earlier claims alone and returns all later pages after the second send fails", async () => {
    const input = Array.from({length:209},(_,i)=>event("sub-"+i));
    for (const target of input) subscribe(target.subscriptionId);
    attempt = async () => {
      expect(counts()).toMatchObject({rows:209});
      if (batches.length===2) throw Error("rejected page");
    };
    await expect(admit(store.d1,queue,input,()=>10,now)).rejects.toThrow("rejected page");
    expect(batches).toEqual([96,96]);
    expect(counts()).toEqual({rows:209,active:96,tagged:96});
    attempt=undefined;
    const after = await admit(store.d1,queue,input,()=>10,now+5);
    expect(after).toEqual({sent:113,shed:0});
    expect(messages.map(m=>m.subscriptionId)).toEqual(input.map(t=>t.subscriptionId));
    expect(counts()).toEqual({rows:209,active:209,tagged:209});
  });

  it("returns early reservations when another subscription cannot enter its backlog", async () => {
    subscribe("left");
    subscribe("right",true);
    pending("right",MAX_HELD);
    store.raw.exec("CREATE TRIGGER unavailable BEFORE INSERT ON dead_letters BEGIN SELECT RAISE(ABORT, 'no space'); END");
    await expect(admit(store.d1,queue,[event("left"),event("right")],()=>2,now)).rejects.toThrow("no space");
    expect(messages).toEqual([]);
    expect(counts()).toEqual({rows:MAX_HELD+1,active:0,tagged:0});
    expect(await pump(store.d1,queue,org,"left",2,now+1)).toBe(1);
  });

  it("keeps many busy queues ordered and bounded as they span several transport batches", async () => {
    const input = Array.from({length:98},(_,i)=>event("sub-"+i));
    for (const {subscriptionId} of input) {
      subscribe(subscriptionId);
      pending(subscriptionId,7);
    }
    const result = await admit(store.d1,queue,input,()=>6,now);
    expect(result).toEqual({sent:588,shed:0});
    expect(batches.every(v=>v<=100)).toBe(true);
    expect(counts()).toEqual({rows:784,active:588,tagged:588});
    for (const t of input) {
      expect(messages.filter(m=>m.subscriptionId===t.subscriptionId).map(m=>m.eventId))
        .toEqual(Array.from({length:6},(_,i)=>"before"+i));
    }
    expect(await admit(store.d1,queue,input,()=>6,now+1)).toEqual({sent:0,shed:0});
  });

  it("separates workspaces and never charges a delivery to another workspace", async () => {
    subscribe("A");
    subscribe("B",false,other);
    const input = [event("A"),event("B","A",other),event("A","B"),event("B","B",other)];
    const result = await admit(store.d1,queue,input,id=>id===org?1:2,now);
    expect(result).toEqual({sent:3,shed:0});
    expect(messages.map(m=>[m.orgid,m.subscriptionId,m.eventId])).toEqual([
      [org,"A","A"],[other,"B","A"],[other,"B","B"],
    ]);
    await finish(store.d1,{...messages[0]!,orgid:other});
    expect(counts()).toEqual({rows:4,active:3,tagged:3});
  });

  it("holds exact 64-bit queue order when a failed send must be returned", async () => {
    subscribe("receiver");
    store.raw.exec(`INSERT INTO held_deliveries(seq, orgid, subscription_id, event_id,held_at)
      VALUES (9007199254740992, 'org_first', 'receiver', 'Z', 1),
             (9007199254740993, 'org_first', 'receiver', 'A', 1)`);
    attempt=async()=>{ throw Error("uncertain"); };
    await expect(pump(store.d1,queue,org,"receiver",2,now)).rejects.toThrow("uncertain");
    expect(counts()).toEqual({rows:2,active:0,tagged:0});
    attempt=undefined;
    await pump(store.d1,queue,org,"receiver",2,now+1);
    expect(messages.map(m=>m.eventId)).toEqual(["Z","A"]);
  });

  it("measures migrated queues lazily and follows releases, returns, moves and deletion", async () => {
    subscribe("first");
    subscribe("second",false,other);
    pending("first",10);
    store.raw.exec("UPDATE subscriptions SET delivery_waiting=NULL");
    const measures = () => store.raw.prepare("SELECT delivery_waiting AS n FROM subscriptions ORDER BY id").all().map(r=>r.n);
    expect(measures()).toEqual([null,null]);
    await pump(store.d1,queue,org,"first",3,now);
    expect(measures()).toEqual([7,null]);
    await hold(store.d1,messages[0]!);
    expect(measures()).toEqual([8,null]);
    store.raw.prepare("UPDATE held_deliveries SET orgid=?,subscription_id='second' WHERE event_id='before0'").run(other);
    expect(measures()).toEqual([7,1]);
    store.raw.exec("DELETE FROM held_deliveries");
    expect(measures()).toEqual([0,0]);
    await admit(store.d1,queue,[event("first")],()=>1,now);
    await finish(store.d1,messages.at(-1)!);
    expect(measures()).toEqual([0,0]);
  });

  it("ages at most one page and leaves all victims intact on a failed removal", async () => {
    subscribe("old",true);
    pending("old",501,now-HELD_MAX_AGE_MS);
    store.raw.exec("CREATE TRIGGER decline BEFORE DELETE ON held_deliveries BEGIN SELECT RAISE(ABORT, 'retain row'); END");
    await expect(tickBackpressure(store.d1,queue,now)).rejects.toThrow("retain row");
    expect(store.raw.prepare("SELECT count(*) AS n FROM dead_letters").get()).toEqual({n:0});
    expect(counts()).toMatchObject({rows:501});
    store.raw.exec("DROP TRIGGER decline");
    expect(await tickBackpressure(store.d1,queue,now)).toMatchObject({shed:500});
    expect(counts()).toMatchObject({rows:1});
    expect(await tickBackpressure(store.d1,queue,now)).toMatchObject({shed:1});
    expect(store.raw.prepare("SELECT count(*) AS n FROM dead_letters WHERE attempts=0").get()).toEqual({n:501});
    expect(counts()).toMatchObject({rows:0});
  });
});
