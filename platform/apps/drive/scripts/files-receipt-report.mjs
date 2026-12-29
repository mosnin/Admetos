// Offline checks for one workspace's storage receipts. No joins or
// permissions across services are added to the application.
import { createHash } from "node:crypto";

export class ReceiptError extends Error {}
export const requireValue = (ok, msg) => {
  if (!ok) throw new ReceiptError(msg);
};
const gib = 1024n ** 3n;
const dayLength = 86400000;
const utc = (n) => new Date(n).toISOString().slice(0, 10);
const day = (s) => {
  requireValue(
    typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && utc(Date.parse(s)) === s,
    "Choose exact UTC dates.",
  );
  return Date.parse(s);
};
export function receiptScope(workspace, from, through, now = Date.now()) {
  requireValue(/^org_[0-9a-zA-Z]{32}$/.test(workspace ?? ""), "Set FILES_CHECK_WORKSPACE_ID to one authorized workspace.");
  const first = day(from),
    last = day(through);
  requireValue(first <= last && last < day(utc(now)) && last - first < 31 * dayLength, "Choose one to 31 closed UTC days.");
  return { workspace, from, through, dates: Array.from({ length: 1 + (last - first) / dayLength }, (_, i) => utc(first + i * dayLength)) };
}
// Reproduce the version-one tariff independently, using integer arithmetic
// all the way through rounding. Refuse any unreviewed statement version.
function price(peak) {
  const extra = peak > Number(gib) ? BigInt(peak) - gib : 0n;
  const units = (extra * 1000000n) / gib;
  const quantity = String(units / 1000000n) + "." + String(units % 1000000n).padStart(6, "0");
  return { micros: Number((extra * 20000n) / (gib * 30n)), quantity: quantity.replace(/0+$/, "").replace(/\.$/, "") };
}
const requests = `SELECT substr(idem_key,-10) day,idem_key,route,result_id,fingerprint FROM requests
 WHERE org_id=?1 AND app='drive' AND idem_key BETWEEN 'drive.storage:'||?1||':'||?2 AND 'drive.storage:'||?1||':'||?3
 ORDER BY idem_key LIMIT 32`;
const statements = `SELECT day,peak_bytes,billed,micros,statement_version,ledger_id,refusal,attempts
 FROM storage_day WHERE org_id=?1 AND day BETWEEN ?2 AND ?3 ORDER BY day LIMIT 32`;
// Include unlinked debits in the date range as well as those named by a
// request. A retry which debited twice must not pass with one valid receipt.
const debits = `SELECT l.id,l.kind,l.app,l.amount_micros,l.held_delta_micros,l.agent_id,l.meter,l.quantity,l.description,
 (SELECT count(*) FROM reversals r WHERE r.org_id=?1 AND r.entry_id=l.id) refunds,
 (SELECT count(*) FROM ledger t WHERE t.org_id=?1 AND t.kind='reversal' AND t.ref=l.id) credits
 FROM ledger l WHERE l.org_id=?1 AND (
   (l.app='drive' AND l.kind='usage' AND l.meter='drive.storage'
    AND (l.description BETWEEN 'Files storage '||?2 AND 'Files storage '||?3
    OR l.description BETWEEN 'Drive storage '||?2 AND 'Drive storage '||?3))
   OR l.id IN (SELECT result_id FROM requests WHERE org_id=?1 AND app='drive'
    AND idem_key BETWEEN 'drive.storage:'||?1||':'||?2 AND 'drive.storage:'||?1||':'||?3))
 ORDER BY l.id LIMIT 32`;
export async function readReceipts(scope, query) {
  const args = [scope.workspace, scope.from, scope.through];
  const rows = await query("files", statements, args);
  const keys = await query("billing", requests, args);
  const entries = await query("billing", debits, args);
  for (const group of [rows, keys, entries])
    requireValue(
      Array.isArray(group) && group.length <= scope.dates.length,
      "More records than days or an incomplete response. Review duplicate charges.",
    );
  return { rows, keys, entries };
}

