import { expect, it } from "vitest";
import { mayUse, type ConnectionPrincipal, type Grantee, type ConnectionStatus } from "@admetos/contracts";
import { availableToolkits, preferredConnection, listConnections, setInstantStatement } from "../src/store.js";
import { usable } from "../src/service.js";
import { isDirectConnection } from "../src/direct.js";
import { testD1 } from "./d1.js";

const person = { kind: "person", id: "usr_alice0001" } as const;
const peer = { kind: "person", id: "usr_bob00001" } as const;
const agent = { kind: "agent", id: "agt_0123456789abcdef" } as const;
const app = { kind: "app", id: "podium" } as const;
const subjects: ConnectionPrincipal[] = [
  person, peer, agent, { kind: "agent", id: "agt_11111111" }, app,
  { ...app, actor: person }, { ...app, actor: peer }, { ...app, actor: agent },
];
const grants: Grantee[] = [{ kind: "members" }, person, agent, app];
const org = "org_aaaaaaaa";

function fixture() {
  const { d1, raw } = testD1();
  const insert = raw.prepare(`INSERT INTO connections
    (id, org_id, owner_kind, owner_id, toolkit, provider, provider_account_id, provider_user_id, status, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?, 'local',?,?,1)`);
  const add = raw.prepare("INSERT INTO grants(connection_id, org_id, grantee, created_at) VALUES(?,?,?,1)");
  let number = 0;
  const create = (owner: string | null, mask: number, direct: boolean, status: ConnectionStatus = "active",
    workspace = org, toolkit = "github", time = 1) => {
    const id = "con_" + (++number).toString().padStart(26, "0");
    insert.run(id, workspace, owner ? "person" : "org", owner, toolkit, direct ? toolkit : "composio", id, status, time);
    grants.forEach((g, i) => {
      if (mask & (1 << i)) add.run(id, workspace, g.kind === "members" ? "members" : g.kind + ":" + g.id);
    });
    return id;
  };
  return { d1, raw, create };
}

it("matches mayUse for every combination of owner, status, direct route, grant subset and principal", async () => {
  const { d1, raw, create } = fixture();
  let checked = 0;
  const counts = new Map<string, number>();
  try {
    create(null, 15, true, "active", "org_bbbbbbbb");
    for (const status of ["pending", "active", "failed", "revoked"] as const)
      for (const owner of [null, person.id, peer.id])
        for (const direct of [true, false])
          for (let mask = 0; mask < 16; mask++) {
            const id = create(owner, mask, direct, status);
            const reference = (await listConnections(d1, org))[0];
            for (const p of subjects) {
              const eligible = reference && mayUse(reference, p);
              const { links, instant } = await availableToolkits(d1, org, p);
              const selected = await preferredConnection(d1, org, "github", p);
              if (instant || links.size !== Number(!!eligible) || links.get("github") !== (eligible ? direct : undefined) ||
                  selected?.id !== (eligible ? id : undefined) || (selected && !mayUse(selected, p))) {
                throw Error(JSON.stringify({ owner, mask, direct, p, status }));
              }
              checked++;
              if (eligible) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
              if (process.env.MCP_EVIDENCE === "1" && status === "active" && !direct) {
                console.log("MCP_LINK " + JSON.stringify({ owner: owner === null ? "org" : owner === person.id ? "self" : "peer",
                  index: subjects.indexOf(p), mask, available: links.has("github"), selected: !!selected }));
              }
            }
            raw.prepare("DELETE FROM grants WHERE connection_id = ?").run(id);
            raw.prepare("DELETE FROM connections WHERE id = ?").run(id);
          }
    expect(checked).toBe(3072);
    expect([...counts.keys()].sort()).toEqual(["agent", "app", "person"]);
  } finally {
    raw.close();
  }
}, 30_000);

