import { describe, expect, it } from "vitest";
import { matchesFilter } from "@admetos/contracts";
import { filterSql, logRange } from "../src/consumer-log.js";
import { lagOf, pull } from "../src/consumers.js";
import { D1_MAX_PARAMS, testD1 } from "./d1.js";

const orgid = "org_sample00";
const changed = "com.admetos.notes.note.changed";
const created = "com.admetos.notes.note.created";

function log() {
  const { d1, raw } = testD1();
  const pos = {
    orgid, id: "con_" + "2".repeat(32), app: "notes", name: "updates", created_at: 1,
    filter: "com.admetos.notes.*", ack_floor: 0, max_attempts: 3, lease_ms: 5_000, position_token: "", claim_time: 0,
  };
  raw.prepare(`INSERT INTO consumers (id,orgid,app,name,filter,ack_floor,max_attempts,lease_ms,created_at)
    VALUES (?,?,?,?,?,0,3,5000,1)`).run(pos.id, orgid, pos.app, pos.name, pos.filter);
  const put = raw.prepare(`INSERT INTO events (orgid,id,type,source,publisher_org,publisher_app,envelope,received_at)
    VALUES (?,?,?,?,?,?,?,?)`);
  const entries: { seq: number; type: string; org: string }[] = [];
  function add(type: string, org = orgid) {
    const app = type.split(".")[2]!;
    const seq = entries.length + 1, id = "example-" + seq;
    const source = "adm://" + app;
    const event = {
      orgid: org, id, type, source, actortype: "system", actorid: app, specversion: "1.0", datacontenttype: "application/json",
      time: "2026-01-01T00:00:00Z",
    };
    put.run(org, id, type, source, org, app, JSON.stringify(event), seq);
    entries.push({ seq, type, org });
  }
  return { d1, raw, pos, add, entries };
}

