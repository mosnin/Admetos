import { MandateBudget, MandateUse, MAX_DECLARED_CARDINALITY } from "@admetos/contracts";

export const MCP_MANDATE_HISTORY = "admetos.mcp-mandate-history/v1";
export const MCP_MANDATE_HISTORY_MAX = 65_536;
export const MCP_MANDATE_HISTORY_LOST = 16;

/** Consecutive observation ticks across the whole trace, starting at zero.
 * Exactly one call per sample. Every request must be otherwise eligible. */
export interface McpMandateSample {
  begin: number;
  end: number;
  records: number;
  recipients: number;
  result: "applied" | "limit" | "lost";
}
export interface McpMandateHistory {
  format: typeof MCP_MANDATE_HISTORY;
  budget: Omit<MandateBudget, "credits">;
  before: MandateUse;
  after: MandateUse;
  samples: readonly McpMandateSample[];
}

const budgetShape = MandateBudget.strict();
const usageShape = MandateUse.strict();
const invalid = { format: MCP_MANDATE_HISTORY, ok: false, approved: false, status: "invalid" } as const;
const historyFields = ["format", "before", "after", "budget", "samples"];
const rowFields = ["begin", "end", "records", "recipients", "result"];
const usageFields = ["calls", "records", "recipients", "credits"];
function plain(value: object, fields: string[], exact = true) {
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (exact && keys.length !== fields.length) return false;
  return keys.every(k => {
    const d = Object.getOwnPropertyDescriptor(value, k);
    return typeof k === "string" && fields.includes(k) && !!d?.enumerable && "value" in d && d.value !== undefined;
  });
}
type Headroom = { calls: number; records: number; recipients: number };
type Box = Pick<Headroom, "records" | "recipients">;
const remaining = (budget: Headroom, cost: Headroom): Headroom => ({
  calls: budget.calls - cost.calls, records: budget.records - cost.records, recipients: budget.recipients - cost.recipients,
});
const nonnegative = (a: Headroom) => a.calls >= 0 && a.records >= 0 && a.recipients >= 0;
const cardinality = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= MAX_DECLARED_CARDINALITY;
const validUse = (u: MandateUse) => u.credits === 0 && Math.ceil(u.records / MAX_DECLARED_CARDINALITY) <= u.calls &&
  Math.ceil(u.recipients / MAX_DECLARED_CARDINALITY) <= u.calls;
function count(bits: number) {
  let n = 0;
  while (bits) { bits &= bits - 1; n++; }
  return n;
}

// At each refusal the observed debits started so far are known. A choice
// of missing debits that leaves enough of ALL THREE resources contradicts
// this refusal. Index these forbidden boxes by the number of missing calls
// started and then by the maximum debit count that would still fit.
class Refusals {
  byCount = new Map<number, Box[]>();

  add(seen: number, box: Headroom) {
    const limit = Math.min(seen, box.calls);
    const rows = this.byCount.get(limit);
    if (rows) rows.push(box);
    else this.byCount.set(limit, [box]);
  }

  index() {
    for (const rows of this.byCount.values()) {
      rows.sort((a, b) => a.records - b.records);
      for (let i = rows.length - 2; i >= 0; i--) {
        rows[i]!.recipients = Math.max(rows[i]!.recipients, rows[i + 1]!.recipients);
      }
    }
  }

  contradicted(calls: number, records: number, recipients: number) {
    for (const [limit, rows] of this.byCount) {
      if (calls > limit) continue;
      let lo = 0, hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rows[mid]!.records < records) lo = mid + 1;
        else hi = mid;
      }
      if (lo < rows.length && rows[lo]!.recipients >= recipients) return true;
    }
    return false;
  }
}

/** Exact for one grant between drained primary readings, with monotone
 * counters, no other users, resets, argument failures or policy changes.
 * A missing reply may represent one debit or none. It always blocks a
 * passing result, even when only one reconciliation is possible. */
export function verifyMcpMandateHistory(value: McpMandateHistory) {
  try { return verify(value); }
  catch { return { ...invalid }; }
}

