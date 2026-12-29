import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { checkReceipts, readReceipts, compareReceipts, receiptScope } from "../../apps/drive/scripts/files-receipt-report.mjs";
import { receiptOptions, verifyReceipts } from "../../apps/drive/scripts/files-verify-receipts.mjs";

export async function receiptChecks(files, { env: base, transport: other }) {
  const billing = new DatabaseSync(":memory:");
  const dir = new URL("../../apps/billing/migrations/", import.meta.url);
  billing.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT NOT NULL)");
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    billing.exec(readFileSync(new URL(name, dir), "utf8"));
    billing.prepare("INSERT INTO d1_migrations(name) VALUES(?)").run(name);
  }
  const workspace = "org_" + "a".repeat(32),
    neighbor = "org_" + "b".repeat(32);
  const billID = "00000000-0000-4000-8000-000000000004";
  const env = { ...base, BILLING_D1_ID: billID, FILES_CHECK_WORKSPACE_ID: workspace };
  const args = ["--production", "--from=2026-01-01", "--through=2026-01-03"];
  const now = Date.parse("2026-01-04");
  const scope = receiptOptions(args, env, now);
  assert.equal(scope.dates.length, 3);
  for (const invalid of [
    [],
    args.slice(1),
    [...args, "--help"],
    ["--preview", ...args.slice(1)],
    ["--production", "--from=2026-01-01", "--from=2026-01-02"],
  ])
    assert.throws(() => receiptOptions(invalid, env, now));
  for (const [first, last] of [
    ["2026-01-01", "2026-01-04"],
    ["2025-10-01", "2026-01-01"],
    ["2026-01-02", "2026-01-01"],
    ["2025-02-29", "2025-03-01"],
    ["1", "2"],
  ])
    assert.throws(() => receiptScope(workspace, first, last, now));
  for (const value of ["", base.ACCOUNTS_D1_ID, base.FILES_D1_ID, base.FILES_PREVIEW_D1_ID, "wrong"])
    assert.throws(() => receiptOptions(args, { ...env, BILLING_D1_ID: value }, now));
  assert.throws(() => receiptOptions(args, { ...env, FILES_CHECK_WORKSPACE_ID: workspace + "' OR TRUE" }, now));
  const sqlCheck = (sql) => {
    assert.match(sql, /^SELECT /);
    assert.doesNotMatch(sql, /\b(?:update|insert|delete|attach|drop|pragma|alter|replace)\b|;/i);
    assert(!sql.includes(workspace));
  };
  const query = async (service, sql, params) => {
    sqlCheck(sql);
    assert.deepEqual(params, [workspace, scope.from, scope.through]);
    return (service === "files" ? files : billing).prepare(sql).all(...params);
  };
  const account = "https://api.cloudflare.com/client/v4/accounts/" + env.CLOUDFLARE_ACCOUNT_ID;
  const transport = (fault) => async (url, options) => {
    assert(url.startsWith(account + "/"));
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.authorization, "Bearer " + env.CLOUDFLARE_API_TOKEN);
    const path = url.slice(account.length);
    const ok = (result) => Response.json({ success: true, result });
    if (path === "/workers/scripts/admetos-billing/settings") {
      assert.equal(options.method, "GET");
      if (fault === "denied") return new Response(env.CLOUDFLARE_API_TOKEN, { status: 403 });
      if (fault === "network") throw new Error(env.CLOUDFLARE_API_TOKEN);
      return ok({ bindings: [{ type: "d1", name: "DB", id: fault === "worker" ? env.FILES_D1_ID : billID }] });
    }
    if (path === "/d1/database/" + billID) {
      assert.equal(options.method, "GET");
      return ok({ uuid: billID, name: fault === "database" ? "another" : "admetos-billing" });
    }
    if (options.method === "POST") {
      const { sql, params } = JSON.parse(options.body);
      if (path === "/d1/database/" + billID + "/query" || (path === "/d1/database/" + env.FILES_D1_ID + "/query" && params?.length)) {
        sqlCheck(sql);
        const rows = sql.startsWith("SELECT name FROM d1_migrations")
          ? billing.prepare(sql).all()
          : await query(path.includes(billID) ? "billing" : "files", sql, params);
        if (fault === "missing") return ok([]);
        return ok([
          { success: fault !== "failed", results: fault === "schema" ? rows.slice(1) : rows, meta: { changed_db: fault === "changed" } },
        ]);
      }
    }
    return other(url, options);
  };
  files.exec("SAVEPOINT receipts");
  try {
    const row = files.prepare(
      "INSERT INTO storage_day(org_id,day,peak_bytes,billed,micros,statement_version,attempts,ledger_id,refusal) VALUES(?,?,?,?,?,1,?,?,?)",
    );
    const entry = billing.prepare(
      `INSERT INTO ledger(id,org_id,kind,amount_micros,held_delta_micros,balance_after,held_after,app,meter,quantity,description,created_at) VALUES(?,?,'usage',-1000,0,10000,0,'drive','drive.storage','1.5','Files storage 2026-01-02',?)`,
    );
    const request = billing.prepare(
      "INSERT INTO requests(org_id,app,idem_key,route,fingerprint,result_id,created_at) VALUES(?,'drive',?,'usage',?,?,?)",
    );
    for (const [i, id] of [workspace, neighbor].entries()) {
      const key = "drive.storage:" + id + ":2026-01-02";
      const ledger = "led_" + String(i).repeat(32);
      row.run(id, scope.from, 100, "free", 0, 0, null, null);
      row.run(id, "2026-01-02", 2.5 * 1024 ** 3, "charged", 1000, 2, ledger, null);
      row.run(id, scope.through, 2.5 * 1024 ** 3, "refused", 1000, 1, null, "budget_exceeded");
      entry.run(ledger, id, now);
      request.run(
        id,
        key,
        JSON.stringify([
          "usage",
          { description: "Files storage 2026-01-02", idempotencyKey: key, meter: "drive.storage", micros: 1000, quantity: "1.5" },
        ]),
        ledger,
        now,
      );
    }
    const expected = {
      ok: true,
      reviewedDays: 3,
      chargedDays: 1,
      freeDays: 1,
      refusedDays: 1,
      matchedMicros: 1000,
      unconfirmedDebits: 0,
      issues: [],
    };
    assert.deepEqual(await verifyReceipts(args, { env, transport: transport(), now }), expected);
    for (const fault of ["worker", "database", "denied", "network", "failed", "missing", "changed", "schema"])
      await assert.rejects(
        verifyReceipts(args, { env, transport: transport(fault), now }),
        (e) => !e.message.includes(env.CLOUDFLARE_API_TOKEN) && !e.message.includes(workspace),
        fault,
      );
    const before = await readReceipts(scope, query);
    for (const [test, reason] of [
      [(a) => (a.rows[0].micros = 7), "price_mismatch"],
      [(a) => (a.rows[0].billed = null), "pending"],
      [(a) => a.rows.pop(), "unrecorded_day"],
      [(a) => a.rows.splice(1, 1), "request_without_day"],
      [(a) => (a.rows[1].billed = null), "pending_with_wallet_record"],
      [(a) => (a.rows[1].statement_version = 0), "unverified_tariff"],
      [(a) => (a.rows[1].ledger_id = "led_another"), "debit_mismatch"],
      [(a) => (a.rows[1].billed = "refused"), "unexpected_wallet_record"],
      [(a) => (a.rows[2].refusal = null), "invalid_refusal"],
      [(a) => (a.entries[0].amount_micros = -20), "debit_mismatch"],
      [(a) => (a.entries[0].quantity = "2"), "debit_mismatch"],
      [(a) => (a.entries[0].refunds = 1), "review_reversals"],
      [(a) => (a.entries[0].credits = 1), "review_reversals"],
      [(a) => (a.keys[0].fingerprint += "x"), "request_mismatch"],
      [(a) => (a.keys[0].route = "hold"), "request_mismatch"],
      [(a) => a.keys.pop(), "missing_wallet_record"],
    ]) {
      const sample = structuredClone(before);
      test(sample);
      const report = compareReceipts(scope, sample);
      assert(!report.ok && report.issues.some((v) => v.reason === reason), reason);
      for (const secret of [workspace, "led_", "drive.storage", env.CLOUDFLARE_API_TOKEN]) assert(!JSON.stringify(report).includes(secret));
    }
    const dup = structuredClone(before);
    dup.entries.push(dup.entries[0]);
    assert.throws(() => compareReceipts(scope, dup), /Duplicate/);
    let calls = 0;
    await assert.rejects(
      checkReceipts(scope, async (...values) => {
        const rows = await query(...values);
        if (++calls === 4) rows[1].attempts++;
        return rows;
      }),
      /changed during/,
    );
    entry.run("led_duplicate", workspace, now);
    const double = await verifyReceipts(args, { env, transport: transport(), now });
    assert.equal(double.unconfirmedDebits, 1);
    assert.equal(double.ok, false);
    console.log(
      "Storage statements matched their scoped usage requests and wallet debits. Unlinked debits, refunds, mismatches, changed records, cross-account settings and migration drift were rejected.",
    );
  } finally {
    files.exec("ROLLBACK TO receipts; RELEASE receipts");
    billing.close();
  }
}
