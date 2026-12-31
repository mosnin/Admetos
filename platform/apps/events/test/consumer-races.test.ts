import { describe, expect, it } from "vitest";
import { memoryProvider } from "@admetos/sdk";
import { createApp, type QueueMessage } from "../src/app.js";
import { pull, type Pulled } from "../src/consumers.js";
import { testD1 } from "./d1.js";

const org = { id: "org_sample00", slug: "sample", name: "Sample", role: "app" as const };
const consumer = "con_" + "1".repeat(32);
const filter = "com.admetos.*";

/** Suspend after selection, before the transaction that commits a plan.
 * Run a competing request on the same database, without wall-clock sleeps. */
function fixture(maxAttempts = 2) {
  const { d1, raw } = testD1();
  const state = { time: 1_800_000_000_000, before: null as (() => Promise<void>) | null };
  const batch = d1.batch.bind(d1);
  d1.batch = async <T>(stmts: D1PreparedStatement[]) => {
    if (state.before && stmts.some(s => /^UPDATE consumers SET position_token .+ WHERE id = \? AND position_token/.test((s as unknown as { sql: string }).sql))) {
      const run = state.before;
      state.before = null;
      await run();
    }
    return batch<T>(stmts);
  };
  const app = createApp({
    db: d1, now: () => state.time, queue: {} as Queue<QueueMessage>, realtime: memoryProvider(),
    async secretKey() { throw new Error("no webhook"); },
    async verify() {
      return {
        iss: "https://accounts.test", sub: "usr_sample00", aud: "urn:admetos:events", exp: 2_000_000_000,
        iat: 1_800_000_000, jti: "test-token", app: "notes", client_id: "cl_notes", scope: "events:subscribe", org,
      };
    },
    installations: {
      async grant() { return { scopes: ["events:subscribe"], subscribes: [filter] }; },
      async removedGrant() { return null; },
    },
  });
  raw.prepare(`INSERT INTO consumers(id,orgid,app,name,filter,ack_floor,max_attempts,lease_ms,created_at)
    VALUES (?,?, 'notes','work',?,0,?,5000,?)`).run(consumer, org.id, filter, maxAttempts, state.time);
  function add(...subjects: (string | null)[]) {
    let n = Number(raw.prepare("SELECT max(seq) AS n FROM events").get()?.n ?? 0);
    const stmt = raw.prepare(`INSERT INTO events(orgid,id,type,source,publisher_org,publisher_app,envelope,received_at,subject)
      VALUES (?,?,?,?,?,'notes',?,?,?)`);
    for (const subject of subjects) {
      const event = {
        id: "sample-" + (++n), orgid: org.id, source: "adm://notes", type: "com.admetos.notes.note.changed",
        time: new Date(state.time).toISOString(), specversion: "1.0", datacontenttype: "application/json",
        actortype: "system", actorid: "notes", ...(subject === null ? {} : { subject }),
      };
      stmt.run(org.id, event.id, event.type, event.source, org.id, JSON.stringify(event), state.time, subject);
    }
  }
  async function send(suffix: string, body = {}, method = "POST", status = 200) {
    const response = await app.request(`https://events.test/v1/consumers/work${suffix}`, {
      method, headers: { "content-type": "application/json", authorization: "Bearer fixture" },
      ...(method === "POST" || method === "PUT" ? { body: JSON.stringify(body) } : {}),
    });
    expect(response.status).toBe(status);
    return status === 204 ? {} : await response.json() as Record<string, unknown>;
  }
  const read = async (max = 10) => (await send("/pull", { max })).events as Pulled[];
  const replay = (status = 202) => send("/redeliver", {}, "POST", status);
  const row = () => raw.prepare("SELECT * FROM consumers WHERE id = ?").get(consumer) as unknown as Parameters<typeof pull>[1];
  return { raw, d1, row, add, state, send, read, replay };
}