function by(group, name, allowed) {
  const map = new Map();
  for (const row of group) {
    const id = row?.[name];
    requireValue(
      typeof id === "string" && id.length > 0 && (!allowed || allowed.includes(id)) && !map.has(id),
      "Duplicate or unexpected receipt records.",
    );
    map.set(id, row);
  }
  return map;
}
const status = (date, state, micros = 0) => ({ date, state, micros });
const states = ["charged", "free", "refused"];
const denials = ["insufficient_funds", "budget_exceeded", "over_per_action_cap"];
export function compareReceipts(scope, data) {
  const { workspace, dates } = scope;
  const files = by(data.rows, "day", dates),
    keys = by(data.keys, "day", dates),
    entries = by(data.entries, "id");
  const confirmed = new Set();
  const report = dates.map((date) => {
    const f = files.get(date),
      key = keys.get(date);
    const entry = key ? entries.get(key.result_id) : undefined;
    const problem = (state) => status(date, state);
    if (!f) return problem(key ? "request_without_day" : "unrecorded_day");
    if (f.statement_version !== 1) return problem("unverified_tariff");
    if (!Number.isSafeInteger(f.peak_bytes) || f.peak_bytes < 0 || !Number.isSafeInteger(f.attempts) || f.attempts < 0)
      return problem("invalid_peak_or_attempts");
    const { micros, quantity } = price(f.peak_bytes);
    if (f.billed === null) return problem(key ? "pending_with_wallet_record" : "pending");
    if (f.micros !== micros) return problem("price_mismatch");
    if (f.billed === "free" || f.billed === "refused") {
      if (key || f.ledger_id !== null) return problem("unexpected_wallet_record");
      if (f.billed === "free") return !micros && f.refusal === null && f.attempts === 0 ? problem("free") : problem("invalid_free_day");
      return micros > 0 && f.attempts > 0 && denials.includes(f.refusal) ? problem("refused") : problem("invalid_refusal");
    }
    if (f.billed !== "charged" || !micros || !f.attempts || f.refusal !== null || typeof f.ledger_id !== "string" || !f.ledger_id)
      return problem("invalid_charge");
    if (!key || !entry) return problem("missing_wallet_record");
    const idempotencyKey = "drive.storage:" + workspace + ":" + date;
    const description = "Files storage " + date;
    const meter = "drive.storage";
    const fingerprint = JSON.stringify(["usage", { description, idempotencyKey, meter, micros, quantity }]);
    if (key.idem_key !== idempotencyKey || key.route !== "usage" || key.fingerprint !== fingerprint) return problem("request_mismatch");
    if (
      entry.id !== f.ledger_id ||
      confirmed.has(entry.id) ||
      entry.app !== "drive" ||
      entry.kind !== "usage" ||
      entry.amount_micros !== -micros ||
      entry.held_delta_micros !== 0 ||
      entry.agent_id !== null ||
      entry.meter !== meter ||
      entry.quantity !== quantity ||
      entry.description !== description
    )
      return problem("debit_mismatch");
    if (entry.refunds !== 0 || entry.credits !== 0) return problem("review_reversals");
    confirmed.add(entry.id);
    return status(date, "charged", micros);
  });
  const issues = report.filter((r) => !states.includes(r.state)).map(({ date, state }) => ({ date, reason: state }));
  const count = (state) => report.filter((r) => r.state === state).length;
  const unconfirmedDebits = entries.size - confirmed.size;
  const total = report.reduce((n, r) => n + BigInt(r.micros), 0n);
  requireValue(total <= BigInt(Number.MAX_SAFE_INTEGER), "Review workspace totals.");
  return {
    ok: !issues.length && !unconfirmedDebits,
    reviewedDays: dates.length,
    chargedDays: count("charged"),
    freeDays: count("free"),
    refusedDays: count("refused"),
    matchedMicros: Number(total),
    unconfirmedDebits,
    issues,
  };
}
export async function checkReceipts(scope, query) {
  const start = await readReceipts(scope, query);
  const result = compareReceipts(scope, start);
  // These checks span two services. A changed input must invalidate the
  // report even when aggregate counts or charges happen to be identical.
  const hash = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
  const end = await readReceipts(scope, query);
  requireValue(hash(start) === hash(end), "Receipts changed during the comparison. Recheck after settlement.");
  return result;
}
