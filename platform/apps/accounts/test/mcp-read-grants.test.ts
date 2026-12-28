import { createHash } from "node:crypto";
import { it, expect } from "vitest";
import { MCP_READ_GRANT_MAX } from "@admetos/contracts";
import { cheapPasswordHasher, setup } from "./helpers.js";

const exhaustive = process.env.MCP_GRANT_AUDIT === "1";

async function fixture(limit: number) {
  const { sqlite, auth } = await setup({ passwordHasher: cheapPasswordHasher });
  const boundary = {
    version: 1, mode: "custom", graph: false, readGrantLimit: limit,
    apps: [{ app: "notes", binding: "sha256:" + "a".repeat(64), scopes: ["context:read"], tools: ["get"] }],
  };
  const receipt = { revision: 1, digest: "sha256:" + "b".repeat(64), nonce: crypto.randomUUID() };
  sqlite.exec(`
    insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
    insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
    create trigger stop_audit before insert on auditLog when new.target='fault' begin
      select raise(abort, 'test interrupted audit');
    end;
  `);
  sqlite.prepare(`insert into mcpIssueFixedRead values
    ('k','u','o','Phone','["context:read"]',?,'hint',null,unixepoch()*1000,unixepoch()*1000+3600000,?,?,null,null)`)
    .run("c".repeat(64), JSON.stringify(boundary), JSON.stringify(receipt));
  const input = {
    keyId: "k", userId: "u", organizationId: "o", app: "notes", limit,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    detail: { via: "mcp", scopes: "context:read", purpose: "call" as const, tool: "get" },
  };
  const reserve = auth.security.audit.reserveFixedRead.bind(auth.security.audit);
  return { sqlite, input, reserve };
}

// The model has two mutable variables. Enumerate every history prefix.
// A savepoint reuses the exact same persisted prefix for each successor.
// Lost acknowledgement commits the statement and discards its result.
it("checks the SQLite exchange and audit against the read grant state machine", async () => {
  const depth = exhaustive ? 5 : 2;
  const actions = ["grant", "lost", "abort", "owner", "workspace", "key", "expired", "limit", "revoke"] as const;
  const totals = { checked: 0, granted: 0, lost: 0, failed: 0, denied: 0, revocations: 0 };
  const transcript = createHash("sha256");
  for (const limit of [1, 3, 5]) {
    const { sqlite, input, reserve } = await fixture(limit);
    const state = sqlite.prepare(`select readGrantLimit as cap, readGrantsUsed as used, revokedAt is not null as closed
      from mcpAccessKey where id='k'`);
    const ledger = sqlite.prepare(`select target,"userId","organizationId",json_extract(detail,'$.readGrantNumber') as n,
      json_extract(detail,'$.readGrantLimit') as cap from auditLog where action='token.exchanged' order by seq`);
    const revoke = sqlite.prepare(`update mcpAccessKey set revokedAt=unixepoch()*1000 where id='k' and revokedAt is null`);
    async function visit(path: string, used: number, closed: boolean): Promise<void> {
      if (path.length === depth) return;
      for (const [index, action] of actions.entries()) {
        const sequence = path + index;
        sqlite.exec("savepoint branch");
        try {
          const eligible = !closed && used < limit;
          const spend = eligible && (action === "grant" || action === "lost");
          const fault = eligible && action === "abort";
          const after = used + Number(spend);
          const revoked = closed || action === "revoke";
          let observed = "D";
          if (action === "revoke") {
            revoke.run();
            totals.revocations++;
            observed = "R";
          } else {
            const active = {
              ...input, app: action === "abort" ? "fault" : input.app,
              organizationId: action === "workspace" ? "other" : input.organizationId,
              userId: action === "owner" ? "other" : input.userId,
              keyId: action === "key" ? "other" : input.keyId,
              limit: action === "limit" ? limit + 1 : limit,
              expiresAt: action === "expired" ? 1 : input.expiresAt,
            };
            let result: boolean | undefined;
            try { result = await reserve(active); }
            catch (e) {
              if (!(e instanceof Error) || !e.message.includes("test interrupted audit")) throw e;
            }
            if (result !== (fault ? undefined : spend)) throw Error(`Bad debit at ${limit}/${sequence}`);
            if (result === undefined) { totals.failed++; observed = "A"; }
            else if (!result) totals.denied++;
            else if (action === "lost") { totals.lost++; observed = "L"; }
            else { totals.granted++; observed = "G"; }
          }
          const persisted = state.get() as { cap: number; used: number; closed: number };
          const entries = ledger.all() as { target: string; userId: string; organizationId: string; n: number; cap: number }[];
          if (persisted.cap !== limit || persisted.used !== after || persisted.closed !== Number(revoked) ||
            entries.length !== after || entries.some((e, i) => e.n !== i + 1 || e.cap !== limit || e.target !== "notes" ||
              e.userId !== "u" || e.organizationId !== "o")) throw Error(`Bad ledger at ${limit}/${sequence}`);
          transcript.update(`${limit}/${sequence}/${observed}/${persisted.used}/${persisted.closed}\n`);
          totals.checked++;
          await visit(sequence, after, revoked);
        } finally { sqlite.exec("rollback to branch; release branch"); }
      }
    }
    try {
      await visit("", 0, false);
      expect(state.get()).toEqual({ cap: limit, used: 0, closed: 0 });
      expect(ledger.all()).toEqual([]);
    } finally { sqlite.close(); }
  }
  expect(totals.checked).toBe(3 * (9 ** (depth + 1) - 9) / 8);
  if (exhaustive) console.log("MCP_READ_GRANTS", JSON.stringify({ ...totals, depth, digest: transcript.digest("hex") }));
}, 180_000);

