import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { expect, it } from "vitest";
import { Pool } from "pg";
import { mcpDigest } from "@admetos/contracts";
import { MCP_POSTGRES_READ_REDEMPTIONS_SQL, postgresMcpReadRedemptions } from "@admetos/sdk/mcp";
import {
  MCP_POSTGRES_COMMANDS_SQL, postgresMcpCommands, prunePostgresMcpCommands,
} from "@admetos/sdk/mcp-commands";
import { verifyMcpCommandOrder } from "../src/mcp-command-order.js";
import { verifyMcpCommands } from "../src/mcp-commands.js";
import { verifyPythonPostgres } from "./mcp-postgres-python.js";
import { verifyMcpReadRedemptions } from "../src/mcp-redemptions.js";

// Local Unix socket in a new, private directory. No TCP listener, database
// URL, installed cluster or remote mode. Use the CI host's PostgreSQL tools.
const bin = process.env.MCP_PG_BIN;
it.skipIf(!bin)("exercises concurrent claims against an isolated PostgreSQL primary", async () => {
  if (!isAbsolute(bin!)) throw Error("Expected an absolute PostgreSQL tools directory");
  const root = await mkdtemp("/tmp/admetos-mcp-");
  const data = join(root, "data");
  const run = (program: string, ...args: string[]) => execFileSync(join(bin!, program), args, {
    cwd: root, env: { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: root }, encoding: "utf8", timeout: 35_000,
  });
  const connect = (user: string) => new Pool({
    host: root, port: 5432, database: "postgres", user, ssl: false,
    application_name: "node-redemptions", max: 10, connectionTimeoutMillis: 5000, statement_timeout: 8000,
  });
  async function rows(pool: Pool, statement: string, values: string[] = []) {
    return (await pool.query(statement, values)).rows;
  }
  let started = false;
  try {
    run("initdb", "-D", data, "--no-locale", "--encoding=UTF8", "--username=fixture",
      "--auth-local=trust", "--auth-host=reject");
    run("pg_ctl", "-D", data, "-l", join(root, "postgres.log"), "-w", "-t", "25", "-o",
      "-h '' -k " + root + " -p 5432 -c unix_socket_permissions=0700", "start");
    started = true;
    const owner = connect("fixture");
    const service = connect("product");
    const cleaner = connect("cleanup");
    try {
      // The driver method accepts SQL text and bound parameters. Every
      // statement is a fixed SDK constant. No statement comes from a client.
      await owner.query(MCP_POSTGRES_COMMANDS_SQL);
      await owner.query(MCP_POSTGRES_READ_REDEMPTIONS_SQL);
      await owner.query(`create role product login;
        create role cleanup login;
        grant usage on schema admetos_mcp to product, cleanup;
        grant select, insert, delete on admetos_mcp.read_redemptions to product;
        grant select, insert (org_id, operation, input_digest), update (completed_at)
          on admetos_mcp.commands to product;
        grant select, delete on admetos_mcp.commands to cleanup;`);
      const store = () => postgresMcpCommands((text, values) => rows(service, text, values));
      const tickets = () => postgresMcpReadRedemptions((text, values) => rows(service, text, values));
      const ticket = await mcpDigest("one read");
      const expires = Math.floor(Date.now() / 1000) + 60;
      const competing = await Promise.all(Array.from({ length: 32 }, () => tickets().redeem(ticket, expires)));
      expect(competing.filter(Boolean)).toHaveLength(1);
      expect(await tickets().redeem(ticket, expires)).toBe(false);
      // The service may only delete expired rows, even with no predicate.
      expect(await rows(service, "delete from admetos_mcp.read_redemptions returning ticket")).toEqual([]);
      await expect(rows(service, "update admetos_mcp.read_redemptions set expires_at=1")).rejects.toMatchObject({ code: "42501" });
      for (const bad of [1, expires + 120]) {
        await expect(rows(service, "insert into admetos_mcp.read_redemptions (ticket, expires_at) values ($1,$2)",
          [await mcpDigest("invalid"), String(bad)])).rejects.toMatchObject({ code: "42501" });
      }
      await rows(owner, `insert into admetos_mcp.read_redemptions
        select 'sha256:' || lpad(to_hex(g),64,'0'), 1 from generate_series(1,17) g`);
      for (const remaining of [9, 1, 0]) {
        expect(await tickets().redeem(await mcpDigest(remaining), expires)).toBe(true);
        expect(await rows(service, "select count(*)::int n from admetos_mcp.read_redemptions where expires_at = 1"))
          .toEqual([{ n: remaining }]);
      }
      expect(await tickets().redeem(ticket, expires)).toBe(false);
      expect(await verifyMcpReadRedemptions({ open: tickets })).toMatchObject({ ok: true, contenders: 32 });
      if (process.env.MCP_PYTHON_POSTGRES) {
        await verifyPythonPostgres(process.env.MCP_PYTHON_POSTGRES, root, owner, service);
      }
      const check = await verifyMcpCommands({ open: store });
      expect(check).toMatchObject({ ok: true, completed: 1, unresolved: 2, contenders: 8, approved: false });
      expect(await rows(owner, `select completed_at is not null as complete, count(*)::int as count
        from admetos_mcp.commands group by complete order by complete`)).toEqual([
        { complete: false, count: 2 }, { complete: true, count: 1 },
      ]);
      // A bound organization value can contain quotes. Its exact UTF-8
      // representation, case and composition remain part of identity.
      const operation = await mcpDigest("operation"), input = await mcpDigest("input");
      for (const org of ["Team's", "team's", "é", "e\u0301"]) {
        expect(await store().reserve(operation, input, org)).toBe("start");
        expect(await store().observe(operation, org)).toEqual({ operation, state: "submitted", digest: input });
      }
      // Only the maintenance role can remove rows. Service updates cannot
      // change the tenant or a command's immutable input.
      expect((await rows(owner, `select has_table_privilege('product','admetos_mcp.commands','DELETE') as del,
        has_column_privilege('product','admetos_mcp.commands','input_digest','UPDATE') as change,
        has_schema_privilege('product','admetos_mcp','CREATE') as create`))[0]).toEqual({ del: false, change: false, create: false });
      // Exercise actual policies under the two non-owner identities.
      // Cleanup can never erase a pending row or a recent completion,
      // even if its caller omits the time predicate. Completion can
      // only move from pending to the database statement timestamp.
      expect((await rows(owner, `select relrowsecurity as enabled from pg_class
        where oid='admetos_mcp.commands'::regclass`))[0]?.enabled).toBe(true);
      expect((await cleanupAll()).length).toBe(0);
      async function cleanupAll() { return rows(cleaner, `delete from admetos_mcp.commands returning 1`); }
      expect((await rows(service, `update admetos_mcp.commands set completed_at=null
        where completed_at is not null returning 1`)).length).toBe(0);
      await expect(rows(service, `update admetos_mcp.commands set completed_at=now()-interval '40 days'
        where completed_at is null`)).rejects.toMatchObject({ code: "42501" });
      await expect(rows(service, `update admetos_mcp.commands set completed_at=null
        where completed_at is null`)).rejects.toMatchObject({ code: "42501" });
      await expect(rows(cleaner, `update admetos_mcp.commands set completed_at=statement_timestamp()`))
        .rejects.toMatchObject({ code: "42501" });
      await rows(owner, `update admetos_mcp.commands set started_at=now() - interval '100 days' where completed_at is null`);
      expect(await cleanupAll()).toHaveLength(0);
      await rows(owner, `insert into admetos_mcp.commands (org_id,operation,input_digest,started_at,completed_at)
        select 'test', 'sha256:' || lpad(to_hex(g),64,'0'), $1,
          now() - interval '38 days', now() - interval '36 days' from generate_series(1,1001) g`, [input]);
      const prune = () => prunePostgresMcpCommands((text, values) => rows(cleaner, text, values));
      expect(await prune()).toBe(1000);
      expect(await prune()).toBe(1);
      expect(await prune()).toBe(0);
      expect((await rows(owner, `select count(*)::int as count from admetos_mcp.commands`))[0]?.count).toBe(7);
      const order = await verifyMcpCommandOrder({ open: store });
      expect(order.ok).toBe(true);
      if (process.env.MCP_EVIDENCE === "1") console.log("MCP_POSTGRES_ORDER " + JSON.stringify(order));
      if (process.env.MCP_EVIDENCE === "1") console.log("MCP_POSTGRES " + JSON.stringify({
        ...check, version: (await rows(owner, `show server_version`))[0]?.server_version, pruned: 1001,
      }));
    } finally { await Promise.all([owner.end(), service.end(), cleaner.end()]); }
  } finally {
    if (started) run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop");
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
