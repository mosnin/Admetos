import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { migrate, migrationFiles } from "./d1.js";

const columns = (raw: DatabaseSync, table: string) => (raw.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

describe("migrations", () => {
  it("apply from empty in order", () => {
    const files = migrationFiles();
    expect(files).toEqual(["0001_init.sql", "0002_mcp_commands.sql", "0003_mcp_read_redemptions.sql"]);
    const raw = new DatabaseSync(":memory:");
    migrate(raw, files);
    const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(tables).toEqual(["admetos_mcp_commands", "admetos_mcp_read_redemptions", "audit_log", "card", "card_grant", "enrollment", "outbox", "payment", "received_event", "vault_user"]);
  });

  it("have nowhere to put a card number, security code or processor answer", () => {
    const raw = new DatabaseSync(":memory:");
    migrate(raw, migrationFiles());
    const all = ["card", "card_grant", "enrollment", "payment", "vault_user", "outbox", "audit_log"].flatMap((t) => columns(raw, t).map((c) => `${t}.${c}`));
    for (const c of all) expect(c).not.toMatch(/pan|number|cvv|cvc|security|response|request_body|headers/i);
    expect(columns(raw, "card")).toEqual(expect.arrayContaining(["brand", "last4", "exp_month", "exp_year", "provider_card_id"]));
    // last4 holds four digits and nothing longer.
    const sql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
    expect(sql).toMatch(/last4 TEXT NOT NULL CHECK \(length\(last4\) = 4/);
  });
});
