import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as tick } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { Pool } from "pg";
import { expect, it } from "vitest";
import {
  MCP_ACCESS_KEY_CLIENT, MCP_STATELESS_VERSION, RECEIPT_ID_HEADER,
  mcpFixedReadProof, mcpListCatalog, mcpPermit,
} from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import type { McpCatalog } from "@admetos/sdk/mcp";
import { statelessParams } from "@admetos/sdk/mcp-wire";
import { TEST_ORG } from "../src/issuer.js";
import { prepareMcpClientGuide } from "../src/mcp-client-guide.js";
import type { McpDiscoveryFixture } from "../src/mcp-discovery.js";
import { runCli } from "../src/run.js";
import { pythonFixture } from "./python-fixture.js";
import { withLocalPostgres } from "./mcp-postgres-cluster.js";

const bin = process.env.MCP_PG_BIN;
const python = process.env.MCP_PYTHON_POSTGRES;
const host = fileURLToPath(new URL("../../../integrations/mcp/python/tests/postgres_product.py", import.meta.url));
const core = fileURLToPath(new URL("../", import.meta.url));
const origin = "https://notebooks.example.org";
const issuer = "https://accounts.example.invalid";
const subject = "usr_test0001";
const app = "notebooks";
const tool = "get_record";
const target = "one_1";
const url = origin + "/mcp";
const input = (dir: string) => ["--init-mcp-postgres", app, "--origin", origin, "--issuer", issuer, "--out", dir];
const cli = (args: string[]) => runCli(args, {
  out: () => {}, err: () => {}, fetch: async () => { throw Error("Unexpected network request"); },
});

it("writes one pinned PostgreSQL service without installing or overwriting", async () => {
  const root = await mkdtemp(join(tmpdir(), "postgres-read-"));
  const dir = join(root, app);
  const args = input(dir);
  const changed = (n: number, value: string) => args.map((v, i) => i === n ? value : v);
  try {
    for (const bad of [
      args.slice(0, -1), args.concat("--apply"), changed(1, "drive"), changed(1, "invalid'app"),
      changed(3, issuer), changed(5, origin), changed(5, "http://localhost"),
      changed(5, "https://127.0.0.1"), changed(3, origin + "/path"), changed(6, "--install"),
    ]) expect(await cli(bad)).toBe(2);
    expect(await readdir(root)).toEqual([]);
    expect(await cli(args)).toBe(0);
    expect(await cli(args)).toBe(2);
    expect((await readdir(dir)).sort()).toEqual([
      "README.md", "__init__.py", "admetos.app.json", "check.py", "export.mjs", "migrations",
      "package.json", "product.mjs", "product.py", "product.test.mjs", "record_store.py", "service.json", "store.mjs",
    ]);
    expect((await readdir(join(dir, "migrations"))).sort()).toEqual([
      "01-links.sql", "02-product.sql", "03-api.sql", "04-tickets.sql", "05-grants.sql",
    ]);
    for (const path of [dir, join(dir, "migrations"), join(dir, "service.json")]) {
      if (process.platform !== "win32") expect((await stat(path)).mode & 0o077).toBe(0);
    }
    expect(JSON.parse(await readFile(join(dir, "service.json"), "utf8"))).toEqual({ issuer, appId: app, url });
    const sql = await readFile(join(dir, "migrations", "02-product.sql"), "utf8");
    expect(sql).toContain("'notebooks'::text");
    expect(sql).not.toContain("__APP__");
  } finally { await rm(root, { recursive: true, force: true }); }
});

// Only the generated, disposable fixture is executed. Child errors never
// include signed requests, credentials, SQL values or product response text.
function child(program: string, args: string[]) {
  if (!isAbsolute(program)) throw Error("An absolute executable path is required");
  return new Promise<string>((resolve, reject) => {
    const proc = execFile(program, args, {
      cwd: core, encoding: "utf8", timeout: 45_000, maxBuffer: 1 << 20, env: {},
    }, (error, result) => {
      if (error) reject(Error("Generated product fixture failed (" + (error.code ?? error.signal) + ")"));
      else resolve(result);
    });
    proc.stdin?.on("error", reject);
    proc.stdin?.end();
  });
}

