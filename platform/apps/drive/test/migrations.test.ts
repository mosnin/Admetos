import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { migrate, migrationFiles } from "./d1.js";

const columns = (raw: DatabaseSync, table: string) => (raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

describe("migrations", () => {
  it("apply from empty in order", () => {
    const files = migrationFiles();
    expect(files).toEqual(["0001_init.sql", "0002_dedupe.sql", "0003_previews.sql", "0004_bulk_plans.sql", "0005_file_requests.sql"]);
    const raw = new DatabaseSync(":memory:");
    migrate(raw, files);
    const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'file_text_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(["audit_log", "bulk_plan", "bulk_plan_item", "departed", "file", "file_text", "file_version", "folder", "idempotency", "member_mark", "org_usage", "outbox", "preview", "received_event", "share", "storage_day", "upload", "upload_part"].sort());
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

  it("keep every row when file requests rebuild their tables, with foreign keys and the append-only log intact", () => {
    const raw = new DatabaseSync(":memory:");
    const files = migrationFiles();
    migrate(raw, files.slice(0, -1));
    raw.exec("PRAGMA foreign_keys = ON");
    raw.prepare("INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at) VALUES ('fol_1', 'org_a', 'workspace', '', NULL, 'F', 'user', 'usr_a', 1)").run();
    raw.prepare("INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at) VALUES ('shr_1', 'org_a', 'folder', 'fol_1', 'person', 'usr_b', 'viewer', NULL, NULL, 'user', 'usr_a', 1)").run();
    raw.prepare("INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail) VALUES ('aud_1', 1, 'org_a', 'user', 'usr_a', 'x', 't', '{}')").run();
    migrate(raw, files.slice(-1));
    expect(raw.prepare("SELECT id, role, used_files FROM share").all()).toEqual([{ id: "shr_1", role: "viewer", used_files: 0 }]);
    expect(raw.prepare("SELECT count(*) AS n FROM audit_log").get()).toEqual({ n: 1 });
    expect(raw.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(() => raw.prepare("DELETE FROM audit_log").run()).toThrow();
    // A file request is only ever a link on a folder, with an end and caps it cannot pass.
    const insert = (target: string, extra: string) => () => raw.prepare(`INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at, maker_role, max_files, max_bytes, used_files) VALUES ('shr_2', 'org_a', ${target}, 'link', '', 'upload', 'h', 9, 'user', 'usr_a', 1, 'member', 1, 1, ${extra})`).run();
    expect(insert("'file', 'fil_1'", "0")).toThrow();
    expect(insert("'folder', 'fol_1'", "2")).toThrow();
    expect(insert("'folder', 'fol_1'", "1")).not.toThrow();
  });
});