describe("consumer positions under competing workers", () => {
  it("never re-creates an acknowledged row after a competing pull and floor move", async () => {
    const h = fixture();
    h.add("first", "first");
    h.state.before = async () => {
      const [lease] = await h.read();
      expect(lease!.event.id).toBe("sample-1");
      await h.send("/ack", { ids: [lease!.id] });
    };
    expect(await h.read()).toEqual([]);
    expect(h.state.before).toBeNull();
    expect(h.row().ack_floor).toBe(1);
    expect(h.raw.prepare("SELECT * FROM consumer_pending").all()).toEqual([]);
    expect(await h.read()).toMatchObject([{ attempt: 1, event: { id: "sample-2" } }]);
  });

  it("does not expire a renewed lease or hand out its successor", async () => {
    const h = fixture(1);
    h.add("first", "first");
    const [lease] = await h.read();
    h.state.time += 5001;
    h.state.before = async () => {
      // A request that arrived before expiry commits during selection.
      h.state.time -= 1000;
      expect(await h.send("/extend", { ids: [lease!.id], leaseSeconds: 60 })).toEqual({ extended: [lease!.id], stale: [] });
      h.state.time += 1000;
    };
    expect(await h.read()).toEqual([]);
    expect(h.raw.prepare("SELECT * FROM dead_letters").all()).toEqual([]);
    expect(await h.read()).toEqual([]);
    expect(await h.send("/ack", { ids: [lease!.id] })).toEqual({ acked: [lease!.id], stale: [] });
    expect(await h.read()).toMatchObject([{ event: { id: "sample-2" } }]);
  });

  it("cannot bypass a delay, even when a retry would otherwise be free", async () => {
    const h = fixture();
    h.add("first", "first");
    const [lease] = await h.read();
    h.state.time += 5001;
    h.state.before = async () => {
      h.state.time -= 1000;
      await h.send("/nack", { ids: [lease!.id], delaySeconds: 10 });
      h.state.time += 1000;
    };
    expect(await h.read()).toEqual([]);
    expect(await h.read()).toEqual([]);
    h.state.time += 10001;
    const [retry] = await h.read();
    expect(retry).toMatchObject({ attempt: 2, event: { id: "sample-1" } });
    expect(await h.send("/ack", { ids: [lease!.id, retry!.id, retry!.id] }))
      .toEqual({ acked: [retry!.id], stale: [lease!.id, retry!.id] });
  });

  it("will not reactivate a displaced handle after a replay, even with an earlier request clock", async () => {
    const h = fixture(1);
    h.add("same", "same");
    await h.read();
    h.state.time += 5001;
    const [later] = await h.read();
    expect(later!.event.id).toBe("sample-2");
    await h.replay();
    const arrival = h.state.time;
    h.state.time += 5001;
    expect(await h.read()).toMatchObject([{ event: { id: "sample-1" } }]);
    h.state.time = arrival;
    expect(await h.send("/extend", { ids: [later!.id] })).toEqual({ extended: [], stale: [later!.id] });
    expect(await h.send("/nack", { ids: [later!.id], delaySeconds: 60 })).toEqual({ nacked: [], stale: [later!.id] });
    expect(await h.read()).toEqual([]);
  });

  it("keeps a replay in front of a concurrent claim for a later event", async () => {
    const h = fixture(1);
    h.add("a");
    await h.read();
    h.state.time += 5001;
    expect(await h.read()).toEqual([]);
    h.add("a");
    h.state.before = async () => {
      expect(await h.replay()).toEqual({ redelivered: ["dl_1"] });
    };
    expect(await h.read()).toEqual([]);
    const [back] = await h.read();
    expect(back).toMatchObject({ attempt: 1, event: { id: "sample-1" } });
    expect(await h.read()).toEqual([]);
    await h.send("/ack", { ids: [back!.id] });
    expect(h.raw.prepare("SELECT * FROM dead_letters").all()).toEqual([]);
    expect(await h.read()).toMatchObject([{ event: { id: "sample-2" } }]);
  });

  it("attributes one replay when both requests selected the same row in the same millisecond", async () => {
    const h = fixture(1);
    h.add("a");
    await h.read();
    h.state.time += 5001;
    await h.read();
    h.state.before = async () => {
      expect(await h.replay()).toEqual({ redelivered: ["dl_1"] });
    };
    await h.replay(409);
    expect(h.state.before).toBeNull();
    expect(await h.replay()).toEqual({ redelivered: [] });
    expect(h.raw.prepare("SELECT dead_letters FROM redelivery_audit").all()).toEqual([{ dead_letters: '["dl_1"]' }]);
  });

  it("leaves no pending rows, receipts or dead letters after deletion wins", async () => {
    const h = fixture(1);
    h.add("a", "b");
    await h.read(1);
    h.raw.exec("DELETE FROM receipts");
    h.state.time += 5001;
    h.state.before = async () => {
      await h.send("", {}, "DELETE", 204);
      await h.send("", { filter, start: "beginning" }, "PUT", 201);
    };
    expect(await h.read()).toEqual([]);
    for (const table of ["consumer_pending", "receipts", "dead_letters"]) {
      expect(h.raw.prepare("SELECT * FROM " + table).all()).toEqual([]);
    }
    expect(await h.read()).toHaveLength(2);
  });

  it("commits the decision, expiry, lease and receipts together", async () => {
    const h = fixture(1);
    h.add("a", "a");
    await h.read();
    h.state.time += 5001;
    h.raw.exec("CREATE TRIGGER stop BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
    const position = h.row();
    await expect(pull(h.d1, position, 10, 5000, h.state.time)).rejects.toThrow("interrupted");
    expect(h.row()).toEqual(position);
    expect(h.raw.prepare("SELECT * FROM dead_letters").all()).toEqual([]);
    expect(h.raw.prepare("SELECT event_id, attempts, acked_at FROM consumer_pending").all())
      .toEqual([{ event_id: "sample-1", attempts: 1, acked_at: null }]);
    h.raw.exec("DROP TRIGGER stop");
    expect(await h.read()).toMatchObject([{ event: { id: "sample-2" } }]);
    expect(h.raw.prepare("SELECT event_id FROM dead_letters").all()).toEqual([{ event_id: "sample-1" }]);
  });

  it("moves a full settled window after interruption between acknowledgement and floor repair", async () => {
    const h = fixture();
    h.add(...Array.from({ length: 501 }, () => null));
    h.raw.prepare(`INSERT INTO consumer_pending (consumer_id, seq, event_id, attempts, leased_until, acked_at)
      SELECT ?,seq,id,1,0,? FROM events WHERE seq <= 500`).run(consumer, h.state.time);
    expect(await h.read()).toEqual([]);
    expect(h.row().ack_floor).toBe(500);
    expect(await h.read()).toMatchObject([{ event: { id: "sample-501" } }]);
  });

  it("never jumps past an unexamined older put-back", async () => {
    const h = fixture();
    h.add(...Array.from({ length: 500 }, () => null), "same", "same");
    h.raw.exec("UPDATE consumers SET ack_floor=501");
    h.raw.prepare(`INSERT INTO consumer_pending (consumer_id, seq, event_id, subject, attempts, leased_until, redelivered_at)
      SELECT ?,seq,id,subject,0,CASE WHEN seq<=500 THEN ? ELSE 0 END,? FROM events WHERE seq <= 501`)
      .run(consumer, h.state.time + 5000, h.state.time);
    expect(await h.read()).toEqual([]);
    h.raw.exec("DELETE FROM consumer_pending WHERE seq<=500");
    expect(await h.read()).toMatchObject([{ event: { id: "sample-501" } }]);
  });

  it("treats missing subjects as independent and keeps the input partition on mixed acknowledgements", async () => {
    const h = fixture();
    h.add(...Array.from({ length: 100 }, () => null));
    const events = await h.read(100);
    const ids = events.map(e => e.id);
    expect(ids).toHaveLength(100);
    const even = ids.filter((_, i) => !(i % 2));
    const odd = ids.filter((_, i) => i % 2);
    expect(await h.send("/ack", { ids: even })).toEqual({ acked: even, stale: [] });
    expect(await h.send("/ack", { ids })).toEqual({ acked: odd, stale: even });
    expect(h.row().ack_floor).toBe(100);
  });
});
