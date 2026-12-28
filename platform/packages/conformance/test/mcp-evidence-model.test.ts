import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  assess, evaluateGroup, replaceObservation, type EvidenceView, type McpEvidencePlan,
} from "../src/mcp-evidence-policy.js";

const now = 5000;
const age = 3;
const reviewers = Array.from({ length: 6 }, (_, i) => ({ kid: "review-" + i, x: "" }));
// Isolate the policy function after signatures, key separation and plan
// validation. Two seats per requirement. Only security needs both.
const plan: McpEvidencePlan = {
  format: "admetos.mcp-evidence-plan/v1", planId: "",
  subject: { tier: "rehearsal", targetId: "", buildId: "", products: [{ app: "notes", releaseId: "" }] },
  policy: {
    maxAgeSeconds: age, maxSilenceSeconds: 2, custodian: { kid: "keeper", x: "" },
    platform: { quorum: 1, reviewers: reviewers.slice(0, 2) },
    security: { quorum: 2, reviewers: reviewers.slice(2, 4) },
    products: [{ quorum: 1, app: "notes", reviewers: reviewers.slice(4) }],
  },
};

function update(view: EvidenceView, i: number, state: number) {
  const { kid } = reviewers[i]!;
  if (state === 0) return;
  if (state === 1) {
    replaceObservation(view, kid, { decision: "support", at: now - 1 });
    replaceObservation(view, kid, { decision: "withdraw", at: now });
  } else if (state === 2) replaceObservation(view, kid, { decision: "support", at: now - age });
  else if (state === 3) replaceObservation(view, kid, { decision: "hold", at: now - age - 1 });
  else replaceObservation(view, kid, { decision: "support", at: now - age + state - 3 });
}

// Deliberately no sorting or expiry order statistic. Walk each future
// second until the first loss of coverage. H is a persistent objection.
function reference(values: number[], q: number): string {
  if (values.includes(3)) return "H";
  for (let delay = 0; delay <= age; delay++) {
    if (values.filter(n => n >= 4 + delay).length < q) return String(delay);
  }
  throw Error("No expiry");
}

function grouped(states: number[]) {
  const p = reference(states.slice(0, 2), 1);
  const s = reference(states.slice(2, 4), 2);
  const a = reference(states.slice(4), 1);
  if (p === "H" || s === "H" || a === "H") return "H";
  for (let delay = 0; delay <= 2; delay++) {
    if (delay === 2 || [p, s, a].includes(String(delay))) return String(delay);
  }
  throw Error("No checkpoint expiry");
}

function current(view: EvidenceView) {
  const result = assess(plan, view, now, now);
  if (result.ok !== (result.until !== null) || result.ok !== (result.state === "current")) throw Error("Inconsistent result");
  return result.state === "hold" ? "H" : result.state === "incomplete" ? "0" : String(result.until! - now);
}

it("matches all six-seat decisions, horizons and single-signer withdrawals", () => {
  const hash = createHash("sha256");
  let edits = 0, lost = 0, preserved = 0, shortened = 0;
  for (let n = 0; n < 7 ** 6; n++) {
    const states = reviewers.map((_, i) => Math.floor(n / (7 ** i)) % 7);
    const view: EvidenceView = new Map();
    states.forEach((state, i) => update(view, i, state));
    let row = "";
    for (let quorum = 1; quorum <= reviewers.length; quorum++) {
      const evaluation = evaluateGroup({ quorum, reviewers }, view, age, now);
      const actual = evaluation.holds ? "H" : evaluation.until === null ? "0" : String(evaluation.until - now);
      if (actual !== reference(states, quorum)) throw Error("Unexpected quorum at " + n);
      row += actual;
    }
    const before = current(view);
    if (before !== grouped(states)) throw Error("Unexpected group decision at " + n);
    row += before;
    for (let i = 0; i < states.length; i++) {
      if (states[i]! < 4) continue;
      const copy = new Map(view);
      replaceObservation(copy, reviewers[i]!.kid, { at: now, decision: "withdraw" });
      const expected = states.slice();
      expected[i] = 1;
      const after = current(copy);
      if (after !== grouped(expected)) throw Error("Unexpected withdrawal at " + n);
      if (Number(before) > 0) {
        if (after === "0") lost++;
        else {
          preserved++;
          if (Number(after) < Number(before)) shortened++;
        }
      }
      row += after;
      edits++;
    }
    hash.update(row + "\n");
  }
  expect(edits).toBe(6 * 3 * 7 ** 5);
  const coverage = { cases: 7 ** 6, single: 6 * 7 ** 6, edits, lost, preserved, shortened, digest: hash.digest("hex") };
  expect(lost).toBeGreaterThan(0);
  expect(preserved).toBeGreaterThan(shortened);
  expect(shortened).toBeGreaterThan(0);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_QUORUM_GRID " + JSON.stringify(coverage));
}, 30_000);
