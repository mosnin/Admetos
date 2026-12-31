import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { migrate, migrationFiles } from "./d1.js";

const tables = (raw: DatabaseSync) =>
  (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);

describe("migrations", () => {
  it("are numbered, forward-only files that apply from empty in order", () => {
    const files = migrationFiles();
    expect(files).toEqual(["0001_init.sql", "0002_reconcile_and_reversals.sql", "0003_resolutions_and_charge_budgets.sql", "0004_mcp_read_redemptions.sql"]);
    const raw = new DatabaseSync(":memory:");
    migrate(raw, files);
    expect(tables(raw)).toEqual([
      "admetos_mcp_read_redemptions",
      "audit_log",
      "budget_counters",
      "budgets",
      "card_payments",
      "charge_counters",
      "holds",
      "imports",
      "ledger",
      "outbox",
      "requests",
      "reversal_limits",
      "reversals",
      "settlement_resolutions",
      "topup_intents",
      "wallets",
      "x402_payments",
    ]);
    // No table is left behind under a rebuild name.
    expect(tables(raw).some((t) => t.endsWith("_v2"))).toBe(false);
  });

  it("keep every row, sequence number and guard across the 0002 rebuild", () => {
    const raw = new DatabaseSync(":memory:");
    migrate(raw, ["0001_init.sql"]);
    raw.exec(`
      INSERT INTO wallets (org_id, balance_micros, held_micros, created_at, updated_at) VALUES ('org_a', 5000, 0, 1, 1);
      INSERT INTO ledger (id, org_id, kind, amount_micros, held_delta_micros, balance_after, held_after, ref, created_at)
        VALUES ('led_1', 'org_a', 'import', 7000, 0, 7000, 0, 'legacy-1', 1), ('led_2', 'org_a', 'usage', -2000, 0, 5000, 0, NULL, 2);
      INSERT INTO topup_intents (id, org_id, method, credits, micros, state, claim, created_by, created_at, expires_at)
        VALUES ('tpi_1', 'org_a', 'x402', 1, 1000, 'settling', 'clm_1', 'usr_1', 1, 2);
      INSERT INTO x402_payments (nonce, intent_id, org_id, state, claim, facilitator, created_at, updated_at)
        VALUES ('base:0x1', 'tpi_1', 'org_a', 'pending', 'clm_1', 'mock', 1, 1);
    `);
    migrate(raw, ["0002_reconcile_and_reversals.sql"]);

    expect(raw.prepare("SELECT seq, id, kind, amount_micros, ref FROM ledger ORDER BY seq").all()).toEqual([
      { seq: 1, id: "led_1", kind: "import", amount_micros: 7000, ref: "legacy-1" },
      { seq: 2, id: "led_2", kind: "usage", amount_micros: -2000, ref: null },
    ]);
    expect(raw.prepare("SELECT state, claim FROM topup_intents").get()).toEqual({ state: "settling", claim: "clm_1" });
    expect(raw.prepare("SELECT state, facilitator_tx, reconcile_attempts FROM x402_payments").get()).toEqual({ state: "pending", facilitator_tx: null, reconcile_attempts: 0 });

    // The sequence continues past the copied rows, and the new kind is accepted.
    raw.exec(`INSERT INTO ledger (id, org_id, kind, amount_micros, held_delta_micros, balance_after, held_after, ref, created_at)
      VALUES ('led_3', 'org_a', 'reversal', 1000, 0, 6000, 0, 'led_2', 3)`);
    expect(raw.prepare("SELECT seq FROM ledger WHERE id = 'led_3'").get()).toEqual({ seq: 3 });

    // Every guard survives: append-only ledger, closed kinds and states, the unique transaction reference.
    expect(() => raw.exec("UPDATE ledger SET amount_micros = 0 WHERE id = 'led_1'")).toThrow(/append-only/);
    expect(() => raw.exec("DELETE FROM ledger")).toThrow(/append-only/);
    expect(() => raw.exec("INSERT INTO ledger (id, org_id, kind, amount_micros, held_delta_micros, balance_after, held_after, created_at) VALUES ('led_x', 'org_a', 'gift', 1, 0, 1, 0, 4)")).toThrow(/CHECK/);
    expect(() => raw.exec("UPDATE x402_payments SET state = 'lost'")).toThrow(/CHECK/);
    expect(() => raw.exec("UPDATE topup_intents SET state = 'lost'")).toThrow(/CHECK/);
    raw.exec("UPDATE x402_payments SET state = 'needs_operator'");
    raw.exec("UPDATE topup_intents SET state = 'void'");
    raw.exec(`INSERT INTO topup_intents (id, org_id, method, credits, micros, state, created_by, created_at, expires_at) VALUES ('tpi_2', 'org_a', 'x402', 1, 1000, 'settling', 'usr_1', 1, 2)`);
    raw.exec(`INSERT INTO x402_payments (nonce, intent_id, org_id, state, claim, facilitator, tx_reference, created_at, updated_at) VALUES ('base:0x2', 'tpi_2', 'org_a', 'settled', 'c', 'mock', '0xt', 1, 1)`);
    expect(() =>
      raw.exec(`INSERT INTO x402_payments (nonce, intent_id, org_id, state, claim, facilitator, tx_reference, created_at, updated_at) VALUES ('base:0x3', 'tpi_2', 'org_a', 'settled', 'c', 'mock', '0xt', 1, 1)`),
    ).toThrow(/UNIQUE/);
  });

  it("add 0003's tables over existing data, append-only, one resolution per settlement", () => {
    const raw = new DatabaseSync(":memory:");
    migrate(raw, ["0001_init.sql", "0002_reconcile_and_reversals.sql"]);
    raw.exec(`INSERT INTO wallets (org_id, balance_micros, held_micros, created_at, updated_at) VALUES ('org_a', 5000, 0, 1, 1)`);
    migrate(raw, ["0003_resolutions_and_charge_budgets.sql"]);
    expect(raw.prepare("SELECT balance_micros FROM wallets").get()).toEqual({ balance_micros: 5000 });

    raw.exec(`INSERT INTO settlement_resolutions (org_id, idem_key, fingerprint, nonce, outcome, actor, reason, created_at) VALUES ('org_a', 'k1', 'f', 'base:0x1', 'failed', 'usr_op', 'never landed', 1)`);
    expect(() => raw.exec(`INSERT INTO settlement_resolutions (org_id, idem_key, fingerprint, nonce, outcome, actor, reason, created_at) VALUES ('org_a', 'k2', 'f', 'base:0x1', 'failed', 'usr_op', 'again', 1)`)).toThrow(/UNIQUE/);
    // A settled resolution names its transaction and its credit; a failed one names neither.
    expect(() => raw.exec(`INSERT INTO settlement_resolutions (org_id, idem_key, fingerprint, nonce, outcome, actor, reason, created_at) VALUES ('org_a', 'k3', 'f', 'base:0x2', 'settled', 'usr_op', 'x', 1)`)).toThrow(/CHECK/);
    expect(() => raw.exec("UPDATE settlement_resolutions SET reason = 'x'")).toThrow(/append-only/);
    expect(() => raw.exec("DELETE FROM settlement_resolutions")).toThrow(/append-only/);

    raw.exec(`INSERT INTO charge_counters (ledger_id, org_id, counters) VALUES ('led_1', 'org_a', '[]')`);
    expect(() => raw.exec("UPDATE charge_counters SET counters = '[]'")).toThrow(/append-only/);
    expect(() => raw.exec("DELETE FROM charge_counters")).toThrow(/append-only/);
  });
});
