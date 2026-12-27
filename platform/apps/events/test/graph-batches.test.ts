import { describe, expect, it } from "vitest";
import { LINK_RELATIONS } from "@admetos/contracts";
import { identities, MAX_GROUPED, MAX_IDENTITY, readNeighbours, readNode, readNodeView, searchNodes } from "../src/node.js";
import { testD1 } from "./d1.js";
import type { Reader } from "../src/audience.js";

const org = "org_test00";
const machine: Reader = { app: "mcp", principals: [], teams: [] };
const principal = "usr_viewer";
const team = "tem_" + "0".repeat(26);
const restricted = JSON.stringify({ principals: [principal], teams: [team] });
const name = (i: number) => "urn:admetos:operate:task:" + String(i).padStart(5, "0");
const object = (i: number) => ({ is: "work", title: "Task " + i, state: "open" });

function graph() {
  const { d1, raw } = testD1();
  const record = raw.prepare(`INSERT INTO objects
    (orgid, urn, app, is_kind, card, deleted, event_id, event_time, updated_at, audience)
    VALUES (?, ?, 'operate', 'work', ?, ?, 'e', ?, 0, ?)`);
  const edge = raw.prepare("INSERT INTO links (orgid, from_urn, rel, to_urn, event_id, event_time) VALUES (?, ?, ?, ?, 'e', 0)");
  const event = raw.prepare(`INSERT INTO events
    (orgid, id, source, publisher_org, publisher_app, type, envelope, received_at, subject, subject_seq)
    VALUES (?, ?, 'adm://operate', ?, 'operate', ?, ?, 0, ?, ?)`);
  const counts = new Map<number, number>();
  let calls = 0;
  const db = {
    ...d1, prepare(sql: string) { calls++; return d1.prepare(sql); },
  } as D1Database;
  return {
    raw, db, calls: () => calls,
    set(i: number, audience: string | null = null, deleted = false, owner = org) {
      record.run(owner, name(i), deleted ? null : JSON.stringify(object(i)), Number(deleted), i, audience);
    },
    link(i: number, j: number, rel = "same_as", owner = org) { edge.run(owner, name(i), rel, name(j)); },
    event(i: number, n: number, privateEvent = false) {
      const seq = (counts.get(i) ?? 0) + 1;
      counts.set(i, seq);
      event.run(org, "event_nr_" + n, org, privateEvent ? "com.admetos.drive.memory.created" : "com.admetos.operate.task.changed",
        JSON.stringify({ time: new Date(1_000_000 - n).toISOString(), actortype: "system" }), name(i), seq);
    },
  };
}

