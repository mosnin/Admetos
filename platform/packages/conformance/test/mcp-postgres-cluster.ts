import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Pool } from "pg";

// Private Unix socket and fresh cluster only. Never use a configured DSN.
export async function withLocalPostgres(
  bin: string,
  check: (socket: string, pool: (user: string) => Pool) => Promise<void>,
) {
  if (!isAbsolute(bin)) throw Error("Expected an absolute PostgreSQL tools directory");
  const root = await mkdtemp("/tmp/admetos-mcp-");
  const data = join(root, "data");
  const run = (program: string, ...args: string[]) => execFileSync(join(bin, program), args, {
    cwd: root, env: { PATH: "/usr/bin:/bin", LC_ALL: "C", HOME: root }, encoding: "utf8", timeout: 35_000,
  });
  const pools: Pool[] = [];
  const clients: Promise<void>[] = [];
  const connect = (user: string) => {
    const pool = new Pool({
      host: root, port: 5432, database: "postgres", user, ssl: false,
      application_name: "node-redemptions", max: 10, connectionTimeoutMillis: 5000, statement_timeout: 8000,
    });
    // pg-pool may remove a client from its list before the socket closes.
    // An immediate fast shutdown can then interrupt that client with 57P01.
    pool.on("connect", client => {
      clients.push(new Promise<void>(resolve => client.once("end", resolve)));
    });
    pools.push(pool);
    return pool;
  };
  async function drain() {
    await Promise.all(pools.map(pool => pool.end()));
    await Promise.all(clients);
  }
  let started = false;
  try {
    run("initdb", "-D", data, "--no-locale", "--encoding=UTF8", "--username=fixture",
      "--auth-local=trust", "--auth-host=reject");
    run("pg_ctl", "-D", data, "-l", join(root, "postgres.log"), "-w", "-t", "25", "-o",
      "-h '' -k " + root + " -p 5432 -c unix_socket_permissions=0700", "start");
    started = true;
    await check(root, connect);
  } finally {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([drain(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("PostgreSQL clients are still open")), 8000);
      })]);
    } finally {
      clearTimeout(timer);
      if (started) run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop");
      await rm(root, { recursive: true, force: true });
    }
  }
}
