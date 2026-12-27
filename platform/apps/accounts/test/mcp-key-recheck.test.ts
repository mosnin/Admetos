import { expect, it, vi } from "vitest";
import { accessKeyUse, mintAccessKey } from "../src/access-keys.js";
import * as identities from "../src/mcp-identity.js";
import { org, setup } from "./helpers.js";

const axes = ["missing", "ambiguous", "revoked", "expired", "membership", "unverified",
  "narrow", "role", "name", "team"] as const;
const cases = 1 << axes.length;

// Every experiment starts at the same state, including a successful
// prior use. Both readers see the same intervening changes. Roll back
// their audit records separately so we can compare both the claims and
// the effect of the statement. Only small integer flags leave the test.
it("matches a fresh redemption on 1,024 independent key and membership histories", async () => {
  const env = await setup();
  const { db, audit } = env.auth.security;
  const { owner, id } = await org(env, "acme");
  const { key } = await mintAccessKey(db, (await env.auth.$context).adapter, audit, {
    name: "Comparison", userId: owner.id, organizationId: id, scopes: ["org:read", "context:read"],
    days: 1, requiresSelection: false,
  });
  const sqlite = env.sqlite;
  const now = Date.now();
  const team = "tem_" + "b".repeat(26);
  const name = "Alternate";
  sqlite.prepare("insert into orgTeam(id,organizationId,name,createdAt,updatedAt) values (?,?,?,1,1)").run(team, id, "Test");
  const change = [
    () => sqlite.prepare("update mcpAccessKey set keyHash='removed'").run(),
    () => sqlite.prepare("insert into member(id,userId,organizationId,role,createdAt) values ('ambiguous',?,?,'owner',1)")
      .run(owner.id, id),
    () => sqlite.prepare("update mcpAccessKey set revokedAt=?").run(now),
    () => sqlite.prepare("update mcpAccessKey set expiresAt=?").run(now),
    () => sqlite.prepare("insert into membershipVersion(organizationId,userId,version) values(?,?,1) " +
      "on conflict(organizationId,userId) do update set version=version+1").run(id, owner.id),
    () => sqlite.prepare("update user set emailVerified=0 where id=?").run(owner.id),
    () => sqlite.prepare("update mcpAccessKey set scopes=?").run('["context:read"]'),
    () => sqlite.prepare("update member set role='member' where userId=? and organizationId=?").run(owner.id, id),
    () => sqlite.prepare("update organization set name=? where id=?").run(name, id),
    () => sqlite.prepare("insert into orgTeamMember(teamId,organizationId,userId,createdAt) values(?,?,?,1)").run(team, id, owner.id),
  ];
const events = sqlite.prepare("select action, outcome from auditLog where action in ('mcp_key.used','mcp_key.refused') order by seq");
  const observe = async (run: ReturnType<typeof accessKeyUse>) => {
    sqlite.exec("savepoint attempt");
    try {
      const claim = await run(key, null).catch((error: { body?: { error?: string } }) => {
        if (error.body?.error !== "invalid_grant") throw error;
        return undefined;
      });
      const log = events.all().slice(1) as { action: string; outcome: string }[];
      return { claim, log };
    } finally { sqlite.exec("rollback to attempt; release attempt"); }
  };
  const cold = accessKeyUse(db, audit, () => now, false);
  const reads = vi.spyOn(identities, "credentialState");
  const rows = [];
  try {
    for (let bits = 0; bits < cases; bits++) {
      sqlite.exec("savepoint history");
      try {
        const warm = accessKeyUse(db, audit, () => now, true);
        await warm(key, null);
        for (let j = 0; j < change.length; j++) if (bits & (1 << j)) change[j]!();
        reads.mockClear();
        const outcome = await observe(warm);
        const checked = reads.mock.calls.length;
        const baseline = await observe(cold);
        if (checked !== Number(bits !== 0) || JSON.stringify(outcome) !== JSON.stringify(baseline)) {
          throw Error("Repeat and ordinary redemption differ at history " + bits);
        }
        const { claim, log } = outcome;
        const event = log[0];
        if (log.length > 1 || (claim ? event?.action !== "mcp_key.used" || event.outcome !== "success" :
          event && (event.action !== "mcp_key.refused" || event.outcome !== "failure"))) {
          throw Error("Wrong audit result at history " + bits);
        }
        const flags = Number(!!event) | Number(!!claim) << 1 | Number(!checked) << 2 |
          Number(claim?.scopes.join(" ") === "context:read") << 3 | Number(claim?.org.role === "member") << 4 |
          Number(claim?.org.name === name) << 5 | Number(!!claim?.org.teams?.includes(team)) << 6;
        const expected = Number((bits & 3) === 0) | Number((bits & 63) === 0) << 1 |
          Number(bits === 0) << 2 | ((bits & 63) === 0 ? bits >> 6 : 0) << 3;
        if (flags !== expected) throw Error("Independent key model disagrees at history " + bits);
        rows.push(flags);
      } finally { sqlite.exec("rollback to history; release history"); }
    }
  } finally { reads.mockRestore(); }
  expect(rows).toHaveLength(1024);
  expect(rows.filter(row => row & 2)).toHaveLength(16);
  expect(rows.filter(row => row & 1)).toHaveLength(256);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_KEY_HISTORIES " + JSON.stringify({ axes, rows }));
}, 60_000);