describe("visible graph components", () => {
  it.each([false, true])("removes a hidden bridge before grouping (deleted %s)", async deleted => {
    const g = graph();
    g.set(1);
    g.set(2, restricted, deleted);
    g.set(3);
    g.set(4);
    g.link(1, 2);
    g.link(3, 2);
    g.link(3, 4, "about");
    g.link(1, 3, "same_as", "another-org");
    g.event(1, 1);
    g.event(2, 2);
    g.event(3, 3);
    expect(await readNode(g.db, org, name(2), machine)).toBeNull();
    const root = await readNodeView(g.db, org, name(1), machine);
    expect(root?.urns).toEqual([name(1)]);
    expect(root?.recent.map(row => row.subject)).toEqual([name(1)]);
    expect(root?.truncated).toBeUndefined();
    const other = await readNeighbours(g.db, org, name(1), 2, 60, machine);
    expect(other?.nodes.map(n => n.id)).toEqual([name(1)]);
    expect(other?.edges).toEqual([]);
    const results = await searchNodes(g.db, org, { is: "work", limit: 3 }, machine);
    expect(results.map(node => node.id)).toEqual([name(4), name(3), name(1)]);
    expect(await identities(g.db, org, [1, 2, 3].map(name), machine)).toEqual({
      groups: [[name(1)], [name(3)]], truncated: false,
    });
    for (const reader of [{ ...machine, app: "operate" }, { ...machine, principals: [principal] }, { ...machine, teams: [team] }]) {
      const view = await readNodeView(g.db, org, name(1), reader);
      expect(view?.urns).toEqual([name(1), name(2), name(3)]);
      expect(view?.records.length).toBe(deleted ? 2 : 3);
      expect(view?.recent.map(row => row.subject)).toEqual([name(3), name(2), name(1)]);
      const all = await readNeighbours(g.db, org, name(1), 2, 60, reader);
      expect(all?.edges).toEqual([{ from: name(1), rel: "about", to: name(4) }]);
      expect(await identities(g.db, org, [name(1)], reader)).toEqual({
        groups: [[name(1), name(2), name(3)]], truncated: false,
      });
    }
  });

  it("does not spend an identity budget on hidden links or ordinary edges", async () => {
    const g = graph();
    g.set(1);
    for (let i = 2; i <= 600; i++) {
      g.set(i, restricted);
      g.link(i, 1);
    }
    g.link(700, 1);
    g.link(701, 1, "from");
    const endpoint = await readNode(g.db, org, name(1), machine);
    expect(endpoint?.urns).toEqual([name(1), name(700)]);
    expect(endpoint?.truncated).toBeUndefined();
    expect(g.calls()).toBeLessThanOrEqual(2);
  });

  it("distinguishes a full clique from one more name beyond 500 internal directed links", async () => {
    const g = graph();
    for (let i = 0; i < MAX_IDENTITY; i++) {
      g.set(i);
      for (let j = 0; j < MAX_IDENTITY; j++) g.link(i, j);
    }
    const all = Array.from({ length: MAX_IDENTITY }, (_, i) => name(i));
    const complete = await readNode(g.db, org, name(0), machine);
    expect(complete?.urns).toEqual(all);
    expect(complete?.truncated).toBeUndefined();
    g.link(MAX_IDENTITY - 1, MAX_IDENTITY);
    const cut = await readNode(g.db, org, name(0), machine);
    expect(cut?.urns).toEqual(all);
    expect(cut?.truncated).toBe(true);
  });

  it("preserves arrival order across names and discards private events before taking the last ten", async () => {
    const g = graph();
    g.link(1, 2);
    const publicEvents: string[] = [];
    for (let n = 1; n <= 60; n++) {
      const skip = n > 41 || n % 5 === 0;
      g.event(n % 3 ? 1 : 2, n, skip);
      if (!skip) publicEvents.unshift("event_nr_" + n);
    }
    const summary = await readNodeView(g.db, org, name(2), machine);
    expect(summary?.recent.map(row => row.id)).toEqual(publicEvents.slice(0, 10));
    expect(summary?.truncated).toBe(true);
    expect(JSON.stringify(summary)).not.toContain("drive");
  });

  it("keeps the nearest 500 unique visible relationships without a name cap across independent groups", async () => {
    const g = graph();
    g.set(0);
    for (let i = 1; i <= 600; i++) { g.set(i, restricted); g.link(i, 0, "about"); }
    for (let i = 601; i <= 700; i++) {
      for (const rel of LINK_RELATIONS) if (rel !== "same_as") g.link(i, 0, rel);
    }
    const walk = await readNeighbours(g.db, org, name(0), 1, 200, machine);
    expect(walk?.edges).toHaveLength(500);
    expect(walk?.truncated).toBe(true);
    expect(walk?.nodes).toHaveLength(85);
    expect(walk?.nodes.slice(1).every(n => n.id >= name(601))).toBe(true);
    expect(g.calls()).toBeLessThanOrEqual(4);
  });

  it("uses the read-ahead set only to answer the individual closures and cuts", async () => {
    const g = graph();
    // Reverse direction in alternate chains. Some have more than 32 names.
    const lengths = [32, 48, 1, 3, 33, 31];
    for (const [i, n] of lengths.entries()) {
      const first = (i + 1) * 100;
      g.link(first, 0, "from");
      for (let j = first; j < first + n - 1; j++) i % 2 ? g.link(j, j + 1) : g.link(j + 1, j);
    }
    const walk = await readNeighbours(g.db, org, name(0), 1, 7, machine);
    expect(walk?.nodes).toHaveLength(7);
    expect(walk?.truncated).toBe(true);
    for (const [i, n] of lengths.entries()) {
      const node = walk!.nodes[i + 1]!;
      expect(node.urns).toEqual(Array.from({ length: Math.min(MAX_IDENTITY, n) }, (_, k) => name((i + 1) * 100 + k)));
      expect(!!node.truncated).toBe(n > MAX_IDENTITY);
    }
    expect(g.calls()).toBeLessThanOrEqual(8);
  });

  it("counts eligible initial seeds toward the separate ranking limit", async () => {
    const g = graph();
    const many = Array.from({ length: MAX_GROUPED + 1 }, (_, i) => name(i));
    g.set(0, restricted);
    const grouped = await identities(g.db, org, many, machine);
    expect(grouped.groups).toHaveLength(MAX_GROUPED);
    expect(grouped.truncated).toBe(false);
    const full = await identities(g.db, org, many, { ...machine, principals: [principal] });
    expect(full.groups).toHaveLength(MAX_GROUPED);
    expect(full.truncated).toBe(true);
  });
});