function verify(value: McpMandateHistory) {
  if (!plain(value, historyFields) || value.format !== MCP_MANDATE_HISTORY) return { ...invalid };
  const { samples } = value;
  if (!plain(value.budget, usageFields.slice(0, 3), false) ||
      !Array.isArray(samples) || !samples.length || samples.length > MCP_MANDATE_HISTORY_MAX ||
      !plain(value.before, usageFields) || !plain(value.after, usageFields)) return { ...invalid };
  const budget = budgetShape.parse(value.budget);
  const before = usageShape.parse(value.before), after = usageShape.parse(value.after);
  if (!validUse(before) || after.credits !== 0) return { ...invalid };
  const caps: Headroom = {
    calls: budget.calls ?? Infinity, records: budget.records ?? Infinity, recipients: budget.recipients ?? Infinity,
  };
  const free = remaining(caps, before);
  if (!nonnegative(free)) return { ...invalid };

  // Two ticks per sample allow direct indexing. No sorting for complete logs.
  const events = new Int32Array(samples.length * 2);
  let lost = 0;
  for (let i = 0; i < samples.length; i++) {
    const field = Object.getOwnPropertyDescriptor(samples, i);
    if (!field?.enumerable || !("value" in field) || !plain(field.value, rowFields)) return { ...invalid };
    const row: McpMandateSample = field.value;
    const { begin, end, result } = row;
    if (!Number.isInteger(begin) || !Number.isInteger(end) ||
        begin < 0 || end >= events.length || begin >= end || events[begin] || events[end] ||
        !cardinality(row.records) || !cardinality(row.recipients)) return { ...invalid };
    if (result === "lost") lost++;
    else if (result !== "applied" && result !== "limit") return { ...invalid };
    events[begin] = i + 1;
    events[end] = -i - 1;
  }
  const summary = { format: MCP_MANDATE_HISTORY, ok: false, approved: false, samples: samples.length, lost } as const;
  const impossible = () => ({ ...summary, status: "inconsistent" as const, assignments: 0 });
  if (!validUse(after) || !nonnegative(remaining(caps, after))) return impossible();
  const target = remaining(after, before);
  if (!nonnegative(target)) return impossible();
  if (lost > MCP_MANDATE_HISTORY_LOST) return { ...summary, status: "too-many-lost" as const };

  const unknown: McpMandateSample[] = [];
  const limits: (Refusals | undefined)[] = [];
  let applied = 0;
  for (const event of events) {
    const row: McpMandateSample = samples[Math.abs(event) - 1]!;
    if (event > 0) {
      if (row.result === "lost") unknown.push(row);
      if (row.result !== "applied") continue;
      applied++;
      free.calls--; free.records -= row.records; free.recipients -= row.recipients;
      target.calls--; target.records -= row.records; target.recipients -= row.recipients;
    } else if (row.result === "limit" && free.calls >= 1 &&
        free.records >= row.records && free.recipients >= row.recipients) {
      const seen = unknown.length;
      if (!seen) return impossible();
      const index = limits[seen] ??= new Refusals();
      index.add(seen, { calls: free.calls - 1, records: free.records - row.records, recipients: free.recipients - row.recipients });
    }
  }
  if (!nonnegative(target) || target.calls > lost) return impossible();
  for (const group of limits) group?.index();

  let assignments = 0, ever = 0, always = (1 << lost) - 1;
  function explore(i: number, calls: number, records: number, recipients: number, mask: number) {
    if (calls > target.calls || calls + lost - i < target.calls ||
        records > target.records || recipients > target.recipients || limits[i]?.contradicted(calls, records, recipients)) return;
    if (i === lost) {
      if (records === target.records && recipients === target.recipients) {
        assignments++;
        ever |= mask;
        always &= mask;
      }
      return;
    }
    const row = unknown[i]!;
    explore(i + 1, calls, records, recipients, mask);
    explore(i + 1, calls + 1, records + row.records, recipients + row.recipients, mask | (1 << i));
  }
  explore(0, 0, 0, 0, 0);
  if (!assignments) return impossible();
  return {
    ...summary, ok: lost === 0, status: lost ? "incomplete" as const : "consistent" as const,
    assignments, applied, limits: samples.length - lost - applied,
    alwaysSpent: count(always), neverSpent: lost - count(ever), uncertain: count(ever ^ always),
  };
}
