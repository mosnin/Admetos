// Compare the same prepared statements and rows before and after 0020.
// Disposable in-memory SQLite only. The separate mcp-scale test runs the
// actual application and Better Auth adapter end to end.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const migrations = new URL("../migrations/", import.meta.url);
const read = file => readFileSync(new URL(file, migrations), "utf8");
const release = "0020_mcp_directory.sql";
const db = new DatabaseSync(":memory:");
const size = 100_000;
const count = 25;
const key = n => "product-" + String(n).padStart(6, "0");

try {
  db.exec("pragma foreign_keys=on");
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql") && f < release).sort()) db.exec(read(file));
  db.exec(`begin;
    insert into "user" (id,name,email,emailVerified,createdAt,updatedAt) values ('u','Reviewer','owner@example.invalid',1,1,1);
    insert into organization (id,name,slug,createdAt) values ('o','Workspace','workspace',1);`);
  const client = db.prepare(`insert into oauthClient
    (id,clientId,softwareId,applicationType,redirectUris,name,metadata,scopes,disabled)
    values (?, ?, ?, ?, '[]', 'Example', '{}', '["context:read"]', 0)`);
  const install = db.prepare(`insert into appInstallation
    (id,organizationId,appId,scopes,status,installedBy,createdAt,updatedAt,mcpGrant)
    values (?, 'o', ?, '["context:read"]', ?, 'u', 1, 1, ?)`);
  for (let i = 0; i < size; i++) {
    const id = key(i);
    const app = i % 100 === 0;
    client.run(id, "client-" + id, app ? id : null, app ? "web" : "native");
    install.run(id, id, i % 2 === 0 ? "active" : "removed", app ? '{"v":1,"agents":[],"url":"https://app.example.invalid/mcp"}' : null);
  }
  db.exec("commit");
  const fields = "clientId,softwareId,name,scopes,metadata,disabled";
  const many = Array.from({ length: count }, (_, i) => key((i + 501) * 100));
  const cases = [
    ["target", `select ${fields} from oauthClient where softwareId = ? and applicationType = ? limit 1`, [key(99_900), "web"]],
    ["batch", `select ${fields} from oauthClient where softwareId in (${many.map(() => "?")}) and applicationType = ? limit 25`, [...many, "web"]],
    ["page", "select * from appInstallation where organizationId = ? and status = ? and mcpGrant is not null and appId > ? order by appId limit 25",
      ["o", "active", key(50_000)]],
  ];
  console.log(JSON.stringify({ node: process.version, ...db.prepare("select sqlite_version() as sqlite").get(), clients: size,
    installations: size, active: size / 2, reviewed: size / 100, samples: 40 }));
  const expected = new Map();
  for (const stage of ["0019", "0020"]) {
    if (stage === "0020") {
      const pages = () => db.prepare("pragma page_count").get().page_count;
      const before = pages();
      const start = performance.now();
      db.exec(read(release));
      const buildMs = performance.now() - start;
      console.log(JSON.stringify({ indexBytes: (pages() - before) * db.prepare("pragma page_size").get().page_size, buildMs }));
    }
    for (const [name, sql, parameters] of cases) {
      const statement = db.prepare(sql);
      const plan = db.prepare("explain query plan " + sql).all(...parameters).map(row => row.detail);
      const samples = [];
      for (let i = 0; i < 45; i++) {
        const start = performance.now();
        const rows = statement.all(...parameters);
        const elapsed = performance.now() - start;
        if (i >= 5) samples.push(elapsed);
        assert.equal(rows.length, name === "target" ? 1 : count);
        const ids = rows.map(row => row.appId ?? row.softwareId);
        if (name === "batch") ids.sort();
        if (!expected.has(name)) expected.set(name, name === "target" ? [key(99_900)] : many);
        assert.deepEqual(ids, expected.get(name));
      }
      samples.sort((a,b) => a-b);
      console.log(JSON.stringify({ stage, name, plan, p50Ms: samples[19], p95Ms: samples[37] }));
    }
  }
} finally { db.close(); }
