// Release workstation only. No new service binds to the wallet database,
// and no API endpoint accepts these checks. All inputs and SQL are fixed
// apart from the workspace and UTC dates, supplied as bound parameters.
import { pathToFileURL } from "node:url";
import { readdirSync } from "node:fs";
import { verifyTarget } from "./files-health.mjs";
import { ReceiptError, checkReceipts, receiptScope, requireValue } from "./files-receipt-report.mjs";

const usage = "Supply --production --from=YYYY-MM-DD --through=YYYY-MM-DD.";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const migrationQuery = "SELECT name FROM d1_migrations ORDER BY id";
export function receiptOptions(args, env = process.env, now = Date.now()) {
  const one = (key) => args.find((a) => a.startsWith("--" + key + "="))?.slice(key.length + 3);
  const from = one("from"),
    through = one("through");
  requireValue(args.length === 3 && args.includes("--production") && !!from && !!through, usage);
  const scope = receiptScope(env.FILES_CHECK_WORKSPACE_ID, from, through, now);
  const billing = env.BILLING_D1_ID;
  requireValue(
    uuid.test(billing ?? "") &&
      [env.FILES_D1_ID, env.ACCOUNTS_D1_ID, env.FILES_PREVIEW_D1_ID].every((id) => id?.toLowerCase() !== billing.toLowerCase()),
    "Set a separate BILLING_D1_ID for the same account.",
  );
  return scope;
}

export async function verifyReceipts(args, { env = process.env, transport = fetch, now = Date.now() } = {}) {
  const scope = receiptOptions(args, env, now);
  try {
    await verifyTarget({ stage: "production", env, transport });
  } catch {
    throw new ReceiptError("The Files deployment could not be verified. Check files:health --production first.");
  }
  const prefix = "https://api.cloudflare.com/client/v4/accounts/" + env.CLOUDFLARE_ACCOUNT_ID;
  const db = env.BILLING_D1_ID;
  async function api(path, body) {
    let response;
    try {
      response = await transport(prefix + path, {
        method: body ? "POST" : "GET",
        signal: AbortSignal.timeout(60000),
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new ReceiptError("Check access to the intended Cloudflare account.");
    }
    requireValue(response.ok, "Receipt inventory request failed.");
    const data = await response.json().catch(() => null);
    requireValue(data?.success === true && !!data.result, "Incomplete receipt inventory.");
    return data.result;
  }
  const expected = readdirSync(new URL("../../billing/migrations/", import.meta.url))
    .filter((s) => s.endsWith(".sql"))
    .sort();
  async function identity() {
    const billing = await api("/workers/scripts/admetos-billing/settings");
    const bindings = billing.bindings?.filter((b) => b.name === "DB");
    requireValue(bindings?.length === 1 && bindings[0].type === "d1" && bindings[0].id === db, "Check the Billing database binding.");
    const info = await api("/d1/database/" + db);
    requireValue(info.uuid === db && info.name === "admetos-billing", "Check the Billing database identity.");
    const applied = await query("billing", migrationQuery, []);
    requireValue(
      expected.length > 0 && expected.length === applied.length && expected.every((file, n) => applied[n]?.name === file),
      "Review the deployed Billing migrations against this checkout.",
    );
  }
  async function query(service, sql, params) {
    const id = service === "billing" ? db : env.FILES_D1_ID;
    const data = await api("/d1/database/" + id + "/query", { sql, params });
    requireValue(
      data.length === 1 &&
        data[0]?.success === true &&
        Array.isArray(data[0].results) &&
        !data[0]?.meta?.changed_db &&
        (data[0]?.meta?.rows_written ?? 0) === 0,
      "The read-only receipt query did not return a complete result.",
    );
    return data[0].results;
  }
  await identity();
  const report = await checkReceipts(scope, query);
  await identity();
  try {
    await verifyTarget({ stage: "production", env, transport });
  } catch {
    throw new ReceiptError("Check the Files deployment again. Its final configuration could not be verified.");
  }
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await verifyReceipts(process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof ReceiptError ? error.message : "Storage receipt comparison failed. Check the operator environment.");
    process.exitCode = 1;
  }
}
