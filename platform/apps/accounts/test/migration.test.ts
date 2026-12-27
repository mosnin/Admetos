import { describe, expect, it } from "vitest";
import { getMigrations } from "better-auth/db/migration";
import { readdirSync } from "node:fs";
import Database from "better-sqlite3";
import { MIGRATIONS, setup } from "./helpers.js";

describe("migrations/", () => {
  it("matches the schema of every configured plugin", async () => {
    // setup() applies every migration file; Better Auth must then see nothing to add.
    const { auth } = await setup();
    const plan = await getMigrations(auth.options);
    expect(plan.toBeCreated.map((t) => t.table)).toEqual([]);
    expect(plan.toBeAdded.map((t) => t.table)).toEqual([]);
    expect(plan.toBeAddedIndexes.map((i) => i.name)).toEqual([]);
    expect(plan.schemaProblems).toEqual([]);
  });

  it("applies every file in migrations/", () => {
    const files = readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => f.endsWith(".sql"));
    expect(files).toHaveLength(MIGRATIONS.length);
  });
});

describe("0006_personal_workspace_name", () => {
  it("renames personal spaces to workspaces and leaves chosen names and other orgs alone", () => {
    const db = new Database(":memory:");
    const at = 5; // 0006, the sixth file
    for (const sql of MIGRATIONS.slice(0, at)) db.exec(sql);
    const insert = db.prepare(`insert into "organization" ("id", "name", "slug", "metadata", "createdAt") values (?, ?, ?, ?, ?)`);
    const personal = JSON.stringify({ personal: true });
    insert.run("a", "Ada's space", "p-a", personal, Date.now());
    insert.run("b", "Personal space", "p-b", personal, Date.now());
    insert.run("c", "Field notes", "p-c", personal, Date.now());
    insert.run("d", "Bo's space", "bo", null, Date.now());
    db.exec(MIGRATIONS[at]!);
    const names = db.prepare(`select "id", "name" from "organization" order by "id"`).all();
    expect(names).toEqual([
      { id: "a", name: "Ada's workspace" },
      { id: "b", name: "Personal workspace" },
      { id: "c", name: "Field notes" },
      { id: "d", name: "Bo's space" },
    ]);
  });
});

