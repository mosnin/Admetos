import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_USE, canonicalJson, type MandateUse } from "@admetos/contracts";
import { runCli } from "../src/run.js";
import {
  MCP_MANDATE_HISTORY, MCP_MANDATE_HISTORY_MAX, verifyMcpMandateHistory,
  type McpMandateHistory as History, type McpMandateSample as Sample,
} from "../src/mcp-mandate-history.js";

function sample(begin: number, end: number, result: Sample["result"], records = 1, recipients = 1): Sample {
  return { begin, end, result, records, recipients };
}
function use(calls = 0, records = calls, recipients = calls): MandateUse {
  return { calls, records, recipients, credits: 0 };
}
function history(samples: Sample[], after = use(1), budget: History["budget"] = { calls: 1 }): History {
  return { format: MCP_MANDATE_HISTORY, budget, before: NO_USE, after, samples };
}
const known = history([sample(0, 1, "applied"), sample(2, 3, "limit")]);

it("distinguishes an unexplainable refusal from a lawful overlap with identical totals", () => {
  expect(verifyMcpMandateHistory(known)).toMatchObject({ status: "consistent", ok: true, approved: false, assignments: 1 });
  expect(verifyMcpMandateHistory(history([sample(0, 1, "limit"), sample(2, 3, "applied")]))).toMatchObject({
    status: "inconsistent", ok: false,
  });
  expect(verifyMcpMandateHistory(history([sample(1, 3, "applied"), sample(0, 2, "limit")]))).toMatchObject({ ok: true });
  expect(verifyMcpMandateHistory({ ...known, before: use(1), after: use(2), budget: { records: 2 } })).toMatchObject({ ok: true });
  expect(verifyMcpMandateHistory({ ...known, after: use(2) })).toMatchObject({ status: "inconsistent" });
  expect(verifyMcpMandateHistory(history([sample(0, 1, "limit", 5, 1)], use(0), { records: 4 }))).toMatchObject({ ok: true });
});

it("enumerates optional debits, never turning incomplete evidence into a pass", () => {
  const a = sample(0, 1, "lost");
  const b = sample(4, 5, "lost");
  const fixed = verifyMcpMandateHistory(history([a, b, sample(2, 3, "limit")]));
  expect(fixed).toMatchObject({ ok: false, status: "incomplete", assignments: 1, alwaysSpent: 1, neverSpent: 1, uncertain: 0 });
  expect(verifyMcpMandateHistory(history([a, sample(2, 3, "lost")]))).toMatchObject({
    ok: false, status: "incomplete", assignments: 2, alwaysSpent: 0, neverSpent: 0, uncertain: 2,
  });
  expect(verifyMcpMandateHistory(history([a, b, sample(2, 3, "limit")], use(0)))).toMatchObject({ status: "inconsistent" });
  const rows = Array.from({ length: 16 }, (_, i) => sample(i, 31 - i, "lost"));
  expect(verifyMcpMandateHistory(history(rows, use(8), { calls: 8 }))).toMatchObject({
    status: "incomplete", ok: false, assignments: 12_870, uncertain: 16,
  });
  expect(verifyMcpMandateHistory(history([...rows, sample(32, 33, "lost")]))).toMatchObject({ ok: false, status: "too-many-lost" });
});

it("rejects malformed or unsupported histories without echoing data", () => {
  const row = known.samples[0]!;
  let reads = 0;
  for (const patch of [
    { samples: [{ ...row, get result() { reads++; return "applied"; } }] },
    { samples: [Object.assign(Object.create(row), { secret: "private" })] },
    { samples: null }, { samples: [] }, { samples: [row, row] }, { samples: [{ ...row, begin: -1 }] },
    { samples: [{ ...row, end: 2 }] }, { samples: [{ ...row, result: "private" }] },
    { samples: [{ ...row, recipients: 1.5 }] }, { samples: [{ ...row, records: 100001 }] },
    { samples: [{ ...row, private: "value" }] }, { samples: new Array(MCP_MANDATE_HISTORY_MAX + 1) },
    { budget: {} }, { budget: { credits: 1 } }, { budget: { calls: 0 } }, { budget: { calls: 1_000_001 } },
    { after: { ...use(1), credits: 1 } }, { before: use(2) }, { before: use(0, 1, 0) }, { before: use(2 ** 53) },
    { private: "unknown" }, { format: "private" },
  ]) {
    expect(verifyMcpMandateHistory({ ...known, ...patch } as History), JSON.stringify(Object.keys(patch))).toEqual({
      format: MCP_MANDATE_HISTORY, status: "invalid", ok: false, approved: false,
    });
  }
  expect(reads).toBe(0);
});