it("checks all combinations of debit identity, remaining capacity, expiry, revocation and audit availability", async () => {
  const { sqlite, input, reserve } = await fixture(1);
  const fields = ["owner", "workspace", "key", "limit", "remaining", "active", "validTime", "audit"];
  const outcomes: string[] = [];
  const usage = sqlite.prepare("select readGrantsUsed as n from mcpAccessKey");
  try {
    for (let mask = 0; mask < 256; mask++) {
      const bit = (i: number) => Boolean(mask & (1 << i));
      sqlite.exec("savepoint case_start");
      try {
        if (!bit(4)) expect(await reserve(input)).toBe(true);
        if (!bit(5)) sqlite.exec("update mcpAccessKey set revokedAt=unixepoch()*1000");
        const changed = {
          ...input, userId: bit(0) ? input.userId : "other", organizationId: bit(1) ? input.organizationId : "other",
          keyId: bit(2) ? input.keyId : "other", limit: bit(3) ? 1 : 2, expiresAt: bit(6) ? input.expiresAt : 1,
          app: bit(7) ? input.app : "fault",
        };
        let observed: string;
        try { observed = await reserve(changed) ? "grant" : "deny"; }
        catch (e) {
          if (!(e instanceof Error) || !e.message.includes("test interrupted audit")) throw e;
          observed = "abort";
        }
        expect(observed).toBe(mask === 255 ? "grant" : mask === 127 ? "abort" : "deny");
        expect(usage.get()).toEqual({ n: Number(!bit(4) || mask === 255) });
        outcomes.push(observed);
      } finally { sqlite.exec("rollback to case_start; release case_start"); }
    }
  } finally { sqlite.close(); }
  if (exhaustive) console.log("MCP_READ_GRANT_GRID", JSON.stringify({ fields, outcomes }));
});

if (exhaustive) it("reaches the last allowed ordinal and stops on the next attempt", async () => {
  const { sqlite, input, reserve } = await fixture(MCP_READ_GRANT_MAX);
  try {
    for (let count = 1; count <= MCP_READ_GRANT_MAX; count++) {
      if (!await reserve(input)) throw Error("Premature refusal at ordinal " + count);
    }
    expect(await reserve(input)).toBe(false);
    expect(sqlite.prepare(`select count(*) as total, count(distinct json_extract(detail,'$.readGrantNumber')) as ordinals,
      max(json_extract(detail,'$.readGrantNumber')) as last from auditLog where action='token.exchanged'`).get())
      .toEqual({ total: MCP_READ_GRANT_MAX, ordinals: MCP_READ_GRANT_MAX, last: MCP_READ_GRANT_MAX });
    console.log("MCP_READ_GRANT_EDGE", JSON.stringify({ total: MCP_READ_GRANT_MAX, denied: 1 }));
  } finally { sqlite.close(); }
}, 60_000);