async function install(owner: Pool, dir: string) {
  const sql = (name: string) => readFile(join(dir, "migrations", name + ".sql"), "utf8");
  await owner.query(`
    revoke all on schema public from public;
    revoke create, temporary on database postgres from public;
    create role record_owner nologin noinherit nobypassrls;
    create role ledger_owner nologin noinherit nobypassrls;
    create role product_reader login noinherit nobypassrls;
    create role product_tickets login noinherit nobypassrls;
    grant create on database postgres to record_owner, ledger_owner;`);
  const tx = await owner.connect();
  try {
    await tx.query("begin");
    await tx.query("set local role record_owner");
    for (const file of ["01-links", "02-product", "03-api"]) await tx.query(await sql(file));
    await tx.query("set local role ledger_owner");
    await tx.query(await sql("04-tickets"));
    await tx.query("reset role");
    await tx.query("revoke create on database postgres from record_owner, ledger_owner");
    await tx.query(await sql("05-grants"));
    await tx.query("commit");
  } catch (error) {
    await tx.query("rollback");
    throw error;
  } finally { tx.release(); }
  await owner.query("insert into admetos_read.workspaces values ('w',$1,$2),('other',$1,'org_test0002')", [issuer, TEST_ORG.id]);
  await owner.query(`
    insert into admetos_read.records values ('one_1','w','alice','Public title'),('two_2','other','alice','Secret'),
      ('three_3','w','alice','Unassigned');
    insert into admetos_read.targets select object_id,workspace_id,actor_id from admetos_read.records;`);
  const result = await owner.query(`insert into admetos_read.links
      (issuer,workspace,subject,client_id,workspace_id,actor_id,membership_version,role,active,valid_until)
    values($1,$2,$3,$4,'w','alice',1,'admin',true,now()+interval '1 hour') returning grant_id`,
    [issuer, TEST_ORG.id, subject, MCP_ACCESS_KEY_CLIENT]);
  const grant: string = result.rows[0].grant_id;
  await owner.query("insert into admetos_read.assignments values ($1,'one_1','w','alice','admin')", [grant]);
  return grant;
}

type Trial = {
  list?: boolean;
  missingMinimum?: boolean;
  id?: string;
  role?: "admin" | "member" | "owner";
  workspace?: string;
  version?: number;
  fixed?: boolean;
};
type ResponseBody = {
  jsonrpc: string;
  result?: { structuredContent?: { title: string }; isError?: boolean; tools?: { name: string }[] };
  error?: { code: number };
};
type Answer = { status: number; payload: ResponseBody; steps: string[] };
type Attempt = { url: string; headers: Record<string, string>; body: string };

async function signer() {
  const pair = await generateKeyPair("ES256");
  const keys = { keys: [{ ...await exportJWK(pair.publicKey), alg: "ES256", kid: "test", use: "sig" }] };
  async function request(catalog: McpCatalog, trial: Trial = {}): Promise<Attempt> {
    const args = { id: trial.id ?? target };
    const receipt = crypto.randomUUID();
    const params = trial.list ? statelessParams({}) : statelessParams({ name: tool, arguments: args });
    const fixedInput = trial.fixed === false ? undefined : await mcpFixedReadProof(crypto.randomUUID(), app, tool, args);
    const scopes = ["context:read"];
    const permit = await mcpPermit({
      id: app, mcp: url, protocolVersion: MCP_STATELESS_VERSION, scopes, tools: catalog.mcp.tools,
    }, trial.list ? undefined : { params: { ...params, name: tool }, receipt, fixedInput });
    const selection = trial.list ? await mcpListCatalog(app, trial.missingMinimum ? [tool] : catalog.mcp.tools).issue([tool]) : undefined;
    const token = await new SignJWT({
      client_id: MCP_ACCESS_KEY_CLIENT, scope: scopes[0],
      org: { ...TEST_ORG, id: trial.workspace ?? TEST_ORG.id, membershipVersion: trial.version ?? 1, role: trial.role ?? "admin" },
      admetos_mcp: trial.list ? permit : { ...permit, singleUse: true },
      ...(selection && { admetos_mcp_selection: selection }),
    }).setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: "test" }).setIssuer(issuer)
      .setAudience(appAudience(app)).setSubject(subject).setJti(crypto.randomUUID().replaceAll("-", ""))
      .setIssuedAt().setExpirationTime("60s").sign(pair.privateKey);
    const method = trial.list ? "tools/list" : "tools/call";
    return {
      url, headers: {
        "content-type": "application/json", authorization: "Bearer " + token, "mcp-method": method,
        "mcp-protocol-version": MCP_STATELESS_VERSION,
        ...(!trial.list && { "mcp-name": tool, [RECEIPT_ID_HEADER]: receipt }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    };
  }
  return { request, keys, jwks: createLocalJWKSet(keys) };
}

