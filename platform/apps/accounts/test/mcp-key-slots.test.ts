import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { sql } from "kysely";
import { MCP_FIXED_INPUT_TOOLS, McpBoundary } from "@admetos/contracts";
import { spentReadTickets } from "../src/mcp-read-slots.js";
import { cheapPasswordHasher, setup } from "./helpers.js";

const exhaustive = process.env.MCP_KEY_SLOT_AUDIT === "1";
const grant = (n: number) => McpBoundary.parse({
  version: 1, mode: "custom", graph: false, readGrantLimit: n, oncePerTool: true, expiresAt: 2000000000,
  fixedReadListDigest: "sha256:" + "b".repeat(64),
  fixedReadInputs: { v: 1, nonce: crypto.randomUUID(),
    hashes: Array.from({ length: n }, (_, i) => "sha256:" + String(i).padStart(64, "0")) },
  apps: [{ app: "notes", binding: "sha256:" + "a".repeat(64), scopes: ["context:read"],
    tools: Array.from({ length: n }, (_, i) => "get_" + String(i).padStart(2, "0")) }],
});

async function fixture(n: number) {
  const { sqlite: db, auth } = await setup({ passwordHasher: cheapPasswordHasher });
  db.exec(`
    insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
    insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
  `);
  const create = db.prepare(`insert into mcpIssueFixedRead values
    ('k','u','o','Review','["context:read"]',?,'hint',null,unixepoch()*1000,unixepoch()*1000+3600000,?,?,null,null)`);
  create.run("c".repeat(64), JSON.stringify(grant(n)), JSON.stringify({
    revision: 1, digest: "sha256:" + "d".repeat(64), nonce: crypto.randomUUID(),
  }));
  const send = db.prepare(`insert into mcpReserveFixedSlot values
    (?,unixepoch()*1000,'o','u','k','notes',null,'{}',cast(? as integer),unixepoch()+45) returning id,slot`);
  const state = db.prepare(`select readGrantMask as mask, readGrantsUsed as used, (select count(*) from auditLog
    where action='token.exchanged') as events from mcpAccessKey where id='k'`);
  const last = db.prepare(`select json_extract(detail,'$.readGrantNumber') as ordinal,
    json_extract(detail,'$.readGrantSlot') as slot from auditLog where id=?`);
  return { db, audit: auth.security.audit, send, last, state: () => state.get() as { mask: number; used: number; events: number } };
}

it("prevents a pooled writer, a reset or a malformed slot from consuming a ticket", async () => {
  const { db, audit, send, state } = await fixture(3);
  try {
    const input = {
      guard: () => sql`1`, keyId: "k", userId: "u", organizationId: "o", app: "notes", limit: 3,
      expiresAt: Math.floor(Date.now() / 1000) + 45,
      detail: { via: "mcp", scopes: "context:read", purpose: "call" as const, tool: "get_00" },
    };
    await expect(audit.reserveFixedRead(input)).rejects.toThrow();
    await expect(audit.reserveFixedReads({ ...input, reads: [input, input] })).rejects.toThrow();
    for (const slot of [-1, 3, 12]) expect(() => send.get("wrong", slot)).toThrow();
    expect(send.get("one", 1)).toEqual({ id: "one", slot: 1 });
    for (const update of [
      "readGrantMask=0", "readGrantMask=null", "readGrantsUsed=2", "readGrantMask=3",
      "readGrantMask=1,readGrantsUsed=2", "readGrantMask=7,readGrantsUsed=2", "readGrantMask=10,readGrantsUsed=2",
    ]) expect(() => db.exec("update mcpAccessKey set " + update)).toThrow();
    expect(state()).toEqual({ mask: 2, used: 1, events: 1 });
    expect(() => spentReadTickets(3, 3, 1)).toThrow();
    expect(() => spentReadTickets(8, 3, 1)).toThrow();
    expect(() => spentReadTickets(1, 13, 1)).toThrow();
  } finally { db.close(); }
});

