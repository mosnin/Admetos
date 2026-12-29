import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect } from "vitest";
import type { Pool } from "pg";
import { mcpDigest } from "@admetos/contracts";
import { MCP_POSTGRES_READ_REDEMPTIONS_SQL, postgresMcpReadRedemptions } from "@admetos/sdk/mcp";

const fixture = fileURLToPath(new URL("../../../integrations/mcp/python/tests/postgres_host.py", import.meta.url));

/** Run only inside the disposable cluster from mcp-postgres.test.ts. */
export async function verifyPythonPostgres(python: string, root: string, owner: Pool, service: Pool) {
  if (!isAbsolute(python)) throw Error("Expected the absolute test interpreter");
  const rows = async () => (await service.query<{ ticket: string }>(
    "select ticket from admetos_mcp.read_redemptions",
  )).rows.map(row => row.ticket);
  const spent = await rows();
  const shared = await Promise.all(Array.from({ length: 32 }, (_, i) => mcpDigest(["race", i])));
  const outer = await mcpDigest("no-outer-transaction");
  const expires = Math.floor(Date.now() / 1000) + 60;
  let statement = "";
  const native = postgresMcpReadRedemptions(async (sql, args) => {
    statement = sql;
    return (await service.query(sql, args)).rows;
  });

  // Block writes until PostgreSQL observes both clients queued for this
  // table. A fast sequential run would miss the interleaving entirely.
  const gate = await owner.connect();
  const race = async () => {
    await gate.query("begin");
    await gate.query("lock table admetos_mcp.read_redemptions in share mode");
    const child = promisify(execFile)(python, ["-I", "-B", fixture, root], {
      cwd: root, env: {}, encoding: "utf8", timeout: 45_000, maxBuffer: 64 * 1024,
    });
    child.child.stdin!.end(JSON.stringify({ shared, spent, outer }));
    const competing = Promise.all([child, Promise.all(shared.map(t => native.redeem(t, expires)))]);
    // Observe a child/driver failure even while the lock is still held.
    let failure: unknown;
    void competing.catch(error => { failure = error; });
    let queued = false;
    try {
      const end = performance.now() + 5_000;
      while (performance.now() < end && !failure) {
        const result = await owner.query(`select count(distinct a.application_name)::int as clients
          from pg_catalog.pg_locks l join pg_catalog.pg_stat_activity a using (pid)
          where not l.granted and l.relation='admetos_mcp.read_redemptions'::regclass
            and a.application_name in ('node-redemptions','python-redemptions')`);
        if (result.rows[0]?.clients === 2) { queued = true; break; }
        await wait(10);
      }
    } finally {
      await gate.query("rollback");
    }
    const [reply, node] = await competing;
    expect(queued).toBe(true);
    return { reply: JSON.parse(reply.stdout), node };
  };
  const { reply, node } = await race().finally(() => gate.release(true));
  expect(reply.schema).toEqual(MCP_POSTGRES_READ_REDEMPTIONS_SQL);
  expect(reply.statement).toEqual(statement);
  expect(reply.refusedOuter).toEqual(true);
  expect(reply.spent).toEqual(spent.map(() => false));
  expect(reply.shared).toEqual(node.map(value => !value));
  expect(reply.report).toEqual({
    format: "admetos.mcp-read-redemptions/v1", ok: true, approved: false,
    contenders: 32, unique: 34, repeats: 65,
  });
  const known = new Set([...spent, ...shared]);
  const after = await rows();
  expect(after).not.toContain(outer);
  expect(after).toHaveLength(known.size + 34);
  const pythonOnly = after.filter(t => !known.has(t));
  expect(pythonOnly).toHaveLength(34);
  const fresh = Math.floor(Date.now() / 1000) + 60;
  const retry = await Promise.all(pythonOnly.map(t => native.redeem(t, fresh)));
  expect(retry).toEqual(pythonOnly.map(() => false));
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_PYTHON_POSTGRES " + JSON.stringify({
    shared: shared.length, accepted: node.filter(Boolean).length + reply.shared.filter(Boolean).length,
    pythonDenied: spent.length, nodeDenied: pythonOnly.length, rows: after.length,
    refusedOuter: reply.refusedOuter, report: reply.report, concurrent: true,
  }));
}