describe("ordered sparse subscriptions", () => {
  it("keeps room for the caller, cursor and limit with fifty prefix grants", async () => {
    const { d1, raw, add } = log();
    const types = Array.from({ length: 50 }, (_, i) => `com.admetos.app${i}.note.changed`);
    for (const type of types) add(type);
    add(changed);
    const f = filterSql(types.map(t => t.replace(".note.changed", ".*")));
    const query = `SELECT type FROM events WHERE orgid = ? AND seq > ?${f.sql} ORDER BY seq LIMIT ?`;
    const { results } = await d1.prepare(query).bind(orgid, 0, ...f.params, 100).all<{ type: string }>();
    expect(results.map(row => row.type)).toEqual(types);
    raw.close();
  });

  it("uses a direct scan if the topic migration is missing and reports other storage failures", async () => {
    const { d1, raw, pos, add } = log();
    add(changed);
    add("com.admetos.tasks.task.changed");
    add(created);
    raw.exec("DROP INDEX pull_topic");
    const unindexed = await logRange(d1, pos, "seq", 500);
    expect(unindexed.sql).not.toContain("UNION ALL");
    expect(raw.prepare(unindexed.sql).all(...unindexed.params)).toEqual([{ seq: 1 }, { seq: 3 }]);
    expect((await pull(d1, pos, 10, pos.lease_ms, 5000)).events.map(e => e.event.type)).toEqual([changed, created]);
    raw.exec("DROP TABLE events");
    await expect(logRange(d1, pos, "seq", 500)).rejects.toThrow(/no such table/);
    raw.close();
  });

  it("holds a merged range to the head at which the set of types was complete", async () => {
    const { d1, raw, pos, add } = log();
    add(changed);
    add(created);
    const old = await logRange(d1, pos, "seq", 500);
    expect(old.sql).toContain("UNION ALL");
    add("com.admetos.notes.note.reviewed");
    add(changed);
    expect(raw.prepare(old.sql).all(...old.params)).toEqual([{ seq: 1 }, { seq: 2 }]);
    const next = await logRange(d1, { ...pos, ack_floor: 2 }, "seq", 500);
    expect(raw.prepare(next.sql).all(...next.params)).toEqual([{ seq: 3 }, { seq: 4 }]);
  });

  it("sees a newly arriving type before the next lease of a known type for the same record", async () => {
    const { d1, raw, pos, add } = log();
    add(changed);
    pos.ack_floor = 1;
    raw.exec("UPDATE consumers SET ack_floor=1");
    const batch = d1.batch.bind(d1);
    let arrived = false;
    d1.batch = async <T>(stmts: D1PreparedStatement[]) => {
      if (!arrived) {
        arrived = true;
        add(created);
        add(changed);
        raw.exec("UPDATE events SET subject = 'one' WHERE seq>1");
      }
      return batch<T>(stmts);
    };
    expect((await pull(d1, pos, 10, pos.lease_ms, 5000)).events).toEqual([]);
    expect((await pull(d1, pos, 10, pos.lease_ms, 5010)).events.map(e => e.event.type)).toEqual([created]);
  });

  it("counts only unresolved work before applying the lag cap", async () => {
    const { d1, raw, pos } = log();
    raw.prepare(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<10500)
      INSERT INTO events(orgid,id,type,source,publisher_org,publisher_app,envelope,received_at)
      SELECT ?1,'example-'||n,?2,'adm://notes',?1,'notes','{}',n FROM rows`).run(orgid, changed);
    const settle = raw.prepare(`INSERT INTO consumer_pending(consumer_id,seq,event_id,attempts,leased_until,acked_at)
      SELECT ?,seq,id,1,0,12000 FROM events WHERE seq BETWEEN ? AND ?`);
    settle.run(pos.id, 2, 500);
    expect(await lagOf(d1, pos, 13000)).toMatchObject({ pending: 10_000, capped: true, oldestPendingAgeMs: 12_999 });
    settle.run(pos.id, 1, 1);
    expect(await lagOf(d1, pos, 13000)).toMatchObject({ pending: 10_000, capped: false, oldestPendingAgeMs: 12_499 });
    settle.run(pos.id, 501, 501);
    expect(await lagOf(d1, pos, 13000)).toMatchObject({ pending: 9_999, capped: false, oldestPendingAgeMs: 12_498 });
  });

  it("agrees with direct filtering at both enumeration limits, across workspaces and at arbitrary floors", async () => {
    const filters = [
      "com.admetos.*", changed, created, "com.admetos.notes.*", "com.admetos.notes.note.*",
      "com.admetos.*.note.*", "com.admetos.*.note.changed", "com.admetos.empty.*", "com.admetos.*.other.*",
    ];
    for (const n of [0, 1, 2, 5, 6, 16, 17, 128, 129]) {
      const { d1, raw, pos, entries, add } = log();
      for (let j = 0; j < 3; j++) {
        for (let k = 0; k < n; k++) {
          const i = (k * 131 + j) % n;
          const type = i === 0 ? changed : i === 1 ? created : `com.admetos.notes.note.changed${i}`;
          add(type);
          add(type, "org_other001");
        }
      }
      if (n === 2) add("com.admetos.tasks.note.changed");
      for (const filter of filters) {
        for (const ack_floor of [0, 3, Math.floor(entries.length / 2), entries.length]) {
          const limit = ack_floor === 0 ? 500 : 13;
          const page = await logRange(d1, { ...pos, filter, ack_floor }, "seq, type, subject", limit);
          const rows = raw.prepare(page.sql).all(...page.params);
          expect(page.params.length + 2).toBeLessThanOrEqual(D1_MAX_PARAMS);
          const desired = entries.filter(e => e.org === orgid && e.seq > ack_floor && matchesFilter(filter, e.type)).slice(0, limit);
          expect(rows.map(r => r.seq)).toEqual(desired.map(r => r.seq));
          if (filter === "com.admetos.notes.*" && n === 5) expect(page.sql.split(" UNION ALL ")).toHaveLength(5);
          if (filter === "com.admetos.notes.*" && n > 5) expect(page.sql).not.toContain("UNION ALL");
          if (filter === "com.admetos.*.note.changed" && n >= 128) expect(page.sql.includes("GLOB")).toBe(n > 128);
        }
      }
      raw.close();
    }
  });
});
