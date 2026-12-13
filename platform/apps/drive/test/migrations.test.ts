import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { migrate, migrationFiles } from "./d1.js";

const columns = (raw: DatabaseSync, table: string) => (raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

describe("migrations", () => {
  it("apply from empty in order", () => {
    const files = migrationFiles();
    expect(files).toEqual(["0001_init.sql", "0002_dedupe.sql", "0003_previews.sql", "0004_bulk_plans.sql"]);
    const raw = new DatabaseSync(":memory:");
    migrate(raw, files);
    const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'file_text_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(["audit_log", "bulk_plan", "bulk_plan_item", "departed", "file", "file_text", "file_version", "folder", "idempotency", "org_usage", "outbox", "preview", "received_event", "share", "storage_day", "upload", "upload_part"].sort());
  });

  it("keep the audit log append-only", () => {
    const raw = new DatabaseSync(":memory:");
    migrate(raw, migrationFiles());
    raw.prepare("INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail) VALUES ('aud_1', 1, 'org_a', 'user', 'usr_a', 'x', 't', '{}')").run();
    expect(() => raw.prepare("UPDATE audit_log SET action = 'y'").run()).toThrow();
    expect(() => raw.prepare("DELETE FROM audit_log").run()).toThrow();
  });

  it("store link and upload credentials only as digests", () => {
    const raw = new DatabaseSync(":memory:");
    migrate(raw, migrationFiles());
    expect(columns(raw, "share")).toContain("link_hash");
    expect(columns(raw, "upload")).toContain("token_hash");
    for (const t of ["share", "upload"]) for (const c of columns(raw, t)) expect(c).not.toMatch(/^(token|link|secret)$/);
  });
});