it("preserves spent tickets on conflicting ids, key hashes and audit references", async () => {
  const { db, send, state } = await fixture(2);
  try {
    send.get("one", 1);
    const insert = db.prepare(`insert or replace into mcpAccessKey
      (id,userId,organizationId,name,scopes,keyHash,hint,createdAt,expiresAt)
      values (?,'u','o','Ordinary','["context:read"]',?,'hint',1,3600000)`);
    const other = "f".repeat(64);
    expect(() => insert.run("k", other)).toThrow(/fixed read key/);
    expect(() => insert.run("different", "c".repeat(64))).toThrow(/fixed read key/);
    expect(() => db.exec(`insert or replace into mcpAccessKey
      (id,userId,organizationId,name,scopes,keyHash,hint,createdAt,expiresAt,requiresSelection,
        fixedReadDigest,readGrantLimit,readGrantRef,readGrantMask)
      select 'new',userId,organizationId,name,scopes,'${other}',hint,createdAt,expiresAt,requiresSelection,
        fixedReadDigest,readGrantLimit,readGrantRef,0 from mcpAccessKey where id='k'`)).toThrow(/fixed read key/);
    insert.run("different", other);
    for (const collision of ["id", "keyHash"]) {
      expect(() => db.exec(`update or replace mcpAccessKey set "${collision}"=
        (select "${collision}" from mcpAccessKey where id='k') where id='different'`)).toThrow(/fixed read key/);
    }
    expect(state()).toEqual({ mask: 2, used: 1, events: 1 });
    expect(db.prepare("select count(*) as n from mcpAccessKey").get()).toEqual({ n: 2 });
    expect(() => send.get("repeat", 1)).toThrow();
    expect(send.get("two", 0)).toEqual({ id: "two", slot: 0 });
  } finally { db.close(); }
});

// Reach every subset in increasing slot order. Attempt every next read,
// including every duplicate. Savepoints restore the exact stored prefix.
it("matches every spend transition for every supported exact selection size", async () => {
  const width = exhaustive ? MCP_FIXED_INPUT_TOOLS : 5;
  const digest = createHash("sha256");
  const stats = { width, states: 0, attempts: 0, issued: 0, repeats: 0 };
  for (let n = 1; n <= width; n++) {
    const { db, send, last, state } = await fixture(n);
    try {
      const table = Array<string>(2 ** n);
      function visit(current: number[], lower: number) {
        const snapshot = state();
        const actual = spentReadTickets(snapshot.mask, n, snapshot.used);
        if (actual.join() !== current.join() || snapshot.used !== snapshot.events || table[snapshot.mask] !== undefined) {
          throw Error("Inconsistent mask state");
        }
        stats.states++;
        let line = "";
        for (let i = 0; i < n; i++) {
          const fresh = !current.includes(i + 1);
          const id = "event-" + (++stats.attempts);
          db.exec("savepoint next_slot");
          let committed = false;
          try {
            const row = send.get(id, i) as { id: string; slot: number };
            committed = row.id === id && row.slot === i;
          } catch (error) {
            if (fresh || !String(error).includes("Per-tool read unavailable")) throw error;
          }
          if (committed !== fresh) throw Error("Wrong ticket decision");
          const expected = fresh ? current.concat(i + 1).sort((a, b) => a - b) : current;
          const next = state();
          const event = last.get(id) as { ordinal: number; slot: number } | undefined;
          if (spentReadTickets(next.mask, n, next.used).join() !== expected.join() || next.events !== expected.length ||
              (fresh ? event?.ordinal !== next.used || event.slot !== i + 1 : event !== undefined)) throw Error("Inconsistent audit or debit");
          stats[fresh ? "issued" : "repeats"]++;
          line += (fresh ? "+" : "-") + next.mask + ",";
          if (i >= lower) visit(expected, i + 1);
          db.exec("rollback to next_slot; release next_slot");
        }
        table[snapshot.mask] = line;
      }
      visit([], 0);
      for (let i = 0; i < table.length; i++) {
        if (!table[i]) throw Error("Missing mask");
        digest.update(n + ":" + i + ":" + table[i] + "\n");
      }
      expect(state()).toEqual({ mask: 0, used: 0, events: 0 });
    } finally { db.close(); }
  }
  expect(stats.states).toBe(2 ** (width + 1) - 2);
  expect(stats.attempts).toBe((width - 1) * 2 ** (width + 1) + 2);
  expect(stats.issued).toBe(stats.repeats);
  if (exhaustive) console.log("MCP_KEY_SLOTS " + JSON.stringify({ ...stats, digest: digest.digest("hex") }));
}, 90_000);
