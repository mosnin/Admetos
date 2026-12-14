// The report: the score and the weakest dimension, the gates, the noise bands, and every finding as a work order
// sorted by marginal gain (docs/benchmark.md, "Every finding is a work order"). It never says "passed".
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Assessment } from "./benchmark.ts";
import { bootstrapBand, type Band } from "./noise.ts";
import { DIMENSION_NAME, DIMENSIONS, round, scoreProduct, workOrders, type Dimension, type ProductScore, type WorkOrder } from "./score.ts";

export interface Report {
  product: string;
  url: string;
  at: string;
  model: { provider: string; model: string; scored: boolean };
  score: ProductScore;
  bands: Partial<Record<Dimension | "product", Band>>;
  workOrders: WorkOrder[];
  unmeasured: { measure: string; dimension: string; why: string }[];
  unchecked: { gate: string; why: string }[];
  notes: string[];
}

export function buildReport(input: { product: string; url: string; at: string; assessment: Assessment; model: Report["model"]; notes?: string[] }): Report {
  const a = input.assessment;
  const score = scoreProduct(a.measures, a.gates);
  const bands: Report["bands"] = {};
  for (const d of DIMENSIONS) {
    const xs = a.passScores[d].filter((x): x is number => x !== null);
    if (xs.length) bands[d] = bootstrapBand(xs);
  }
  const ps = a.passProduct.filter((x): x is number => x !== null);
  if (ps.length) bands.product = bootstrapBand(ps);
  return {
    product: input.product,
    url: input.url,
    at: input.at,
    model: input.model,
    score,
    bands,
    workOrders: workOrders(a.measures, a.findings),
    unmeasured: a.measures.filter((m) => !m.raw).map((m) => ({ measure: m.id, dimension: m.dimension, why: m.reason ?? "" })),
    unchecked: a.unchecked,
    notes: [
      ...a.notes,
      ...(input.notes ?? []),
      "Reality: there is no use to measure yet, so the score has not been checked against time to first value, jobs finished without help or people active after 30 days.",
    ],
  };
}

const pct = (x: number | null) => (x === null ? "not measured" : (round(x, 3)).toFixed(3));

export function markdown(r: Report): string {
  const s = r.score;
  const lines: string[] = [];
  lines.push(`# ${r.product}: Admetos benchmark`);
  lines.push("");
  lines.push(`Run ${r.at} against ${r.url}. Effort and Speed from the ${r.model.scored ? `stranger agent (${r.model.provider} ${r.model.model})` : "scripted regression path (the stranger agent did not run)"}.`);
  lines.push("");
  lines.push(`**Score ${s.status === "BLOCKED" ? "BLOCKED" : pct(s.score)}**${s.status === "BLOCKED" ? ` (${pct(s.score)} before the gates)` : ""}. Weakest dimension: **${s.weakest ? DIMENSION_NAME[s.weakest] : "none measured"}**.${s.provisional ? ` Provisional: ${s.dimensions.filter((d) => d.score !== null).length} of 12 dimensions measured.` : ""}`);
  lines.push("");
  if (s.gates.length) {
    lines.push("## Gates");
    for (const g of s.gates) lines.push(`- ${g.gate}: ${g.detail}`);
    lines.push("");
  }
  lines.push("## Dimensions");
  lines.push("");
  lines.push("| Dimension | Score | Band (95%) | Measures |");
  lines.push("|---|---|---|---|");
  for (const d of s.dimensions) {
    const b = r.bands[d.dimension];
    // A dimension whose number would mislead (Craft on placeholder icons) says so instead of "not measured".
    const odd = d.score === null ? r.unmeasured.find((u) => u.dimension === d.dimension && / not comparable: /.test(u.why)) : undefined;
    const cell = odd ? `not comparable: ${odd.why.split(" not comparable: ")[1]!.split(" (")[0]!.replace(/ on \d+ of \d+ screens$/, "")}` : pct(d.score);
    lines.push(`| ${DIMENSION_NAME[d.dimension]} | ${cell} | ${b && b.n > 1 ? `${b.lo.toFixed(3)} to ${b.hi.toFixed(3)}` : "-"} | ${d.measured} measured${d.unmeasured ? `, ${d.unmeasured} not` : ""} |`);
  }
  lines.push("");
  lines.push(`## Work orders, by marginal gain (${r.workOrders.length})`);
  lines.push("");
  lines.push("| # | Gain | Dimension | Where | Finding | Measured | Limit |");
  lines.push("|---|---|---|---|---|---|---|");
  r.workOrders.forEach((w, i) => {
    const dim = w.dimension === "ecosystem" ? "Ecosystem" : DIMENSION_NAME[w.dimension];
    lines.push(`| ${i + 1} | ${w.marginalGain.toFixed(4)} | ${dim} | ${w.where.replace(/\|/g, "/")} | ${w.what.replace(/\|/g, "/")}${w.screenshot ? ` ([shot](${w.screenshot}))` : ""} | ${w.measured} | ${w.limit} |`);
  });
  lines.push("");
  if (r.unmeasured.length) {
    lines.push("## Not measured on this target");
    for (const u of r.unmeasured) lines.push(`- ${u.measure}: ${u.why}`);
    lines.push("");
  }
  if (r.unchecked.length) {
    lines.push("## Gates not checked on this target");
    for (const u of r.unchecked) lines.push(`- ${u.gate}: ${u.why}`);
    lines.push("");
  }
  lines.push("## Notes");
  for (const n of r.notes) lines.push(`- ${n}`);
  lines.push("");
  return lines.join("\n");
}

export function writeReport(dir: string, r: Report, extra: Record<string, unknown> = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "report.json"), `${JSON.stringify({ ...r, ...extra }, null, 2)}\n`);
  writeFileSync(join(dir, "report.md"), markdown(r));
}