// Hold the ledger until every replica has finished its authorized lookup.
// Wait for actual lock contention, independently of process startup time.
async function duringClaim(owner: Pool, tasks: (() => Promise<Answer>)[], replace = false) {
  const gate = await owner.connect();
  const calls: Promise<Answer>[] = [];
  try {
    await gate.query("begin");
    await gate.query("lock table admetos_mcp.read_redemptions in access exclusive mode");
    for (const start of tasks) calls.push(start());
    const complete = Promise.all(calls);
    const ended = complete.then(() => true, () => true);
    const deadline = performance.now() + 12_000;
    for (;;) {
      const { rows } = await owner.query(`select count(*)::int as n from pg_stat_activity
        where datname=current_database() and usename='product_tickets' and wait_event_type='Lock'`);
      if (rows[0].n === tasks.length) break;
      if (performance.now() > deadline) throw Error("Missing contender at the claim barrier");
      if (await Promise.race([tick(15, false), ended])) throw Error("Calls finished before claiming");
    }
    if (replace) {
      await gate.query("delete from admetos_read.assignments");
      await gate.query(`insert into admetos_read.assignments
        select grant_id,'one_1',workspace_id,actor_id,'admin' from admetos_read.links`);
    }
    await gate.query("commit");
    return await complete;
  } catch (error) {
    await gate.query("rollback");
    await Promise.allSettled(calls);
    throw error;
  } finally { gate.release(); }
}

function denied(reply: Answer) {
  expect(reply.status === 200 || reply.status === 400).toBe(true);
  expect(reply.payload.result?.isError || !!reply.payload.error).toBe(true);
  expect(reply.payload.result?.structuredContent).toBeUndefined();
  expect(JSON.stringify(reply.payload)).not.toMatch(/Public title|Unassigned|Secret/);
}