describe("0014_mcp_access", () => {
  const MCP_ACCESS = 13; // 0014, the fourteenth file
  /** A database at 0013 with people, a workspace and a team in it, as production holds them. */
  function atPrevious() {
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON"); // D1 always enforces foreign keys.
    const at = MCP_ACCESS;
    for (const sql of MIGRATIONS.slice(0, at)) db.exec(sql);
    const now = Date.now();
    const user = db.prepare(`insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values (?, ?, ?, 1, ?, ?)`);
    user.run("u1", "Ada", "ada@example.test", now, now);
    user.run("u2", "Bo", "bo@example.test", now, now);
    db.prepare(`insert into "organization" ("id", "name", "slug", "createdAt") values ('o1', 'Field notes', 'field-notes', ?)`).run(now);
    const member = db.prepare(`insert into "member" ("id", "organizationId", "userId", "role", "createdAt") values (?, 'o1', ?, ?, ?)`);
    member.run("m1", "u1", "owner", now);
    member.run("m2", "u2", "member", now);
    db.prepare(`insert into "orgTeam" ("id", "organizationId", "name", "createdAt", "updatedAt") values ('t1', 'o1', 'Ops', ?, ?)`).run(now, now);
    db.prepare(`insert into "orgTeamMember" ("teamId", "organizationId", "userId", "createdAt") values ('t1', 'o1', 'u2', ?)`).run(now);
    return db;
  }
  const key = (db: Database.Database, id: string, userId: string) =>
    db
      .prepare(
        `insert into "mcpAccessKey" ("id", "userId", "organizationId", "name", "scopes", "keyHash", "hint", "membershipVersion", "createdAt", "expiresAt") values (?, ?, 'o1', 'Laptop', 'context:read', ?, 'abcd', 1, 0, 1)`,
      )
      .run(id, userId, `hash-${id}`);
  const count = (db: Database.Database, table: string) => (db.prepare(`select count(*) as "n" from "${table}"`).get() as { n: number }).n;

  it("adds its tables beside the rows already there and touches none of them", () => {
    const db = atPrevious();
    db.exec(MIGRATIONS[MCP_ACCESS]!);
    expect([count(db, "user"), count(db, "member"), count(db, "orgTeamMember")]).toEqual([2, 2, 1]);
    expect([count(db, "mcpAccessKey"), count(db, "clientMetadataCache")]).toEqual([0, 0]);
  });

  it("is not applied twice: wrangler records it, and a second run fails without changing anything", () => {
    const db = atPrevious();
    db.exec(MIGRATIONS[MCP_ACCESS]!);
    key(db, "k1", "u1");
    expect(() => db.exec(MIGRATIONS[MCP_ACCESS]!)).toThrow(/already exists/);
    expect(count(db, "mcpAccessKey")).toBe(1);
  });

  it("removes a person's keys with the person or the workspace, and nothing else", () => {
    const db = atPrevious();
    db.exec(MIGRATIONS[MCP_ACCESS]!);
    key(db, "k1", "u1");
    key(db, "k2", "u2");
    db.prepare(`delete from "user" where "id" = 'u2'`).run();
    expect(db.prepare(`select "id" from "mcpAccessKey"`).all()).toEqual([{ id: "k1" }]);
    expect(count(db, "organization")).toBe(1);
    db.prepare(`delete from "organization" where "id" = 'o1'`).run();
    expect(count(db, "mcpAccessKey")).toBe(0);
    expect(count(db, "user")).toBe(1);
  });

  it("answers the key lookups from an index", () => {
    const db = atPrevious();
    db.exec(MIGRATIONS[MCP_ACCESS]!);
    const plan = (sql: string) => (db.prepare(`explain query plan ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(" ");
    expect(plan(`select * from "mcpAccessKey" where "keyHash" = 'x'`)).toMatch(/USING INDEX/);
    expect(plan(`select * from "mcpAccessKey" where "userId" = 'u1' order by "createdAt" desc`)).toMatch(/USING INDEX mcpAccessKey_userId_idx/);
    expect(plan(`select * from "mcpAccessKey" where "organizationId" = 'o1' and "userId" = 'u1'`)).toMatch(/USING INDEX mcpAccessKey_organizationId_userId_idx/);
    expect(plan(`select "etag" from "clientMetadataCache" where "clientId" = 'https://client.example.test/meta.json'`)).toMatch(/USING INDEX/);
  });
});
describe("0025_mcp_revision_receipts", () => {
  it("keeps legacy edits intact, including keys blocked by the previous trigger", () => {
    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    for (const sql of MIGRATIONS.slice(0, 24)) db.exec(sql);
    db.exec(`insert into organization(id,name,slug,createdAt) values ('o','Acme','acme',1000);
      insert into user(id,name,email,emailVerified,createdAt,updatedAt) values ('u','Ada','ada@example.test',1,1000,1000);
      insert into mcpBoundary (organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
        values ('o','["workspace"]','workspace',8,'{"version":1,"mode":"off"}',1000,'u');
      insert into mcpAccessKey (id,userId,organizationId,name,scopes,keyHash,hint,membershipVersion,createdAt,expiresAt,requiresSelection)
        values ('k','u','o','Test','context:read','h','abcd',1,1000,2000,1);`);
    const before = db.prepare("select * from auditLog order by seq").all();
    expect(before).toHaveLength(2);
    db.exec(MIGRATIONS[24]!);
    expect(db.prepare("select * from auditLog order by seq").all()).toEqual(before);
    expect(db.prepare("select kind,revision,receipt,json_extract(boundary,'$.mode') as mode from mcpBoundary order by kind").all()).toEqual([
      { kind: "key", revision: 1, receipt: null, mode: "off" }, { kind: "workspace", revision: 8, receipt: null, mode: "off" },
    ]);
    db.exec("update mcpBoundary set revision=9 where kind='workspace'");
    const { detail } = db.prepare("select detail from auditLog order by seq desc limit 1").get() as { detail: string };
    expect(JSON.parse(detail)).toEqual({ revision: 9, mode: "off", previous: "off", requireSelection: 0, previousRequireSelection: 0 });
    expect(() => db.exec(`update mcpBoundary set receipt='{"revision":9,"digest":"private-data"}' where kind='workspace'`)).toThrow();
    expect(() => db.exec(`update mcpBoundary set boundary='{"version":1,"mode":"inherit"}' where kind='key'`)).toThrow();
    expect(db.pragma("foreign_key_check")).toEqual([]);
    db.close();
  });
});