it("checks both fully observed and uncertain histories at the advertised limit", () => {
  const n = MCP_MANDATE_HISTORY_MAX;
  const rows = Array.from({ length: n }, (_, i) => sample(i, 2 * n - i - 1, i % 2 ? "limit" : "applied", 100_000));
  const answer = verifyMcpMandateHistory(history(rows, use(n / 2, n * 50_000, n / 2), { calls: n / 2 }));
  expect(answer).toMatchObject({ ok: true, applied: 32768, limits: 32768 });
  for (let i = 0; i < 16; i++) rows[i]!.result = "lost";
  expect(verifyMcpMandateHistory(history(rows, use(n / 2, n * 50_000, n / 2), { calls: n / 2 }))).toMatchObject({
    status: "incomplete", assignments: 12870, uncertain: 16,
  });
}, 20_000);

function permutations(values: number[]): number[][] {
  if (!values.length) return [[]];
  return values.flatMap(v => permutations(values.filter(w => w !== v)).map(tail => [v, ...tail]));
}
const orders = permutations([0, 1, 2]);
const ticks = permutations([0, 1, 2, 3, 4, 5]).filter(([a, b, c, d, e, f]) =>
  a! < b! && c! < d! && e! < f! && a! < c! && c! < e!);
const caps: History["budget"][] = [
  { calls: 1 }, { records: 1 }, { recipients: 1 }, { calls: 2, records: 1, recipients: 1 },
  { calls: 1, records: 2, recipients: 1 }, { calls: 2, records: 2, recipients: 2 }, { calls: 3, records: 3, recipients: 3 },
];
function pop(i: number) { return (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1); }
function totals(rows: Sample[], mask: number) {
  const result = use(0);
  for (const [i, row] of rows.entries()) if (mask & (1 << i)) {
    result.calls++; result.records += row.records; result.recipients += row.recipients;
  }
  return result;
}
const code = (u: MandateUse) => u.calls * 16 + u.records * 4 + u.recipients;

// Independent oracle. Try every outcome of lost requests and every legal
// total order. A lost request without a debit may have never reached the
// service. Replay successful ones and all known answers on mutable counters.
function replay(rows: Sample[], budget: History["budget"], lost: number, order: number[]) {
  const used = use(0);
  const done = new Set<number>();
  for (const i of order) {
    const row = rows[i]!;
    if (rows.some((r, j) => r.end < row.begin && !done.has(j))) return;
    done.add(i);
    if (row.result === "lost" && !(lost & (1 << i))) continue;
    const allowed = used.calls < (budget.calls ?? Infinity) &&
      used.records + row.records <= (budget.records ?? Infinity) && used.recipients + row.recipients <= (budget.recipients ?? Infinity);
    if (allowed !== (row.result !== "limit")) return;
    if (allowed) { used.calls++; used.records += row.records; used.recipients += row.recipients; }
  }
  return code(used);
}