it.skipIf(!bin)("rechecks a generated read on one primary before and after the durable claim", async () => {
  await withLocalPostgres(bin!, async (root, pool) => {
    const dir = join(root, app);
    expect(await cli(input(dir))).toBe(0);
    const deps = join(root, "node_modules");
    await mkdir(join(deps, "@admetos"), { recursive: true });
    for (const name of ["@admetos/contracts", "@admetos/sdk", "@admetos/conformance", "zod"]) {
      const path = name === "@admetos/conformance" ? core : join(core, "node_modules", name);
      await symlink(path, join(deps, name), "junction");
    }
    const node = (...args: string[]) => child(process.execPath, ["--import", "tsx", ...args]);
    await node("--test", join(dir, "product.test.mjs"));
    const review = join(root, "candidate");
    await node(join(dir, "export.mjs"), review);
    const { pin: expected } = JSON.parse(await readFile(join(review, "postgres-review.json"), "utf8"));
    if (python) await child(python, ["-I", "-B", join(dir, "check.py"), review]);
    const product = await import(/* @vite-ignore */ pathToFileURL(join(dir, "product.mjs")).href);
    const owner = pool("fixture");
    const grant = await install(owner, dir);
    const reader = pool("product_reader"), tickets = pool("product_tickets");
    for (const [who, query] of [
      [reader, "select * from admetos_read.records"], [reader, "select * from admetos_read.active_links"],
      [reader, "select * from admetos_read.projected_records"], [reader, "select * from admetos_mcp.read_redemptions"],
      [reader, "delete from admetos_read.assignments"], [reader, "create table admetos_read.unexpected(id int)"],
      [tickets, "select * from admetos_read.identify('x','x','x','x','x','x')"],
      [tickets, "update admetos_mcp.read_redemptions set expires_at=1"],
    ] as const) await expect(who.query(query)).rejects.toMatchObject({ code: "42501" });
    await expect(owner.query("delete from admetos_read.links")).rejects.toMatchObject({ code: "P0001" });
    await expect(owner.query("truncate admetos_read.assignments")).rejects.toMatchObject({ code: "P0001" });
    await expect(owner.query("insert into admetos_read.assignments values ($1,'three_3','w','alice')", [grant]))
      .rejects.toMatchObject({ code: "23502" });
    await expect(owner.query("insert into admetos_read.assignments values ($1,'two_2','w','alice','admin')", [grant]))
      .rejects.toMatchObject({ code: "23503" });

    await owner.query("update admetos_read.links set role='member'");
    const low = await reader.query("select * from admetos_read.project($1,'w','alice','get_record',3,'one_1')", [grant]);
    expect(low.rowCount).toBe(0);
    await owner.query("update admetos_read.links set role='admin'");
    const current = await reader.query("select * from admetos_read.project($1,'w','alice','get_record',4,'one_1')", [grant]);
    expect(current.rows[0].document).toEqual({ title: "Public title" });

    // Exercise the same signed discovery checker used to release guides.
    // Only the current account link on the selected client can see a tool.
    const person = { principal: "person" as const, role: "admin" as const, scopes: ["context:read" as const] };
    const member = { ...person, connection: "access-key" as const, membershipVersion: 1 };
    const fixture: Omit<McpDiscoveryFixture, "create"> = {
      ...product.definitions(),
      cases: [
        member, { ...member, membershipVersion: 2, expected: [] },
        { ...person, connection: "access-key", expected: [] },
        { ...member, connection: "oauth", expected: [] },
      ],
    };
    const instructions = [
      "---", "name: admetos-app-notebooks", "description: Look up a single approved notebook title.", "---", "",
      "# Check the selected notebook", "", "Verify access and the approved ID. Report only its matching title.", "",
    ].join("\n");
    const guide = await prepareMcpClientGuide({
      ...fixture, create: ({ jwks }) => product.service({ expected, reader, tickets, jwks }),
    }, { instructions });
    if (!guide.ok) throw Error("Node discovery failed at " + guide.phase);
    expect(guide.record).toMatchObject({ tools: 1, pairs: 1, probes: 4, approved: false, callsChecked: false });
    if (python) {
      type ListReply = { status: number; body: string; headers: [string, string][]; steps: string[] };
      const asgi = pythonFixture<ListReply>(python, host);
      const paths: string[][] = [];
      try {
        const other = await prepareMcpClientGuide({
          ...fixture, create: ({ publicJwks }) => ({
            async fetch(req) {
              const request = { body: await req.text(), url: req.url, headers: Object.fromEntries(req.headers) };
              const response = await asgi.request({ socket: root, keys: publicJwks, expected, request, wire: true });
              paths.push(response.steps);
              return new Response(response.body, { status: response.status, headers: response.headers });
            },
          }),
        }, { instructions });
        if (!other.ok) throw Error("ASGI discovery failed at " + other.phase);
        expect(other).toStrictEqual(guide);
        expect(paths.flat()).toEqual(Array(4).fill("identify"));
        if (process.env.MCP_EVIDENCE === "1") console.log("MCP_POSTGRES_GUIDES " + JSON.stringify({
          node: guide.fileDigest, python: other.fileDigest, registration: guide.record.registeredBinding,
          listing: guide.record.listingDigest, discovery: guide.record.discoveryDigest,
          probes: guide.record.probes, steps: paths.flat(), approved: false,
        }));
      } finally {
        await asgi.close();
      }
    }
    expect((await owner.query("select count(*)::integer as n from admetos_mcp.read_redemptions")).rows[0].n).toBe(0);

    const { request, keys, jwks } = await signer();
    const config = { expected, reader, tickets, jwks };
    const { queries } = await import(/* @vite-ignore */ pathToFileURL(join(dir, "store.mjs")).href);
    async function replica(read: Pool, write: Pool) {
      const steps: string[] = [];
      const server = await product.service({
        ...config,
        reader: { query(text: string, args: unknown[]) {
          const kind = text === queries.link ? "identify" : text === queries.allow ? "admit" : text === queries.project ? "project" : "";
          if (!kind) throw Error("Unexpected read statement");
          steps.push(kind);
          return read.query(text, args);
        } },
        tickets: { query(text: string, args: unknown[]) {
          steps.push("claim");
          return write.query(text, args);
        } },
      });
      const send = async (spec: Attempt): Promise<Answer> => {
        steps.length = 0;
        const response: Response = await server.fetch(new Request(spec.url, { ...spec, method: "POST" }));
        if (!response.headers.get("content-type")?.includes("json")) throw Error("Product HTTP status " + response.status);
        return { status: response.status, payload: await response.json() as ResponseBody, steps: steps.slice() };
      };
      return { server, send, steps };
    }
    const a = await replica(reader, tickets);
    const sign = (trial?: Trial) => request(a.server.catalog, trial);
    // The name alone cannot identify a catalog with a ticket minimum.
    const oldListing = await sign({ list: true, missingMinimum: true });
    const staleList = await a.server.fetch(new Request(url, { ...oldListing, method: "POST" }));
    expect(staleList.status).toBe(401);
    expect(await staleList.text()).toBe("");
    expect(a.steps).toEqual([]);
    const first = a.send;
    const remote = python ? pythonFixture<Answer>(python, host) : undefined;
    try {
      const second = remote ? (request: Attempt) => remote.request({ request }) :
        (await replica(pool("product_reader"), pool("product_tickets"))).send;
      if (python) {
        const old = await remote!.request({ socket: root, keys, expected, request: oldListing });
        expect(old.status).toBe(401);
        expect(old.payload).toBeNull();
        expect(old.steps).toEqual([]);
      }
      const spent = async () => (await owner.query("select count(*)::int as n from admetos_mcp.read_redemptions")).rows[0].n;
      const deniedPaths: string[][] = [];
      const projection = ["admit", "claim", "project"];
      const replay = ["admit", "claim"];
      for (const call of [first, second]) {
        const page = await call(await sign({ list: true }));
        expect(page.payload.result?.tools?.map(item => item.name)).toEqual([tool]);
        expect(page.steps).toEqual(["identify"]);
        for (const bad of [
          { workspace: "org_test0002" }, { id: "two_2" }, { id: "three_3" },
          { role: "member" as const }, { version: 2 }, { fixed: false },
        ]) {
          const stopped = await call(await sign(bad));
          denied(stopped);
          expect(stopped.steps).toEqual("fixed" in bad ? [] : ["admit"]);
          deniedPaths.push(stopped.steps);
        }
      }
      expect(await spent()).toBe(0);
      const shared = await sign();
      const both = await duringClaim(owner, [() => first(shared), () => second(shared)]);
      const outputs = both.filter(r => r.payload.result?.structuredContent);
      const race = both.map(r => r.steps).sort((x,y) => x.length-y.length);
      expect(race).toEqual([replay, projection]);
      expect(outputs).toHaveLength(1);
      expect(outputs[0]!.payload.result!.structuredContent).toEqual({ title: "Public title" });
      denied(both.find(r => !r.payload.result?.structuredContent)!);
      expect(await spent()).toBe(1);
      for (const repeat of [await first(shared), await second(shared)]) {
        denied(repeat);
        expect(repeat.steps).toEqual(replay);
      }
      // Exercise the shared code-point limit at the boundary on both runtimes.
      const title = "🌐".repeat(160);
      await expect(owner.query("update admetos_read.records set title=$1 where object_id='one_1'", [title + "a"]))
        .rejects.toMatchObject({ code: "23514" });
      await owner.query("update admetos_read.records set title=$1 where object_id='one_1'", [title]);
      const changes: string[][] = [];
      for (const call of [first, second]) {
        const stale = await sign();
        const [withdrawn] = await duringClaim(owner, [() => call(stale)], true);
        denied(withdrawn!);
        const repeated = await call(stale);
        denied(repeated);
        const fresh = await call(await sign());
        expect(fresh.payload.result?.structuredContent).toEqual({ title });
        const path = [withdrawn!.steps, repeated.steps, fresh.steps];
        expect(path).toEqual([projection, replay, projection]);
        changes.push(...path);
      }
      expect(await spent()).toBe(5);
      expect((await tickets.query("delete from admetos_mcp.read_redemptions")).rowCount).toBe(0);
      await owner.query("delete from admetos_read.records where object_id='one_1'");
      expect((await owner.query("select count(*)::int as n from admetos_read.assignments")).rows[0].n).toBe(0);
      denied(await first(await sign()));
      expect(await spent()).toBe(5);

      // Independently check that either implementation detects drift in the migration.
      const sql = join(dir, "migrations", "03-api.sql");
      await writeFile(sql, "\n-- changed\n", { flag: "a" });
      const changed = join(root, "changed");
      await node(join(dir, "export.mjs"), changed);
      const next = JSON.parse(await readFile(join(changed, "postgres-review.json"), "utf8"));
      expect(next.pin).not.toBe(expected);
      await expect(product.service({ ...config, expected: next.pin })).rejects.toThrow();
      if (python) await expect(child(python, ["-I", "-B", join(dir, "check.py"), review])).rejects.toThrow();
      if (process.env.MCP_EVIDENCE === "1") console.log("MCP_POSTGRES_RECORD " + JSON.stringify({
        runtimes: python ? ["node", "python"] : ["node", "node"], rejected: deniedPaths.length, shared: 1, deniedPaths, race, changes,
        winners: outputs.length, late: 2, fresh: 2, spent: await spent(), approved: false,
      }));
    } finally { await remote?.close(); }
  });
}, 180_000);
