import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MCP_COMMANDS_SQL, MCP_READ_ORGANIZATIONS_SQL, MCP_READ_REDEMPTIONS_SQL } from "@admetos/sdk/mcp";

// A migration exercises an existing installation as well as a clean
// database. D1 records filenames and runs a file once. In particular,
// 0019, 0022, 0023, 0025, 0028, 0029, 0030, 0038, 0039 and 0040 add columns and run once.
function fixture(app: string, before: string, seed: string, check: (db: DatabaseSync, tail: string[]) => void) {
  const dir = new URL(`../../${app === "collab" ? "packages" : "apps"}/${app}/migrations/`, import.meta.url);
  const all = readdirSync(dir).filter(f => f.endsWith(".sql")).sort();
  const end = all.indexOf(before);
  expect(end, before).toBeGreaterThanOrEqual(0);
  const db = new DatabaseSync(":memory:");
  const sql = (f: string) => readFileSync(new URL(f, dir), "utf8");
  const schema = () => db.prepare("select name, sql from sqlite_schema where sql is not null order by name").all();
  try {
    db.exec("pragma foreign_keys=on");
    for (const file of all.slice(0, end)) db.exec(sql(file));
    if (seed) db.exec(seed);
    const prior = schema();
    // Replay the actual suffix, including every later trigger replacement.
    // A growing migration list must never silently drop the latest file.
    const release = all.slice(end).map(sql);
    expect(release.length).toBeGreaterThanOrEqual(before === "0018_mcp_boundaries.sql" ? 14 : 1);
    // A pre-commit abort restores the prior schema. A deployed rollback
    // keeps the new tables and data, including pending command records.
    db.exec("begin immediate");
    for (const text of release) db.exec(text);
    db.exec("rollback");
    expect(schema()).toEqual(prior);
    for (const text of release) db.exec(text);
    check(db, release);
    expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
    expect(db.prepare("pragma integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
  } finally {
    db.close();
  }
}

const commands = [
  ["candor", "0008", "retired_kids", "insert into retired_kids values ('org','kid','2026-12-26')"],
  ["cards", "0002", "received_event", "insert into received_event values ('accounts','ev',10)"],
  ["connections", "0004", "lifecycle_events", "insert into lifecycle_events values ('evt','org','created',10)"],
  ["drive", "0009", "org_usage", "insert into org_usage(org_id,quota_bytes,used_bytes) values ('org',100,2)"],
  ["messaging", "0008", "deliveries", "insert into deliveries values ('d',10)"],
  ["research", "0002", "outbox", "insert into outbox(event_id,org_id,task_id,envelope,created_at) values ('evt','org','task','{}',10)"],
] as const;

describe("global MCP schema rollout", () => {
  it.each([
    ["billing", "0004"], ["candor", "0009"], ["cards", "0003"], ["collab", "0003"],
    ["connections", "0005"], ["drive", "0010"], ["messaging", "0009"], ["research", "0003"],
  ] as const)("%s retains a single read claim and prunes only past the grace period", (app, prefix) => {
    fixture(app, prefix + "_mcp_read_redemptions.sql", "", (db, [migration]) => {
      expect(migration!.trim()).toBe(MCP_READ_REDEMPTIONS_SQL);
      const names = db.prepare("pragma table_info(admetos_mcp_read_redemptions)").all().map(row => row.name);
      expect(names).toEqual(app === "candor" ? ["ticket", "expires_at", "org_id"] : ["ticket", "expires_at"]);
      const key = (n: number) => "sha256:" + n.toString().padStart(64, "0");
      const insert = db.prepare(app === "candor"
        ? "insert into admetos_mcp_read_redemptions values (?,unixepoch()+?,'org_01234567')"
        : "insert into admetos_mcp_read_redemptions values (?,unixepoch()+?)");
      insert.run(key(0), -500);
      insert.run(key(1), 30);
      expect(() => insert.run(key(1), 31)).toThrow();
      expect(() => insert.run("broken", 1)).toThrow();
      for (let i = 2; i <= 18; i++) insert.run(key(i), 30);
      db.prepare("update admetos_mcp_read_redemptions set expires_at=1 where ticket>?").run(key(1));
      db.exec(migration!);
      for (const remaining of [9, 1, 0]) {
        insert.run(key(100 + remaining), 30);
        expect(db.prepare("select count(*) n from admetos_mcp_read_redemptions where expires_at=1").get()).toEqual({ n: remaining });
      }
      expect(db.prepare("select ticket from admetos_mcp_read_redemptions order by ticket limit 2").all())
        .toEqual([{ ticket: key(0) }, { ticket: key(1) }]);
    });
  });

  it("Candor preserves historical claims and refuses unscoped writers after the organization upgrade", () => {
    const prior = "sha256:" + "1".repeat(64);
    const fresh = "sha256:" + "2".repeat(64);
    fixture("candor", "0010_mcp_read_organizations.sql",
      `insert into admetos_mcp_read_redemptions values ('${prior}', unixepoch()+60)`, (db, [migration]) => {
        expect(migration!.trim()).toBe(MCP_READ_ORGANIZATIONS_SQL);
        const row = db.prepare("select org_id from admetos_mcp_read_redemptions where ticket=?");
        expect(row.get(prior)).toEqual({ org_id: "@legacy" });
        const claim = db.prepare("insert into admetos_mcp_read_redemptions values (?,unixepoch()+60,?)");
        const old = db.prepare("insert into admetos_mcp_read_redemptions(ticket,expires_at) values (?,unixepoch()+60)");
        expect(() => old.run(fresh)).toThrow(/organization required/);
        for (const bad of [null, "", "@legacy", "org_short", "org_12345678\u0000", "org_12345678/", "org_" + "x".repeat(65)]) {
          expect(() => claim.run(fresh, bad)).toThrow();
        }
        expect(() => claim.run(prior, "org_12345678")).toThrow(/UNIQUE/);
        expect(row.get(fresh)).toBeUndefined();
        claim.run(fresh, "org_12345678");
        expect(() => claim.run(fresh, "org_87654321")).toThrow(/UNIQUE/);
        expect(() => db.exec("update admetos_mcp_read_redemptions set org_id='org_87654321'")).toThrow(/immutable/);
        expect(row.get(prior)).toEqual({ org_id: "@legacy" });
        expect(row.get(fresh)).toEqual({ org_id: "org_12345678" });
      });
  });

  it.each(commands)("%s keeps business rows and tenant-qualified reservations", (app, prefix, table, seed) => {
    fixture(app, prefix + "_mcp_commands.sql", seed, (db, [migration]) => {
      const normalized = (s: string) => s.replace(/^--.*$/gm, "").replace(/\s+/g, " ").trim();
      expect(normalized(migration!)).toBe(normalized(MCP_COMMANDS_SQL));
      const insert = db.prepare("insert into admetos_mcp_commands values (?, 'intent', 'digest', 1, null)");
      insert.run("one");
      expect(() => insert.run("one")).toThrow();
      insert.run("two");
      db.exec(migration!);
      expect(db.prepare(`select count(*) as n from ${table}`).get()).toEqual({ n: 1 });
      expect(db.prepare("select count(*) as n from admetos_mcp_commands where completed_at is null").get()).toEqual({ n: 2 });
    });
    fixture(app, prefix + "_mcp_commands.sql", "", db => {
      expect(db.prepare("select count(*) as n from admetos_mcp_commands").get()).toEqual({ n: 0 });
    });
  });

  it("preserves old key permissions and creates a new key and its initial block atomically", () => {
    const key = (id: string, rule?: number) => `insert into mcpAccessKey
      (id,userId,organizationId,name,scopes,keyHash,hint,createdAt,expiresAt${rule === undefined ? "" : ",requiresSelection"})
      values ('${id}','u','o','Phone','["context:read"]','fixture-${id}','hint',10,123${rule === undefined ? "" : "," + rule})`;
    fixture("accounts", "0018_mcp_boundaries.sql", `
      insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
      insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
      ${key("existing")};`, db => {
      const modes = () => db.prepare("select id, requiresSelection from mcpAccessKey order by id").all();
      expect(modes()).toEqual([{ id: "existing", requiresSelection: 0 }]);
      db.exec(key("compatible", 0));
      expect(db.prepare("select count(*) as n from mcpBoundary").get()).toEqual({ n: 0 });
      db.exec(key("locked", 1));
      const block = db.prepare("select revision,selector,boundary from mcpBoundary where keyId='locked'").get();
      expect(block).toEqual({ revision: 1, selector: JSON.stringify(["key", "u", "locked"]), boundary: '{"version":1,"mode":"off"}' });
      expect(db.prepare("select target, userId, actorId from auditLog where action='mcp_permissions.changed'").all())
        .toEqual([{ target: "key", userId: "u", actorId: "u" }]);
      expect(() => db.exec("update mcpAccessKey set requiresSelection=0 where id='locked'")).toThrow(/selection requirement/);
      expect(() => db.exec(`update mcpBoundary set boundary='{"version":1,"mode":"inherit"}' where keyId='locked'`)).toThrow(/individual selection/);
      db.exec(`create trigger fixture_failure before insert on auditLog when new.action='mcp_permissions.changed' begin
        select raise(abort,'audit fixture unavailable'); end;`);
      expect(() => db.exec(key("rejected", 1))).toThrow(/fixture unavailable/);
      expect(modes()).toHaveLength(3);
      expect(db.prepare("select count(*) as n from mcpBoundary").get()).toEqual({ n: 1 });
      db.exec("delete from mcpAccessKey where id='locked'");
      expect(db.prepare("select count(*) as n from mcpBoundary").get()).toEqual({ n: 0 });
    });
  });

  it.each(["user", "organization"])("adds immutable read selections without changing key modes or blocking %s deletion", parent => {
    fixture("accounts", "0028_mcp_fixed_reads.sql", `
      insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
      insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
      insert into mcpAccessKey (id,userId,organizationId,name,scopes,keyHash,hint,createdAt,expiresAt,requiresSelection)
        values ('one','u','o','One','["context:read"]','legacy-one','hint',10,123,0),
               ('two','u','o','Two','["context:read"]','legacy-two','hint',10,123,1);`, db => {
      expect(db.prepare("select id, requiresSelection, fixedReadDigest from mcpAccessKey order by id").all()).toEqual([
        { id: "one", requiresSelection: 0, fixedReadDigest: null },
        { id: "two", requiresSelection: 1, fixedReadDigest: null },
      ]);
      expect(db.prepare("select keyId, boundary from mcpBoundary").all()).toEqual([{ keyId: "two", boundary: '{"version":1,"mode":"off"}' }]);
      const digest = "sha256:" + "b".repeat(64);
      const marker = JSON.stringify({ revision: 1, nonce: crypto.randomUUID(), digest });
      const selection = {
        version: 1, mode: "custom", graph: false,
        apps: [{ app: "notes", binding: "sha256:" + "a".repeat(64), scopes: ["context:read"], tools: ["list"] }],
      };
      const insert = db.prepare(`insert into mcpIssueFixedRead values
        ('three','u','o','Three','["context:read"]',?,'hint',null,10,?, ?, ?,null,null) returning id`);
      const hash = "c".repeat(64);
      const text = JSON.stringify(selection);
      for (const bad of [{ ...selection, graph: true }, { ...selection, apps: [] }, { version: 1, mode: "inherit" }]) {
        expect(() => insert.get(hash, 123, JSON.stringify(bad), marker)).toThrow(/fixed read/);
      }
      expect(() => insert.get(hash, 10, text, marker)).toThrow();
      expect(() => insert.get(hash, 2592000011, text, marker)).toThrow();
      expect(() => insert.get("short", 123, text, marker)).toThrow();
      expect(db.prepare("select action from auditLog where action like 'mcp_%'").all()).toHaveLength(1);
      expect(insert.get(hash, 123, text, marker)).toEqual({ id: "three" });
      expect(db.prepare("select * from mcpIssueFixedRead").all()).toEqual([]);
      expect(db.prepare("select keyId, boundary,receipt from mcpBoundary where keyId='three'").get()).toEqual({
        keyId: "three", boundary: text, receipt: marker,
      });
      // Both 0028's fixed selection and 0037's immutable selector forbid
      // this rename. SQLite does not guarantee a trigger execution order.
      const rows = db.prepare("select keyId,selector,boundary,receipt from mcpBoundary order by keyId");
      const previous = rows.all();
      expect(() => db.exec(`update or replace mcpBoundary set selector=json_array('key','u','three') where keyId='two'`))
        .toThrow(/fixed read|immutable permission target/);
      expect(rows.all()).toEqual(previous);
      expect(() => db.exec(`update mcpAccessKey set fixedReadDigest='${digest}' where id='two'`)).toThrow(/fixed read/);
      db.exec(`delete from "${parent}"`);
      expect(db.prepare("select id from mcpAccessKey").all()).toEqual([]);
      expect(db.prepare("select keyId from mcpBoundary").all()).toEqual([]);
    });
  });

  it("preserves existing debits and prevents downgrading a one-ticket-per-tool key on mixed versions", () => {
    const marker = JSON.stringify({ revision: 1, nonce: crypto.randomUUID(), digest: "sha256:" + "d".repeat(64) });
    const old = { version: 1, mode: "custom", graph: false, readGrantLimit: 2,
      apps: [{ app: "notes", binding: "sha256:" + "a".repeat(64), scopes: ["context:read"], tools: ["get", "list"] }] };
    const rule = { ...old, oncePerTool: true, expiresAt: 2000000000, fixedReadListDigest: "sha256:" + "e".repeat(64),
      fixedReadInputs: { v: 1, nonce: crypto.randomUUID(), hashes: ["a", "b"].map(c => "sha256:" + c.repeat(64)) } };
    const issue = (key: string, c: string, b: object) => `insert into mcpIssueFixedRead values
      ('${key}','u','o','Example','["context:read"]','${c.repeat(64)}','hint',null,
      unixepoch()*1000,unixepoch()*1000+600000,'${JSON.stringify(b)}','${marker}',null,null)`;
    const pooled = (key: string, n: number) => `insert into mcpReserveFixedRead values
      ('${key}${n}',unixepoch()*1000,'o','u','${key}','notes',null,'{}',2,${n},
       (select readGrantRef from mcpAccessKey where id='${key}'))`;
    fixture("accounts", "0038_mcp_key_slots.sql", `
      insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
      insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
      ${issue("existing", "a", old)};
      ${pooled("existing", 1)};`, db => {
      const balances = db.prepare(`select id,readGrantsUsed as n,readGrantMask as mask from mcpAccessKey order by id`);
      expect(balances.all()).toEqual([{ id: "existing", n: 1, mask: null }]);
      db.exec(pooled("existing", 2));
      db.exec(issue("newer", "b", old));
      db.exec(pooled("newer", 1));
      for (const invalid of [{ oncePerTool: false }, { oncePerTool: 1 }, { fixedReadInputs: undefined },
        { readGrantLimit: 1 }, { fixedReadListDigest: undefined }]) {
        expect(() => db.exec(issue("bad", "f", { ...rule, ...invalid }))).toThrow();
      }
      db.exec(issue("one", "c", rule));
      const together = { ...rule.fixedReadInputs, issueTogether: true };
      for (const issueTogether of [0, 1, null, false, "true"]) {
        expect(() => db.exec(issue("bad", "f", { ...rule, fixedReadInputs: { ...together, issueTogether } }))).toThrow();
      }
      for (const width of [1, 4]) {
        const hashes = Array.from({ length: width }, (_, i) => "sha256:" + String(i).repeat(64));
        expect(() => db.exec(issue("bad", "f", { ...rule, readGrantLimit: width,
          fixedReadInputs: { ...together, hashes } }))).toThrow(/required ticket group/);
      }
      expect(() => db.exec(issue("bad", "f", { ...rule, oncePerTool: undefined, fixedReadInputs: together }))).toThrow();
      db.exec(issue("grouped", "e", { ...rule, fixedReadInputs: together }));
      expect(() => db.exec("update mcpBoundary set boundary=json_remove(boundary,'$.fixedReadInputs.issueTogether') where keyId='grouped'")).toThrow();
      expect(() => db.exec(pooled("one", 1))).toThrow(/per-tool/);
      const ticket = db.prepare(`insert into mcpReserveFixedSlot values
        (?,unixepoch()*1000,'o','u',?,'notes',null,'{}',1,unixepoch()+45) returning id`);
      expect(() => ticket.get("pooled", "newer")).toThrow();
      expect(ticket.get("single", "one")).toEqual({ id: "single" });
      expect(() => ticket.get("repeat", "one")).toThrow();
      expect(balances.all()).toEqual([
        { id: "existing", n: 2, mask: null }, { id: "grouped", n: 0, mask: 0 },
        { id: "newer", n: 1, mask: null }, { id: "one", n: 1, mask: 2 },
      ]);
      db.exec("delete from user");
      expect(balances.all()).toEqual([]);
      expect(db.prepare("select * from mcpBoundary where kind='key'").all()).toHaveLength(0);
    });
  });

  it("keeps pre-limit fixed keys intact and binds each new debit to one key and audit", () => {
    const base = {
      version: 1, mode: "custom", graph: false,
      apps: [{ app: "notes", binding: "sha256:" + "a".repeat(64), scopes: ["context:read"], tools: ["list"] }],
    };
    const marker = JSON.stringify({ revision: 1, nonce: crypto.randomUUID(), digest: "sha256:" + "b".repeat(64) });
    const issue = (id: string, c: string, n?: unknown) => `insert into mcpIssueFixedRead values
      ('${id}','u','o','Phone','["context:read"]','${c.repeat(64)}','hint',null,
      unixepoch()*1000,unixepoch()*1000+600000,'${JSON.stringify({ ...base, readGrantLimit: n })}','${marker}',null,null)`;
    fixture("accounts", "0029_mcp_read_grants.sql", `
      insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
      insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
      ${issue("original", "c")};`, db => {
      expect(db.prepare("select boundary, receipt from mcpBoundary").get()).toEqual({
        boundary: JSON.stringify(base), receipt: marker,
      });
      const state = db.prepare("select id, readGrantLimit, readGrantsUsed from mcpAccessKey order by id");
      for (const invalid of [null, 0, "1", true, 1.5, 10001]) {
        expect(() => db.exec(issue("bad", "f", invalid))).toThrow();
      }
      db.exec(issue("compatible", "d"));
      expect(state.all()).toEqual(["compatible", "original"].map(id => ({ id, readGrantLimit: null, readGrantsUsed: 0 })));
      db.exec(issue("limited", "e", 2));
      expect(db.prepare(`select target, json_extract(detail,'$.readGrantLimit') as cap from auditLog
        where action='mcp_key.created' order by seq`).all()).toEqual([
        { target: "original", cap: null }, { target: "compatible", cap: null }, { target: "limited", cap: 2 },
      ]);
      expect(db.prepare("select * from mcpReserveFixedRead").all()).toEqual([]);
      const debit = db.prepare(`insert into mcpReserveFixedRead values
        (?,unixepoch()*1000,'o',?,?,'notes',null,'{}',?,?,(select readGrantRef from mcpAccessKey where id='limited')) returning id`);
      for (const [owner, key, limit, ordinal] of [
        ["bad", "limited", 2, 1], ["u", "original", 2, 1], ["u", "limited", 3, 1], ["u", "limited", 2, 2],
      ] as const) {
        expect(() => debit.get("try", owner, key, limit, ordinal)).toThrow();
      }
      expect(debit.get("spent", "u", "limited", 2, 1)).toEqual({ id: "spent" });
      // Duplicate audit id aborts both writes even with a current ordinal.
      expect(() => debit.get("spent", "u", "limited", 2, 2)).toThrow();
      expect(() => debit.get("stale", "u", "limited", 2, 1)).toThrow();
      expect(state.all()[1]).toEqual({ id: "limited", readGrantLimit: 2, readGrantsUsed: 1 });
      db.exec(`update mcpAccessKey set revokedAt=unixepoch()*1000 where id='limited'`);
      expect(() => debit.get("late", "u", "limited", 2, 2)).toThrow();
      expect(db.prepare(`select json_extract(detail,'$.readGrantNumber') as n from auditLog
        where action='token.exchanged'`).all()).toEqual([{ n: 1 }]);
      db.exec(`delete from "user"`);
      expect(state.all()).toEqual([]);
      expect(db.prepare("select * from mcpBoundary").all()).toEqual([]);
    });
  });

  it("retains old selections and audit events, bounds the safety session and requires an atomic transition audit", () => {
    fixture("accounts", "0031_mcp_safety.sql", `
      insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Member','m@example.invalid',1,1,1);
      insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
      insert into "session" (id,userId,expiresAt,token,createdAt,updatedAt) values ('s','u','2100-01-01T00:00:00Z','private',1,1);
      insert into mcpBoundary (organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
        values ('o','["workspace"]','workspace',1,'{"version":1,"mode":"inherit"}',1,'u');`, db => {
      const sessions = () => db.prepare("select * from mcpSafetySession").all();
      expect(sessions()).toEqual([{ id: "s", userId: "u" }]);
      db.exec("update user set emailVerified=0");
      expect(sessions()).toEqual([]);
      db.exec("update user set emailVerified=1; update session set expiresAt='2010-01-01T00:00:00Z'");
      expect(sessions()).toEqual([]);
      const history = () => db.prepare(`select json_extract(detail,'$.revision') as revision,
        json_extract(detail,'$.previousSafety') as prior, json_extract(detail,'$.safety') as current
        from auditLog where action='mcp_permissions.changed' order by seq`).all();
      expect(history()).toEqual([{ revision: 1, prior: null, current: null }]);
      db.exec(`update mcpBoundary set revision=2,boundary=json_set(boundary,'$.safety','paused')`);
      const restore = () => db.exec(`update mcpBoundary set revision=3,boundary=json_remove(boundary,'$.safety')`);
      db.exec(`create trigger stop before insert on auditLog begin select raise(ignore); end`);
      expect(restore).toThrow("missing safety audit");
      expect(db.prepare("select revision from mcpBoundary").get()).toEqual({ revision: 2 });
      db.exec("drop trigger stop");
      restore();
      expect(history().slice(1)).toEqual([
        { revision: 2, prior: null, current: "paused" }, { revision: 3, prior: "paused", current: null },
      ]);
    });
  });

  it("keeps old consents unchanged and requires an exact first read selection and scope union", () => {
    fixture("accounts", "0030_mcp_consent_reads.sql", `
      insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
      insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
      insert into member (id,userId,organizationId,role,createdAt) values ('m','u','o','owner',1);
      insert into oauthResource (id,identifier,name) values ('r','urn:admetos:mcp','MCP');
      insert into oauthClient (id,clientId,redirectUris,name,tokenEndpointAuthMethod) values
        ('one','old','["https://app.example/cb"]','Existing','none'),
        ('two','fresh','["https://app.example/b"]','New','none');
      insert into oauthClientResource (id,clientId,resourceId) values
        ('o','old','urn:admetos:mcp'), ('n','fresh','urn:admetos:mcp');
      insert into oauthConsent (id,clientId,userId,referenceId,resources,scopes,createdAt,updatedAt)
        values ('original','old','u','o','["urn:admetos:mcp"]','["openid","org:read"]',1,1);`, db => {
      const now = Math.floor(Date.now() / 1000);
      const active = db.prepare("select id,mcpBound,mcpRevision,scopes from oauthConsent order by clientId");
      const prior = { id: "original", mcpBound: 1, mcpRevision: 0, scopes: '["openid","org:read"]' };
      const marker = JSON.stringify({ revision: 1, nonce: crypto.randomUUID(), digest: "sha256:" + "b".repeat(64) });
      const app = { app: "notes", binding: "sha256:" + "a".repeat(64), scopes: ["context:read"], tools: ["list"] };
      const apps = [app, { ...app, app: "other", scopes: ["org:read", "context:read"] }];
      const selection = { version: 1, mode: "custom", graph: false, expiresAt: now + 600, apps };
      const grant = db.prepare(`insert into mcpApproveReads values
        ('rev1',?,'u','o',?,?,null,'2026-12-25T00:00:00Z',unixepoch()*1000,?,null,?,
          coalesce((select max(seq) from auditLog),0)) returning id`);
      const approved = '["openid","offline_access","context:read","org:read"]';
      const attempt = (change: object = {}, scopes = approved, client = "fresh", resource = '["urn:admetos:mcp"]') =>
        grant.get(client, resource, scopes, JSON.stringify({ ...selection, ...change }), marker);
      expect(active.all()).toEqual([prior]);
      for (const invalid of [
        { version: 2 }, { mode: "inherit" }, { graph: true }, { graphTools: [] }, { expiresAt: now }, { expiresAt: now + 2600000 },
        { fixedReadListDigest: null }, { readGrantLimit: 1 }, { apps: [] }, { apps: [{ ...app, tools: [] }] },
        { apps: [{ ...app, scopes: [] }] }, { apps: [{ ...app, tools: Array(65).fill("test") }] },
      ]) expect(() => attempt(invalid)).toThrow();
      for (const scopes of ["[]", '["openid","context:read"]', '["org:read","context:read","context:read"]',
        '["org:read","context:read","context:write"]', '["org:read","context:read",null]']) {
        expect(() => attempt({}, scopes)).toThrow();
      }
      expect(() => attempt({}, approved, "old")).toThrow();
      expect(() => attempt({}, approved, "fresh", '["other"]')).toThrow();
      expect(active.all()).toEqual([prior]);
      expect(db.prepare("select * from mcpBoundary").all()).toEqual([]);
      expect(attempt()).toEqual({ id: "rev1" });
      expect(() => attempt()).toThrow();
      expect(active.all()).toEqual([{ id: "rev1", mcpBound: 1, mcpRevision: 0, scopes: approved }, prior]);
      expect(db.prepare("select revision,boundary,receipt from mcpBoundary").all()).toEqual([
        { revision: 1, boundary: JSON.stringify(selection), receipt: marker },
      ]);
      expect(db.prepare("select * from mcpApproveReads").all()).toEqual([]);
      expect(db.prepare("select action from auditLog order by seq").all().map(r => r.action))
        .toEqual(["mcp_consent.granted", "mcp_permissions.changed", "mcp_consent.granted"]);
      const modes = db.prepare("select mcpReadMode from oauthConsent order by clientId");
      expect(modes.all()).toEqual([{ mcpReadMode: 1 }, { mcpReadMode: 0 }]);
      const old = () => db.exec("update oauthConsent set mcpReadMode=1 where id='original'");
      expect(old).toThrow();
      expect(db.prepare("select at,clientRow,registrationRevision,boundary,receipt from mcpReadApproval").all())
        .toEqual([{ at: expect.any(Number), clientRow: "two", registrationRevision: 0, boundary: JSON.stringify(selection), receipt: marker }]);
      const release = () => db.exec("update oauthConsent set mcpReadMode=2, scopes=scopes where id='rev1'");
      db.exec(`create trigger skip_change before insert on auditLog when new.action='mcp_consent.changed'
        begin select raise(ignore); end`);
      expect(release).toThrow();
      expect(modes.all()[0]).toEqual({ mcpReadMode: 1 });
      expect(active.all()[0]!.mcpRevision).toBe(0);
      db.exec("drop trigger skip_change");
      release();
      expect(modes.all()[0]).toEqual({ mcpReadMode: 2 });
      expect(active.all()[0]!.mcpRevision).toBe(1);
      expect(() => db.exec("delete from mcpReadApproval")).toThrow();
      db.exec("delete from oauthConsent where id='rev1'");
      expect(active.all()).toEqual([prior]);
      expect(db.prepare("select * from mcpReadApproval").all()).toEqual([]);
    });
  });

  it("leaves existing installations pending review and commits edits with audit rows", () => {
    fixture("accounts", "0018_mcp_boundaries.sql", `
      insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
      insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
      insert into oauthClient (id,clientId,redirectUris,name) values ('client','tool','["https://app.example/cb"]','Work');
      insert into appInstallation (id,organizationId,appId,scopes,status,installedBy,createdAt,updatedAt)
        values ('i','o','drive','["drive:read"]','active','u',1,1);`, db => {
      expect(db.prepare("select id,appId,scopes,mcpGrant from appInstallation").get())
        .toEqual({ id: "i", appId: "drive", scopes: '["drive:read"]', mcpGrant: null });
      expect(db.prepare("select count(*) as n from mcpBoundary").get()).toEqual({ n: 0 });
      const revision = () => db.prepare("select mcpRevision from oauthClient where id='client'").get()!.mcpRevision;
      expect(revision()).toBe(0);
      db.exec("update oauthClient set name='Example', redirectUris=redirectUris");
      expect(revision()).toBe(0);
      db.exec(`update oauthClient set redirectUris='["https://new.example/cb"]';
        update oauthClient set redirectUris='["https://app.example/cb"]';`);
      expect(revision()).toBe(2);
      db.exec("update oauthClient set disabled=1, requirePKCE=1");
      expect(revision()).toBe(3);
      db.exec("update oauthClient set dpopBoundAccessTokens=0");
      expect(revision()).toBe(3); // null and zero both allow bearer
      db.exec("update oauthClient set dpopBoundAccessTokens=1, disabled=0");
      expect(revision()).toBe(4); // one revision for one statement
      db.exec("update oauthClient set dpopBoundAccessTokens=1");
      expect(revision()).toBe(4);
      db.exec("update oauthClient set dpopBoundAccessTokens=null");
      expect(revision()).toBe(5); // returning to the old value cannot restore a pin
      db.exec(`insert into mcpBoundary (organizationId,selector,kind,userId,revision,boundary,updatedAt,updatedBy)
        values ('o','["person","u"]','person','u',1,'{"version":1,"mode":"off"}',20,'u');
        update mcpBoundary set revision=2, boundary='{"version":1,"mode":"inherit","requireSelection":true}', updatedAt=30;`);
      const trail = db.prepare("select target, detail from auditLog where action = 'mcp_permissions.changed' order by seq").all();
      expect(trail.map(r => [r.target, JSON.parse(String(r.detail))])).toEqual([
        ["person", { revision: 1, mode: "off", requireSelection: 0 }],
        ["person", { revision: 2, previous: "off", mode: "inherit", previousRequireSelection: 0, requireSelection: 1 }],
      ]);
      const marker = (revision: number) => JSON.stringify({
        revision, nonce: crypto.randomUUID(), digest: "sha256:" + String(revision).repeat(64),
      });
      const edit = db.prepare("update mcpBoundary set revision=?, receipt=? where organizationId='o'");
      for (const n of [3, 4]) edit.run(n, marker(n));
      const audit = db.prepare(`select detail from auditLog where organizationId='o'
        and action in ('mcp_permissions.changed','mcp_clients.changed','mcp_consent.granted','mcp_consent.changed','mcp_consent.disconnected') order by seq desc limit 1`).get();
      expect(JSON.parse(String(audit!.detail))).toMatchObject({
        revision: 4, previousReceipt: "sha256:" + "3".repeat(64), receipt: "sha256:" + "4".repeat(64),
      });
      expect(() => edit.run(5, "{}")).toThrow();
      expect(db.prepare("select revision from mcpBoundary").get()).toEqual({ revision: 4 });
    });
    fixture("accounts", "0018_mcp_boundaries.sql", "", db => {
      expect(db.prepare("select mcpGrant from appInstallation").all()).toEqual([]);
      const plan = (sql: string, ...args: string[]) => db.prepare("explain query plan " + sql)
        .all(...args).map(row => row.detail).join(" ");
      const index = "oauthClient_softwareId_applicationType_idx";
      for (const filter of ["softwareId = ?", "softwareId in (?, 'notes')"]) {
        expect(plan("select metadata from oauthClient where " + filter + " and applicationType = ?", "drive", "web"))
          .toContain(index);
      }
      const page = plan("select scopes from appInstallation where organizationId=? and status=? and mcpGrant is not null and appId>? order by appId limit 25",
        "o", "active", "drive");
      expect(page).toContain("appInstallation_org_status_app_idx");
      expect(page).not.toContain("TEMP B-TREE");
      for (const [index, query] of [
        ["oauthConsent_mcp_targets", "select id from oauthConsent where userId=? and referenceId=? and id>? order by id limit 13"],
        ["mcpAccessKey_mcp_targets", "select id from mcpAccessKey where userId=? and organizationId=? and revokedAt is null and id>? order by id limit 13"],
        ["agentPrincipal_mcp_targets", "select agentId from agentPrincipal where status=? and organizationId=? and agentId>? order by agentId limit 13"],
      ] as const) {
        const detail = plan(query, "u", "o", "last");
        expect(detail).toContain(index);
        expect(detail).not.toContain("TEMP B-TREE");
      }
      expect(plan("select target from auditLog where organizationId=? and action in ('mcp_permissions.changed','mcp_clients.changed','mcp_consent.granted','mcp_consent.changed','mcp_consent.disconnected') order by seq desc limit 12", "o"))
        .toContain("auditLog_mcp_settings");
      expect(plan(`select id from oauthRefreshToken where referenceId=? and userId=? and clientId=?`, "o", "u", "c"))
        .toContain("oauthRefreshToken_mcp_consent");
      expect(plan("select id from mcpOAuthGrant where consentId=?", "a")).toContain("mcpOAuthGrant_consent");
      expect(plan("select rowid from mcpOAuthGrant where expiresAt<=? order by expiresAt limit 500", "1"))
        .toContain("mcpOAuthGrant_expiry");
      expect(plan("select id from mcpOAuthGrant where codeHash=?", "test")).toContain("USING INDEX");
      expect(plan("select name from orgTeam where organizationId=? and id>? order by id limit 13", "o", "last"))
        .toContain("orgTeam_mcp_targets");
      expect(plan("select scopes from oauthConsent where referenceId=? and userId=? and clientId=?", "o", "u", "c"))
        .toContain("oauthConsent_mcp_client");
      expect(plan("select distinct clientId from oauthConsent where referenceId=? and clientId>? order by clientId limit 13", "o", "c"))
        .toContain("oauthConsent_mcp_registrations");
      const modes = plan("select json_extract(boundary,'$.mode'), json_extract(boundary,'$.expiresAt') from mcpBoundary indexed by mcpBoundary_mcp_coverage where organizationId=? and selector=?", "o", "s");
      expect(modes).toContain("mcpBoundary_mcp_coverage");
      expect(plan("select organizationId from member where userId=? and organizationId>? order by organizationId limit 80", "u", "o"))
        .toContain("member_mcp_workspaces");
    });
  });

  it("Collab adds only indexes and preserves thread, comment and notification rows", () => {
    fixture("collab", "0002_mcp_discussions.sql", `
      insert into collab_rooms values ('o','room','{}');
      insert into collab_threads values ('o','t','room',1,'{}');
      insert into collab_comments values ('o','c','room','t',1,'{"body":"example"}');
      insert into collab_notifications values ('o','n','u','room',1,'{"kind":"thread"}');`, (db, [migration]) => {
      db.exec(migration!);
      expect(db.prepare("select count(*) as n from sqlite_schema where name like 'collab_mcp_%' and type = 'index'").get()).toEqual({ n: 3 });
      for (const table of ["collab_rooms", "collab_threads", "collab_comments", "collab_notifications"]) {
        expect(db.prepare(`select count(*) as n from ${table}`).get()).toEqual({ n: 1 });
      }
      const plans = [
        ["threads", "select id from collab_threads where org='o' and room='room' order by created_at desc, id desc limit 26"],
        ["comments", "select id from collab_comments where org='o' and room='room' and thread='t' and json_extract(body,'$.deletedAt') is null order by created_at desc, id desc limit 26"],
        ["activity", "select id from collab_notifications where org='o' and recipient='u' and room is not null and json_extract(body,'$.kind')='thread' order by updated_at desc, id desc limit 12"],
      ];
      for (const [index, sql] of plans) {
        const plan = db.prepare("explain query plan " + sql).all().map(row => row.detail).join(" ");
        expect(plan).toContain("collab_mcp_" + index);
        expect(plan).not.toContain("TEMP B-TREE");
      }
    });
  });
});

it("upgrades first read approvals without converting their grants and commits OAuth tasks independently", () => {
  const digest = "sha256:" + "d".repeat(64);
  const pin = "sha256:" + "a".repeat(64);
  const receipt = JSON.stringify({ revision: 1, nonce: crypto.randomUUID(), digest });
  const selection = JSON.stringify({ version: 1, mode: "custom", graph: false, expiresAt: Math.floor(Date.now() / 1000) + 600,
    apps: [{ app: "agenda", binding: pin, tools: ["note"], scopes: ["context:read"] }] });
  const code = (id: string, client: string) => `insert into verification values ('${id}','${id}',
    '{"type":"authorization_code","query":{"client_id":"${client}"},"userId":"u","referenceId":"o"}',
    datetime('now','+1 minute'),1,1);`;
  fixture("accounts", "0039_mcp_oauth_tickets.sql", `
    insert into user (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
    insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
    insert into member (id,userId,organizationId,role,createdAt) values ('m','u','o','owner',1);
    insert into oauthResource (id,identifier,name) values ('r','urn:admetos:mcp','MCP');
    insert into oauthClient (id,clientId,redirectUris,name,tokenEndpointAuthMethod) values
      ('one','old','["https://app.example/cb"]','Existing','none'),
      ('two','fresh','["https://app.example/b"]','New','none');
    insert into oauthClientResource (id,clientId,resourceId) values
      ('o','old','urn:admetos:mcp'), ('n','fresh','urn:admetos:mcp');
    insert into mcpApproveReads values ('a','old','u','o','["urn:admetos:mcp"]','["openid","context:read"]',
      null,'2026-12-25T00:00:00Z',unixepoch()*1000,'${selection}',null,'${receipt}',0);
    ${code("before", "old")}
  `, db => {
    const nonce = crypto.randomUUID();
    const tickets = { v: 1, readListDigest: pin, inputs: { v: 1, nonce, hashes: [digest] } };
    const grant = (id: string) => db.prepare("select id from mcpOAuthGrant where codeHash=?").get(id)?.id;
    const approve = (input: unknown = tickets) => db.prepare(`insert into mcpApproveTickets values
      ('b','fresh','u','o','["urn:admetos:mcp"]','["openid","context:read"]',null,
      '2026-12-25T00:00:00Z',unixepoch()*1000,?,null,?,?,(select max(seq) from auditLog)) returning id`)
      .get(selection, receipt, JSON.stringify(input));
    const old = grant("before");
    expect(old).toMatch(/^r1_[0-9a-f]{32}$/);
    expect(db.prepare("select boundary,receipt,tickets from mcpReadApproval").all()).toEqual([{ boundary: selection, receipt, tickets: null }]);
    db.exec(code("after", "old"));
    expect(grant("after")).toMatch(/^r1_[0-9a-f]{32}$/);
    db.exec("update oauthConsent set mcpReadMode=2,scopes=scopes where id='a'");
    db.exec(code("released", "old"));
    expect(grant("released")).toMatch(/^[0-9a-f]{32}$/);
    expect(grant("before")).toBe(old);
    const previous = db.prepare("select seq,action,outcome from auditLog order by seq").all();
    for (const invalid of [null, {}, { ...tickets, args: {} }, { ...tickets, readListDigest: "x".repeat(71) },
      ...[{ nonce: "0".repeat(36) }, { hashes: [] }, { hashes: [digest, pin] }, { hashes: ["sha256:" + "Z".repeat(64)] },
        ...[null, true, false, 1, 0, "true"].map(issueTogether => ({ issueTogether })),
        { nonce: JSON.parse(receipt).nonce }, { arguments: { secret: "test" } }].map(patch =>
        ({ ...tickets, inputs: { ...tickets.inputs, ...patch } }))]) {
      expect(() => approve(invalid)).toThrow();
    }
    for (const trigger of [
      "mcpReadApproval", "auditLog when new.action='mcp_consent.granted'", "auditLog when new.target='consent'",
    ]) {
      db.exec("create temp trigger omit before insert on " + trigger + " begin select raise(ignore); end;");
      expect(() => approve()).toThrow();
      db.exec("drop trigger omit");
      expect(db.prepare("select id from oauthConsent").all()).toEqual([{ id: "a" }]);
      expect(db.prepare("select seq,action,outcome from auditLog order by seq").all()).toEqual(previous);
    }
    expect(approve()).toEqual({ id: "b" });
    expect(() => approve()).toThrow();
    expect(db.prepare("select boundary,receipt from mcpBoundary").all()).toEqual([{ boundary: selection, receipt }]);
    expect(db.prepare("select tickets from mcpReadApproval where consentId='b'").get()).toEqual({ tickets: JSON.stringify(tickets) });
    db.exec(code("task", "fresh"));
    expect(grant("task")).toMatch(new RegExp("^r2_[0-9a-f]{32}_" + nonce + "$"));
    expect(() => db.exec("update oauthConsent set mcpReadMode=2,scopes=scopes where id='b'")).toThrow();
    expect(() => db.exec("insert into mcpOAuthTicketUse values ('a',0,unixepoch()*1000)")).toThrow();
    expect(() => db.exec("insert into mcpOAuthTicketUse values ('b',1,unixepoch()*1000)")).toThrow();
    db.exec("insert into mcpOAuthTicketUse values ('b',0,unixepoch()*1000)");
    expect(() => db.exec("delete from mcpOAuthTicketUse")).toThrow();
    db.exec("delete from oauthConsent where id='b'");
    expect(db.prepare("select * from mcpOAuthTicketUse").all()).toEqual([]);
    expect(grant("task")).toBeUndefined();
    expect(grant("before")).toBe(old);
  });
});

it("preserves client settings on upgrade and requires a reviewed ticket transition", () => {
  const before = JSON.stringify({ version: 1, mode: "inherit",
    clients: { keys: true, approved: [], oauth: "approved", requireDpop: true, agents: true, specialists: false } });
  const after = JSON.stringify({ ...JSON.parse(before), clients: { ...JSON.parse(before).clients,
    requireOAuthTickets: true, requireKeyTickets: true } });
  fixture("accounts", "0040_mcp_personal_tickets.sql", `
    insert into user (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','owner@example.invalid',1,1,1);
    insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);
    insert into member (id,userId,organizationId,role,createdAt) values ('m','u','o','owner',1);
    insert into mcpBoundary(organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
      values('o','["workspace"]','workspace',9,'${before}',1,'u'),
            ('o','["agent","a"]','agent',1,'{"mode":"off","version":1}',1,'u');`, (db, release) => {
    expect(() => db.exec(release[0]!)).toThrow(/duplicate column/);
    const current = () => db.prepare("select revision,ticketRevision,boundary from mcpBoundary where kind='workspace'").get();
    expect(current()).toEqual({ revision: 9, ticketRevision: 0, boundary: before });
    const marker = JSON.stringify({ revision: 10, nonce: crypto.randomUUID(), digest: "sha256:" + "a".repeat(64) });
    const edit = db.prepare(`update mcpBoundary set revision=10, ticketRevision=?, receipt=?, boundary=? where kind='workspace'`);
    expect(() => edit.run(0, marker, after)).toThrow("personal ticket edit required");
    expect(() => edit.run(10, null, after)).toThrow("personal ticket edit required");
    expect(() => edit.run(10, marker, after.replace('"keys":true', '"keys":false'))).toThrow("invalid personal ticket rule");
    expect(current()).toEqual({ revision: 9, ticketRevision: 0, boundary: before });
    edit.run(10, marker, after);
    for (const enabled of ["off", "on"]) {
      db.exec("pragma recursive_triggers=" + enabled);
      expect(() => db.exec("delete from mcpBoundary where kind='workspace'")).toThrow("personal ticket edit required");
      expect(() => db.exec(`insert or replace into mcpBoundary (organizationId,selector,kind,revision,boundary,updatedAt,updatedBy)
        values('o','["workspace"]','workspace',11,'${before}',2,'u')`)).toThrow();
      expect(() => db.exec(`update or replace mcpBoundary set rowid=(select rowid from mcpBoundary where kind='workspace')
        where kind='agent'`)).toThrow();
      expect(current()).toEqual({ revision: 10, ticketRevision: 10, boundary: after });
    }
    expect(db.prepare("select count(*) as n from auditLog where action='mcp_clients.changed'").get()?.n).toBe(2);
    const detail = db.prepare(`select detail from auditLog where action='mcp_clients.changed' order by seq desc limit 1`).get();
    expect(JSON.parse(String(detail?.detail))).toMatchObject({ dpop: 1, keys: 1, oauthTickets: 1, keyTickets: 1 });
    db.exec("delete from organization where id='o'");
    expect(current()).toBeUndefined();
  });
});

it("upgrades existing authorizations and atomically retires the selected client's workspace state", () => {
  fixture("accounts", "0041_mcp_disconnect.sql", `
    insert into user(id,name,email,emailVerified,createdAt,updatedAt) values ('u','Owner','user@example.invalid',1,1,1);
    insert into organization(id,name,slug,createdAt) values ('o','Org','org',1);
    insert into member(id,userId,organizationId,role,createdAt) values ('m','u','o','member',1);
    insert into session(id,token,expiresAt,userId,createdAt,updatedAt) values ('s','s',9000000000000,'u',1,1);
    insert into oauthResource(id,identifier,name) values ('r','urn:admetos:mcp','MCP');
    insert into oauthClient(id,clientId,redirectUris,name,tokenEndpointAuthMethod) values
      ('one','host','["https://a.example/cb"]','Saved','none');
    insert into oauthClientResource(id,clientId,resourceId) values ('l','host','urn:admetos:mcp');
    insert into oauthConsent(id,userId,clientId,referenceId,scopes,createdAt,updatedAt)
      values ('previous','u','host','o','["openid"]',1,1);
    insert into oauthAccessToken(id,token,userId,clientId,referenceId,scopes,expiresAt,createdAt)
      values ('a','one','u','host','o','[]',9000000000000,1),('b','two','u','host','another','[]',9000000000000,1);`, db => {
    const end = db.prepare(`insert into mcpDisconnect(id,userId,org,clientId,revision,sessionId,deadline)
      values('previous','u','o','host',0,?,unixepoch()+60) returning id`);
    const tokens = () => db.prepare("select id from oauthAccessToken order by id").all();
    expect(() => end.all("stale")).toThrow("MCP disconnect unavailable");
    expect(tokens()).toEqual([{ id: "a" }, { id: "b" }]);
    expect(end.all("s")).toEqual([{ id: "previous" }]);
    expect(tokens()).toEqual([{ id: "b" }]);
    expect(db.prepare("select id from oauthConsent").all()).toEqual([]);
    expect(() => end.all("s")).toThrow("MCP disconnect unavailable");
    expect(db.prepare("select target from auditLog where action='mcp_consent.disconnected'").all()).toEqual([{ target: "client" }]);
    expect(db.prepare(`explain query plan select id from oauthAccessToken
      where referenceId='o' and userId='u' and clientId='host'`).all()[0]?.detail).toContain("oauthAccessToken_mcp_consent");
  });
});