it.skipIf(!process.env.MCP_MANDATE_HISTORY_AUDIT)("matches every serial replay on the three-request grid", () => {
  const digest = createHash("sha256");
  let cases = 0, passes = 0, incomplete = 0, ambiguous = 0, assignments = 0, distinct = 0;
  const results = ["applied", "limit", "lost"] as const;
  const vectors = [[1, 0], [0, 1], [1, 1]] as const;
  for (const time of ticks) for (const budget of caps) for (let cost = 0; cost < 27; cost++) {
    const rows = [0, 1, 2].map(i => {
      const [r, t] = vectors[Math.floor(cost / 3 ** i) % 3]!;
      return sample(time[2 * i]!, time[2 * i + 1]!, "lost", r, t);
    });
    const endings = new Map<number, MandateUse>();
    for (let i = 0; i < 8; i++) {
      const end = totals(rows, i);
      endings.set(code(end), end);
    }
    for (let observations = 0; observations < 27; observations++) {
      let lost = 0;
      for (const [i, row] of rows.entries()) {
        row.result = results[Math.floor(observations / 3 ** i) % 3]!;
        if (row.result === "lost") lost |= 1 << i;
      }
      const witness = new Map<number, Set<number>>();
      for (let mask = 0; mask < 8; mask++) if ((mask & lost) === mask) for (const order of orders) {
        const id = replay(rows, budget, mask, order);
        if (id === undefined) continue;
        if (!witness.has(id)) witness.set(id, new Set());
        witness.get(id)!.add(mask);
      }
      distinct += witness.size;
      for (const [id, after] of endings) {
        cases++;
        const actual = verifyMcpMandateHistory(history(rows, after, budget));
        const choices = [...(witness.get(id) ?? [])];
        const expected = choices.length ? lost ? "incomplete" : "consistent" : "inconsistent";
        if (actual.status !== expected || actual.assignments !== choices.length || actual.ok !== (expected === "consistent")) {
          throw Error(JSON.stringify({ rows, budget, after, actual, expected, choices }));
        }
        assignments += choices.length;
        if (actual.ok) passes++;
        if (actual.status === "incomplete") incomplete++;
        if (choices.length > 1) ambiguous++;
        let always = 0, never = 0;
        if (choices.length) {
          always = pop(choices.reduce((a, v) => a & v, lost));
          never = pop(lost & ~choices.reduce((a, v) => a | v, 0));
          if (!("uncertain" in actual) || always !== actual.alwaysSpent || never !== actual.neverSpent ||
              actual.uncertain !== pop(lost) - always - never) throw Error("Incorrect reconciliation");
        }
        digest.update(Uint8Array.of(choices.length, always, never, Number(actual.ok)));
      }
    }
  }
  expect(ticks).toHaveLength(15);
  expect(passes + incomplete).toBe(distinct);
  console.log("MCP_MANDATE_HISTORY", JSON.stringify({
    cases, passes, incomplete, ambiguous, assignments, distinct, digest: digest.digest("hex"),
  }));
}, 120_000);

it("checks only an independently pinned canonical local capture and emits no inputs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mandate-history-"));
  let requests = 0;
  const digest = (body: string) => "sha256:" + createHash("sha256").update(body).digest("hex");
  const valid = canonicalJson(known);
  async function invoke(body: string, pin = digest(body), kind = "regular") {
    const file = join(dir, crypto.randomUUID());
    await writeFile(file, body, { mode: 0o600 });
    const path = kind === "symbolic" ? file + ".link" : file;
    if (kind === "symbolic") await symlink(file, path);
    if (kind === "multiple") await link(file, file + ".other");
    const out: string[] = [];
    const exit = await runCli(["--check-mcp-mandate-history", path, "--expect", pin], {
      out: v => out.push(v), err: v => out.push(v),
      fetch: async () => { requests++; throw Error(); },
    });
    expect(out.join("")).not.toContain(dir);
    expect(out.join("")).not.toContain("private");
    return { exit, out };
  }
  try {
    const run = await invoke(valid);
    expect(run.exit).toBe(0);
    expect(JSON.parse(run.out[0]!)).toEqual(verifyMcpMandateHistory(known));
    expect((await invoke(valid, digest("wrong"))).exit).toBe(1);
    expect((await invoke(canonicalJson(history([sample(0, 1, "lost")])))).exit).toBe(1);
    expect((await invoke(canonicalJson(history([sample(0, 1, "limit")], use(0))))).exit).toBe(1);
    for (const body of [valid + "\n", "{}", valid.replace('"calls":1', '"calls":0,"calls":1'), valid.replace('"end":1', '"end":1.0'),
      valid.replace('"applied"', '"private"'), "\ufeff" + valid, "x".repeat(8 * 1024 * 1024 + 1)]) {
      expect((await invoke(body)).exit).toBe(2);
    }
    for (const name of ["symbolic", "multiple"]) expect((await invoke(valid, digest(valid), name)).exit).toBe(2);
    expect(requests).toBe(0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