it("prefers direct over delegated, then self, workspace, grant, creation time and id", async () => {
  const { d1, raw, create } = fixture();
  try {
    const ownProvider = create(person.id, 12, false);
    const orgDirect = create(null, 15, true);
    const otherDirect = create(peer.id, 12, true, "active", org, "github", 0);
    const ownDirect = create(person.id, 12, true, "active", org, "github", 2);
    create(person.id, 12, true, "failed");
    create(null, 15, true, "active", "org_bbbbbbbb");
    create(person.id, 15, true, "active", org, "unused");
    create(null, 15, false, "active", org, "linear");
    await setInstantStatement(d1, org, true, person.id, 1).run();
    expect(await availableToolkits(d1, org, person)).toEqual({ links: new Map([["github", true], ["linear", false]]), instant: true });
    for (const id of [ownDirect, orgDirect, otherDirect, ownProvider]) {
      const candidates = await listConnections(d1, org, "github");
      for (const p of subjects) {
        const permitted = usable(candidates, p);
        const best = permitted.find(isDirectConnection) ?? permitted[0];
        expect((await preferredConnection(d1, org, "github", p))?.id).toBe(best?.id);
      }
      raw.prepare("UPDATE connections SET status = 'revoked' WHERE id = ?").run(id);
    }
    expect((await availableToolkits(d1, org, person)).links.has("github")).toBe(false);
  } finally {
    raw.close();
  }
});

it("uses bounded statements for discovery and dispatch across a large workspace", async () => {
  const { d1, raw, create } = fixture();
  try {
    const size = process.env.MCP_BENCH ? 10_000 : 1_101;
    raw.exec("BEGIN");
    for (let i = 0; i < size; i++) create(i % 2 ? peer.id : null, 8, i % 23 === 0);
    const first = create(null, 1, true);
    create(null, 3, true);
    raw.exec("COMMIT");
    const calls: { sql: string; args: (string | number | null)[] }[] = [];
    const tracked = { prepare: (sql: string) => ({
      bind: (...args: (string | number | null)[]) => {
        calls.push({ sql, args });
        return d1.prepare(sql).bind(...args);
      },
    }) } as unknown as D1Database;
    const list = (db: D1Database) => availableToolkits(db, org, person);
    const best = (db: D1Database) => preferredConnection(db, org, "github", person);
    expect((await list(tracked)).links).toEqual(new Map([["github", true]]));
    const selected = await best(tracked);
    expect(selected?.id).toEqual(first);
    expect(selected?.grants).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(Math.max(...calls.map(c => c.args.length))).toBeLessThan(10);
    expect(calls[0]!.sql).not.toMatch(/credential|provider_account_id|label/i);
    const referenceList = async () => (await listConnections(d1, org)).filter(c => mayUse(c, person));
    const referenceSelect = async () => {
      const permitted = usable(await listConnections(d1, org, "github"), person);
      return permitted.find(isDirectConnection) ?? permitted[0];
    };
    expect((await referenceList()).length).toEqual(2);
    expect((await referenceSelect())?.id).toEqual(first);
    if (process.env.MCP_BENCH) {
      for (const { sql, args } of calls) {
        console.log("MCP_LINK_PLAN", JSON.stringify(raw.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail)));
      }
      // Sparse grants and a high fan-out account stress different plans.
      for (const eligible of [2, size + 2]) {
        if (eligible > 2) {
          raw.prepare("UPDATE connections SET owner_id = ? WHERE owner_kind = 'person'").run(person.id);
          raw.exec(`INSERT OR IGNORE INTO grants(connection_id, org_id, grantee, created_at)
            SELECT id, org_id, 'members', 1 FROM connections WHERE owner_kind = 'org'`);
          expect(await referenceList()).toHaveLength(eligible);
          expect((await list(d1)).links).toEqual(new Map([["github", true]]));
          expect((await best(d1))?.id).toBe((await referenceSelect())?.id);
        }
        const methods = [referenceList, () => list(d1), referenceSelect, () => best(d1)];
        const elapsed = methods.map(() => [] as number[]);
        for (let i = 0; i < 34; i++) {
          for (const j of (i % 2 ? [3, 2, 1, 0] : [0, 1, 2, 3])) {
            const start = performance.now();
            await methods[j]!();
            if (i >= 4) elapsed[j]!.push(performance.now() - start);
          }
        }
        const timings = elapsed.map(data => {
          data.sort((a, b) => a - b);
          return { p50: data[14]!, p95: data[28]! };
        });
        console.log("MCP_LINK_COST " + JSON.stringify({ size: size + 2, eligible, timings }));
      }
    }
  } finally {
    raw.close();
  }
}, process.env.MCP_BENCH ? 120_000 : 20_000);
