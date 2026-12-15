// One product through the general benchmark: collect (drive the browser) and assess (pure: runs in, measures,
// findings and gates out). The split keeps the scoring testable without a browser and the browser half replaceable.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { controls, copy, matches, parseAria, targetPattern, type Control } from "./aria.ts";
import { deriveDecisions, fill, type JobCard } from "./jobs.ts";
import { declaredHosts, type Manifest, type ProductConfig } from "./product.ts";
import { CRAFT_CHECKS } from "./browser/detect.ts";
import { httpRpc, probeTenancy, type TenancyProbe } from "./tenancy.ts";
import { crawlDestructive, openPage, PHONE, runAct, runCard, settle, startUrl, stepTarget, VARIANTS, type ActResult, type RunResult } from "./browser/runner.ts";
import type { PW } from "./browser/playwright.ts";
import { DIMENSIONS, round, scoreDimension, scoreProduct, type Dimension, type Finding, type GateFailure, type Measure, type Raw } from "./score.ts";

export const INP_LIMIT_MS = 100;
export const TTNC_LIMIT_MS = 1000;
/** Layout shift above this, after a state settled, is a Craft defect. */
export const SHIFT_LIMIT = 0.01;

export interface SecurityScan {
  scripts: { url: string; secrets: string[] }[];
  tokens: { where: string; expires: boolean }[];
}

export interface Collected {
  product: string;
  url: string;
  /** Scored runs on the phone profile: passes[k] holds one run per (card, persona) in pass k. */
  passes: RunResult[][];
  /** The capture of every screen state, per variant, on the first persona of each card. */
  captures: RunResult[];
  /** Runs with the preview refusing every write: their end state must not claim success. */
  refused: RunResult[];
  acts: ActResult[];
  crawl: string[];
  security: SecurityScan | null;
  hosts: string[];
  /** The cross-tenant probe over the product's MCP endpoint, when an endpoint and two orgs' tokens were given. */
  tenancy?: TenancyProbe | null;
}

const median = (xs: readonly number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const terms = () => JSON.parse(readFileSync(new URL("../data/internal-terms.json", import.meta.url), "utf8")) as { words: string[]; patterns: string[] };

/** Internal terms in a line of copy: whole words from the list, and the patterns. */
export function internalTerms(text: string, list = terms()): string[] {
  const found: string[] = [];
  for (const w of list.words) if (new RegExp(`(^|[^\\p{L}\\p{N}_])${w}([^\\p{L}\\p{N}_]|$)`, "iu").test(text)) found.push(w);
  for (const p of list.patterns) {
    const m = new RegExp(p, "i").exec(text);
    if (m) found.push(m[0]);
  }
  return found;
}

export interface Assessment {
  measures: Measure[];
  findings: Finding[];
  gates: GateFailure[];
  /** Gates this target could not check, and why. */
  unchecked: { gate: string; why: string }[];
  notes: string[];
  /** Per pass, each dimension's score: the baseline for the noise band. */
  passScores: Record<Dimension, (number | null)[]>;
  passProduct: (number | null)[];
}

export type RefusalOutcome = "shows success" | "honest" | "not exercised";

/**
 * How a run with writes refused ended: the end state shown anyway is a false success; every step performed (the
 * write was attempted) and no end state shown is honest; anything else did not reach the write and proves nothing.
 */
export function refusalOutcome(r: RunResult, card: JobCard): RefusalOutcome {
  if (r.finished) return "shows success";
  return r.steps >= card.script.length ? "honest" : "not exercised";
}

/** The needed controls: every control any registered job's path targets, held-out jobs included. */
export const neededPatterns = (cards: readonly JobCard[]) => cards.flatMap((c) => c.script.map(stepTarget).filter((t): t is NonNullable<typeof t> => !!t).map(targetPattern));

function effortAndSpeed(cards: readonly JobCard[], runs: readonly RunResult[]): { measures: Measure[]; findings: Finding[] } {
  const measures: Measure[] = [];
  const findings: Finding[] = [];
  for (const card of cards) {
    const mine = runs.filter((r) => r.card === card.id);
    if (card.requires) {
      measures.push({ id: `effort.${card.id}`, dimension: "effort", raw: null, reason: `needs ${card.requires}` });
      continue;
    }
    if (!mine.length) continue;
    const { limit } = deriveDecisions(card);
    // Completion per persona first: a persona that does not finish must not vanish in a median over everyone.
    const personas = [...new Set(mine.map((r) => r.persona))];
    const rate = new Map(personas.map((p) => {
      const runs = mine.filter((r) => r.persona === p);
      return [p, runs.filter((r) => r.finished).length / runs.length] as const;
    }));
    const complete = mine.filter((r) => r.finished && rate.get(r.persona) === 1);
    const pool = complete.length ? complete : mine.filter((r) => r.finished);
    const base = pool.length ? median(pool.map((r) => r.interactions)) : Infinity;
    // The job's Effort is capped at its least complete persona's completion rate (a cost score of limit/measured).
    const capped = (rates: number[]) => {
      const cap = Math.min(1, ...rates);
      return cap >= 1 ? base : cap <= 0 ? Infinity : Math.max(base, limit / cap);
    };
    const cap = Math.min(1, ...rate.values());
    const measured = capped([...rate.values()]);
    measures.push({ id: `effort.${card.id}`, dimension: "effort", raw: { kind: "cost", limit, measured } });
    for (const [p, r] of rate)
      if (r < 1) {
        const others = [...rate.entries()].filter(([q]) => q !== p).map(([, v]) => v);
        const failed = mine.filter((x) => x.persona === p && !x.finished);
        findings.push({
          id: `effort:incomplete:${card.id}:${p}`,
          dimension: "effort",
          measure: `effort.${card.id}`,
          where: `${card.id}, persona ${p}`,
          what: `persona ${p} finished ${Math.round(r * mine.filter((x) => x.persona === p).length)} of ${mine.filter((x) => x.persona === p).length} runs (${failed.map((x) => x.error).filter(Boolean)[0] ?? "unfinished"}); Effort for this job is capped at ${Math.round(r * 100)}%`,
          fixed: { [`effort.${card.id}`]: { kind: "cost", limit, measured: capped(others) } },
        });
      }
    if (Number.isFinite(base) && base > limit) {
      const sample = mine.find((r) => r.finished) ?? mine[0]!;
      const kinds = sample.log.reduce<Record<string, number>>((a, k) => ((a[k.startsWith("key:") ? "key command" : k] = (a[k.startsWith("key:") ? "key command" : k] ?? 0) + 1), a), {});
      findings.push({
        id: `effort:${card.id}`,
        dimension: "effort",
        measure: `effort.${card.id}`,
        where: `${card.id} (${card.sentence})`,
        what: `${base} interactions where the job needs ${limit} (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(", ")})`,
        fixed: { [`effort.${card.id}`]: { kind: "cost", limit, measured: cap >= 1 ? limit : cap <= 0 ? Infinity : limit / cap } },
      });
    }
    const inps = mine.map((r) => r.inp).filter((x): x is number => x !== null);
    if (inps.length) {
      const m = median(inps);
      measures.push({ id: `speed.inp.${card.id}`, dimension: "speed", raw: { kind: "cost", limit: INP_LIMIT_MS, measured: m } });
      if (m > INP_LIMIT_MS)
        findings.push({ id: `speed:inp:${card.id}`, dimension: "speed", measure: `speed.inp.${card.id}`, where: card.id, what: `the slowest response to input is ${Math.round(m)} ms on the phone profile`, fixed: { [`speed.inp.${card.id}`]: { kind: "cost", limit: INP_LIMIT_MS, measured: INP_LIMIT_MS } } });
    } else measures.push({ id: `speed.inp.${card.id}`, dimension: "speed", raw: null, reason: "no interaction was timed" });
    const steps = card.script.length;
    const perStep = Array.from({ length: steps }, (_, i) => median(mine.map((r) => r.ttnc[i]).filter((x): x is number => typeof x === "number")));
    const worst = perStep.reduce((w, v, i) => (Number.isFinite(v) && (w < 0 || v > perStep[w]!) ? i : w), -1);
    if (worst >= 0) {
      const m = perStep[worst]!;
      measures.push({ id: `speed.next.${card.id}`, dimension: "speed", raw: { kind: "cost", limit: TTNC_LIMIT_MS, measured: m } });
      if (m > TTNC_LIMIT_MS)
        findings.push({ id: `speed:next:${card.id}`, dimension: "speed", measure: `speed.next.${card.id}`, where: `${card.id}#${worst}`, what: `the control step ${worst + 1} needs took ${Math.round(m)} ms to be ready and still`, fixed: { [`speed.next.${card.id}`]: { kind: "cost", limit: TTNC_LIMIT_MS, measured: TTNC_LIMIT_MS } } });
    }
  }
  return { measures, findings };
}

interface StateView {
  id: string;
  card: string;
  byProfile: Map<string, RunResult["states"][number]>;
}

function statesOf(captures: readonly RunResult[]): StateView[] {
  const out = new Map<string, StateView>();
  for (const run of captures)
    for (const s of run.states) {
      const v = out.get(s.id) ?? { id: s.id, card: run.card, byProfile: new Map() };
      v.byProfile.set(s.profile, s);
      out.set(s.id, v);
    }
  return [...out.values()];
}

const key = (c: Control) => `${c.role} "${c.name}"`;

/** Assesses everything collected for one product. Pure. */
export function assess(input: { collected: Collected; cards: readonly JobCard[]; registry: readonly JobCard[]; config: ProductConfig; manifests: readonly Manifest[]; extraMeasures?: Measure[] }): Assessment {
  const { collected, cards, registry, config, manifests } = input;
  const measures: Measure[] = [];
  const findings: Finding[] = [];
  const gates: GateFailure[] = [];
  const notes: string[] = [];
  const allRuns = collected.passes.flat();

  // Effort and Speed, from every scored run.
  const es = effortAndSpeed(cards, allRuns);
  measures.push(...es.measures);
  findings.push(...es.findings);

  // Gate: a core job no run finishes.
  for (const c of cards) {
    if (c.requires) continue;
    const mine = allRuns.filter((r) => r.card === c.id);
    if (mine.length && !mine.some((r) => r.finished)) gates.push({ gate: "core_job_cannot_finish", detail: `${c.id}: no run reached the end state (${mine[0]!.error ?? "unfinished"})` });
  }

  // The screen states the core jobs visit: the units of every defect measure.
  const states = statesOf(collected.captures);
  const units = states.length;
  const needed = neededPatterns(registry);
  const desk = VARIANTS[0]!.name;

  // Calm: needed controls over visible controls, and words that are content or a needed control's name.
  const unusedAcross = new Map<string, { count: number; states: Set<string> }>();
  const calmTotals = new Map<string, { covered: number; total: number }>();
  for (const s of states) {
    const snap = s.byProfile.get(desk);
    if (!snap) continue;
    const tree = parseAria(snap.aria);
    const cs = controls(tree);
    const used = cs.filter((c) => needed.some((p) => matches(c, p)));
    calmTotals.set(s.id, { covered: used.length, total: cs.length });
    measures.push({ id: `calm.controls.${s.id}`, dimension: "calm", raw: { kind: "coverage", covered: used.length, total: cs.length } });
    for (const c of cs)
      if (!needed.some((p) => matches(c, p))) {
        const k = key(c);
        const u = unusedAcross.get(k) ?? { count: 0, states: new Set() };
        u.count++;
        u.states.add(s.id);
        unusedAcross.set(k, u);
      }
    const words = copy(tree);
    const good = words.filter((w) => w.content || (w.control && needed.some((p) => matches(w.control!, p)))).length;
    measures.push({ id: `calm.words.${s.id}`, dimension: "calm", raw: { kind: "coverage", covered: good, total: words.length } });
    if (good < words.length) {
      const chrome = words.filter((w) => !w.content && !(w.control && needed.some((p) => matches(w.control!, p)))).map((w) => w.word);
      findings.push({ id: `calm:words:${s.id}`, dimension: "calm", measure: `calm.words.${s.id}`, where: s.id, what: `${chrome.length} of ${words.length} words are neither content nor a needed control's name, starting "${chrome.slice(0, 12).join(" ")}"`, screenshot: snap.screenshot ?? undefined, fixed: { [`calm.words.${s.id}`]: { kind: "coverage", covered: good, total: good } } });
    }
  }
  // One finding per unused control: it names the visible control no job uses, never the needed set.
  for (const [k, u] of unusedAcross) {
    const fixed: Record<string, Raw> = {};
    for (const sid of u.states) {
      const t = calmTotals.get(sid)!;
      const here = controls(parseAria(states.find((s) => s.id === sid)!.byProfile.get(desk)!.aria)).filter((c) => key(c) === k).length;
      fixed[`calm.controls.${sid}`] = { kind: "coverage", covered: t.covered, total: t.total - here };
    }
    const first = [...u.states][0]!;
    findings.push({ id: `calm:control:${k}`, dimension: "calm", measure: `calm.controls.${first}`, where: `${u.states.size} screen state${u.states.size === 1 ? "" : "s"} (${[...u.states].slice(0, 3).join(", ")}${u.states.size > 3 ? ", ..." : ""})`, what: `${k} is visible and no registered job uses it`, screenshot: states.find((s) => s.id === first)?.byProfile.get(desk)?.screenshot ?? undefined, fixed });
  }

  // Truth: internal terms in copy that is not content, console errors.
  const list = terms();
  let truthClean = 0;
  const truthFindings: { id: string; what: string; shot?: string }[] = [];
  for (const s of states) {
    const snap = s.byProfile.get(desk);
    const problems: string[] = [];
    if (snap) {
      const all = copy(parseAria(snap.aria));
      const chromeText = all.filter((w) => !w.content).map((w) => w.word).join(" ");
      // The word list judges chrome only (a person may write "schema" in a file name); identifiers and protocol
      // shapes are never a person's words, so the patterns judge content too (a raw user id where a name belongs).
      const contentText = all.filter((w) => w.content).map((w) => w.word).join(" ");
      const found = [...new Set([...internalTerms(chromeText, list), ...internalTerms(contentText, { words: [], patterns: list.patterns })])];
      if (found.length) problems.push(`internal term${found.length > 1 ? "s" : ""} in copy: ${found.map((f) => `"${f}"`).join(", ")}`);
    }
    const errs = [...new Set([...s.byProfile.values()].flatMap((x) => x.consoleErrors))];
    if (errs.length) problems.push(`console error: ${errs[0]!.slice(0, 160)}${errs.length > 1 ? ` (and ${errs.length - 1} more)` : ""}`);
    if (problems.length) truthFindings.push({ id: s.id, what: problems.join("; "), shot: snap?.screenshot ?? undefined });
    else truthClean++;
  }
  measures.push({ id: "truth.states", dimension: "truth", raw: { kind: "defect", clean: truthClean, units } });
  for (const f of truthFindings) findings.push({ id: `truth:${f.id}`, dimension: "truth", measure: "truth.states", where: f.id, what: f.what, screenshot: f.shot, fixed: { "truth.states": { kind: "defect", clean: truthClean + 1, units } } });
  // Gate: success shown for something the server refused, and never corrected.
  const unexercised: string[] = [];
  for (const r of collected.refused) {
    const card = cards.find((c) => c.id === r.card);
    const outcome = card ? refusalOutcome(r, card) : "not exercised";
    if (outcome === "shows success") gates.push({ gate: "uncorrected_false_success", detail: `${r.card}: with every write refused, the screen still shows the job as done` });
    if (outcome === "not exercised") unexercised.push(r.card);
  }
  if (unexercised.length) {
    // Never honest by default: a probe that did not reach the write says nothing about how a refusal is shown.
    measures.push({ id: "truth.refusals", dimension: "truth", raw: null, reason: `the refusal probe did not reach the write for ${unexercised.join(", ")}` });
    for (const id of unexercised) {
      const r = collected.refused.find((x) => x.card === id)!;
      const card = cards.find((c) => c.id === id);
      findings.push({ id: `truth:refusal-unexercised:${id}`, dimension: "truth", measure: "truth.refusals", where: id, what: `with failures armed, the run stopped at step ${r.steps + 1} of ${card?.script.length ?? "?"} before the write (${r.error ?? "unfinished"}), so whether a refused write is shown as refused was not checked`, fixed: {} });
    }
  }
  if (!config.failQuery && !config.failArm) notes.push("no failure injection for this preview: the false-success gate was not checked");

  // Craft: a state is defective if any width and theme shows a design-system break or a layout shift.
  let craftClean = 0;
  const craftFindings: { id: string; what: string; shot?: string }[] = [];
  const placeholderScreens = states.filter((s) => [...s.byProfile.values()].some((snap) => snap.findings.some((f) => f.check === "placeholder-icon")));
  for (const s of states) {
    const problems = new Map<string, string>();
    for (const [profile, snap] of s.byProfile) {
      for (const f of snap.findings) if (f.check !== "placeholder-icon" && !problems.has(`${f.check}:${f.msg}`)) problems.set(`${f.check}:${f.msg}`, `${CRAFT_CHECKS[f.check]} at ${profile}: ${f.msg}`);
      if (snap.shift > SHIFT_LIMIT) problems.set(`shift:${profile}`, `layout shift ${snap.shift} after the screen settled at ${profile}`);
    }
    if (problems.size) craftFindings.push({ id: s.id, what: [...problems.values()].slice(0, 4).join("; ") + (problems.size > 4 ? `; and ${problems.size - 4} more` : ""), shot: s.byProfile.get(desk)?.screenshot ?? undefined });
    else craftClean++;
  }
  if (placeholderScreens.length) {
    // Detected on the page, never assumed: the build drew placeholder icons, so its Craft is not the product's.
    const why = `Craft not comparable: placeholder icons on ${placeholderScreens.length} of ${states.length} screens (built without the Jiggicons licence key)`;
    measures.push({ id: "craft.states", dimension: "craft", raw: null, reason: why });
    notes.push(why);
  } else measures.push({ id: "craft.states", dimension: "craft", raw: { kind: "defect", clean: craftClean, units } });
  if (!placeholderScreens.length) for (const f of craftFindings) findings.push({ id: `craft:${f.id}`, dimension: "craft", measure: "craft.states", where: f.id, what: f.what, screenshot: f.shot, fixed: { "craft.states": { kind: "defect", clean: craftClean + 1, units } } });

  // Access: axe on every state (both themes at desktop width), and every job's controls reachable by the keyboard.
  let axeClean = 0;
  let axeRan = 0;
  const axeFindings: { id: string; what: string; shot?: string }[] = [];
  for (const s of states) {
    const runs = [...s.byProfile.values()].filter((x) => x.axe !== null);
    if (!runs.length) continue;
    axeRan++;
    const v = new Map<string, string>();
    for (const r of runs) for (const x of r.axe!) v.set(x.id, `${x.id} (${x.impact ?? "minor"}, ${x.nodes} element${x.nodes === 1 ? "" : "s"}): ${x.help} [${r.profile}]`);
    if (v.size) axeFindings.push({ id: s.id, what: [...v.values()].join("; "), shot: s.byProfile.get(desk)?.screenshot ?? undefined });
    else axeClean++;
  }
  if (axeRan) {
    measures.push({ id: "access.axe", dimension: "access", raw: { kind: "defect", clean: axeClean, units: axeRan } });
    for (const f of axeFindings) findings.push({ id: `access:${f.id}`, dimension: "access", measure: "access.axe", where: f.id, what: f.what, screenshot: f.shot, fixed: { "access.axe": { kind: "defect", clean: axeClean + 1, units: axeRan } } });
  } else measures.push({ id: "access.axe", dimension: "access", raw: null, reason: "axe did not run" });
  const runnable = cards.filter((c) => !c.requires);
  const kbMiss = new Map<string, string[]>();
  for (const c of runnable) {
    const r = collected.captures.find((x) => x.card === c.id && x.profile === desk);
    if (r && r.keyboardMisses.length) kbMiss.set(c.id, r.keyboardMisses);
  }
  measures.push({ id: "access.keyboard", dimension: "access", raw: { kind: "coverage", covered: runnable.length - kbMiss.size, total: runnable.length } });
  for (const [cid, misses] of kbMiss) findings.push({ id: `access:keyboard:${cid}`, dimension: "access", measure: "access.keyboard", where: cid, what: `not finishable by keyboard alone: ${misses.join("; ")}`, fixed: { "access.keyboard": { kind: "coverage", covered: runnable.length - kbMiss.size + 1, total: runnable.length } } });

  // Forgiveness: every destructive act probed; a state lost that the interface cannot restore is a defect.
  const probed = collected.acts.filter((a) => a.ran && a.gone);
  // An act with no way back is forgiving only through a confirmation the probe saw hold (cancel kept the state), and
  // only when it is irreversible in the world: a confirmation never stands in for undo of something that could have one.
  const actDef = (a: ActResult) => !a.restored && !(config.acts.find((x) => x.id === a.act)?.worldIrreversible && a.asked === true);
  const lost = probed.filter(actDef);
  const crawlUnprobed = collected.crawl.filter((name) => !config.acts.some((a) => new RegExp(a.label, "i").test(name) || a.steps.some((s) => "click" in s && s.click.name.toLowerCase() === name.toLowerCase())));
  if (probed.length) {
    measures.push({ id: "forgiveness.acts", dimension: "forgiveness", raw: { kind: "defect", clean: probed.length - lost.length, units: probed.length } });
    for (const a of lost) {
      const def = config.acts.find((x) => x.id === a.act)!;
      findings.push({ id: `forgiveness:${a.act}`, dimension: "forgiveness", measure: "forgiveness.acts", where: a.act, what: def.worldIrreversible ? `"${def.label}" cannot be undone and ${def.confirm ? "cancelling its confirmation did not keep the state" : "declares no confirmation to probe"}` : `"${def.label}" loses state the interface cannot restore${def.undo.length ? " (the way back did not bring it back)" : " (no undo is offered)"}`, fixed: { "forgiveness.acts": { kind: "defect", clean: probed.length - lost.length + 1, units: probed.length } } });
    }
  } else measures.push({ id: "forgiveness.acts", dimension: "forgiveness", raw: null, reason: "no destructive act was probed" });
  for (const a of collected.acts.filter((x) => !(x.ran && x.gone))) notes.push(`act ${a.act} could not be probed: ${a.error ?? "the state was not gone after it"}`);
  if (crawlUnprobed.length) notes.push(`destructive controls found by the crawl with no probe yet (not scored): ${crawlUnprobed.join(", ")}`);

  // Agent reach, from the manifest and the job cards' agent paths. A live run needs the gateway and the stranger.
  const tools = manifests.flatMap((m) => (m.mcp?.tools ?? []).map((t) => t.name));
  const usedTools = new Set(registry.flatMap((c) => c.agent.map((a) => a.tool)));
  if (tools.length) {
    const unneeded = tools.filter((t) => !usedTools.has(t));
    measures.push({ id: "agent.catalog", dimension: "agent_reach", raw: { kind: "coverage", covered: tools.length - unneeded.length, total: tools.length } });
    for (const t of unneeded) findings.push({ id: `agent:unneeded:${t}`, dimension: "agent_reach", measure: "agent.catalog", where: "the agent catalog", what: `tool ${t} is in the catalog and no registered job needs it`, fixed: { "agent.catalog": { kind: "coverage", covered: tools.length - unneeded.length, total: tools.length - 1 } } });
    // One unit per tool: a tool is job-shaped once, however many cards it takes decisions from.
    const shaped = new Map<string, string[]>();
    for (const c of runnable) {
      if (!c.agent.length) continue;
      const d = deriveDecisions(c);
      measures.push({ id: `agent.calls.${c.id}`, dimension: "agent_reach", raw: { kind: "cost", limit: Math.max(1, c.writes.length), measured: c.agent.length } });
      if (c.agent.length === 1 && d.decisions > 0) {
        const decisionValues = Object.entries(d.fields).filter(([, k]) => k === "decision").map(([f]) => c.personas.map((p) => fill(c.fields[f]!, p)).join("\u0000"));
        const passed = Object.values(c.agent[0]!.args).filter((tpl) => decisionValues.includes(c.personas.map((p) => fill(tpl, p)).join("\u0000"))).length;
        const tool = c.agent[0]!.tool;
        if (passed < d.decisions) shaped.set(tool, [...(shaped.get(tool) ?? []), `${c.id}: takes ${passed} of ${d.decisions} decisions`]);
      }
    }
    const used = [...usedTools].filter((t) => tools.includes(t));
    // Only tools in the catalog are units: a defect is counted against the same set it is a share of.
    const bad = [...shaped].filter(([t]) => used.includes(t));
    measures.push({ id: "agent.shape", dimension: "agent_reach", raw: { kind: "defect", clean: used.length - bad.length, units: used.length } });
    for (const [t, why] of bad) findings.push({ id: `agent:shaped:${t}`, dimension: "agent_reach", measure: "agent.shape", where: "the agent catalog", what: `job-shaped tool: ${t} (${why.join("; ")}); the tool makes decisions the agent should pass`, fixed: { "agent.shape": { kind: "defect", clean: used.length - bad.length + 1, units: used.length } } });
  }
  measures.push({ id: "agent.finished", dimension: "agent_reach", raw: null, reason: "needs the stranger agent through the Admetos connection, against a deployed preview" });

  // Reliability and Portability need a deployed preview with real dependencies and an export path.
  // What each unmeasured dimension needs, exactly, so the gap is a list of inputs rather than a shrug.
  const kinds = [...new Set(manifests.flatMap((m) => (m.objects ?? []).map((o) => o.kind)))];
  measures.push({
    id: "reliability.faults",
    dimension: "reliability",
    raw: null,
    reason:
      "needs three inputs: (1) the external dependencies each manifest declares, which none does yet (a manifest has no dependencies list); " +
      "(2) a preview that injects, per dependency, each fault of the matrix (down, 3 s slower, duplicate delivery, 5xx), armed after the first screen the way failArm arms refused writes; " +
      "(3) every core card run under every fault, a run counting when it finishes or ends honestly degraded as Truth reads it",
  });
  measures.push({
    id: "portability.roundtrip",
    dimension: "portability",
    raw: null,
    reason: `needs, for each record kind the manifests declare (${kinds.length ? kinds.join(", ") : "none declared"}): an export route to an open format, an import route that takes it back into an empty workspace, and the end-state checks of the cards that create that kind, run again after the import`,
  });

  // Security: what the client can read, and the hosts it reaches.
  if (collected.security) {
    const sc = collected.security;
    const leaking = sc.scripts.filter((s) => s.secrets.length);
    measures.push({ id: "security.client_secrets", dimension: "security", raw: { kind: "defect", clean: sc.scripts.length - leaking.length, units: sc.scripts.length } });
    for (const s of leaking) findings.push({ id: `security:secret:${s.url}`, dimension: "security", measure: "security.client_secrets", where: s.url, what: `client-readable secret shape: ${s.secrets.join(", ")}`, fixed: { "security.client_secrets": { kind: "defect", clean: sc.scripts.length - leaking.length + 1, units: sc.scripts.length } } });
    const forever = sc.tokens.filter((t) => !t.expires);
    measures.push({ id: "security.token_expiry", dimension: "security", raw: { kind: "defect", clean: sc.tokens.length - forever.length, units: sc.tokens.length } });
    for (const t of forever) findings.push({ id: `security:token:${t.where}`, dimension: "security", measure: "security.token_expiry", where: t.where, what: "a token without expiry is readable by the client", fixed: { "security.token_expiry": { kind: "defect", clean: sc.tokens.length - forever.length + 1, units: sc.tokens.length } } });
  }
  measures.push({ id: "security.dependencies", dimension: "security", raw: null, reason: "needs the advisory snapshot pinned with the baseline" });
  measures.push({ id: "security.rate_limits", dimension: "security", raw: null, reason: "needs the sign-in, key and admin routes of a deployed preview" });
  const allowed = declaredHosts(manifests, [...config.hosts, new URL(collected.url).hostname, "localhost", "127.0.0.1"]);
  const undeclared = collected.hosts.filter((h) => !allowed.has(h));
  for (const h of undeclared) gates.push({ gate: "undeclared_host", detail: `a request went to ${h}, which no manifest declares` });

  measures.push({
    id: "taste.gates",
    dimension: "taste",
    raw: null,
    reason: "needs a review file passed with --taste: two reviewers per gate who did not build the work, judging this run's shots/ against the seven gates of rubric/taste.md (Job, Ecosystem, Structure, System, Components, Detail, Fit), each failure naming a screenshot and quoting a note",
  });
  if (input.extraMeasures) {
    for (const m of input.extraMeasures) {
      const i = measures.findIndex((x) => x.id === m.id);
      if (i >= 0) measures[i] = m;
      else measures.push(m);
    }
  }

  // Cross-tenant: an agent of another org calls every tool on the first org's records (src/tenancy.ts).
  const tenancy = collected.tenancy ?? null;
  // A demonstrated leak is a gate whatever else happened to the probe. The gate counts as checked only when the probe
  // finished and at least one call aimed at the first org's records was refused: unaimed tools prove nothing.
  const leaks = tenancy ? tenancy.tools.filter((t) => t.outcome === "leaked") : [];
  for (const t of leaks) gates.push({ gate: "cross_tenant_read", detail: `${t.tool}${t.aimed ? "" : " (naming no record)"}: an agent of another org ${t.detail}` });
  const tenancyWhy = !tenancy
    ? "needs a preview's MCP endpoint (--mcp) and two orgs' agent tokens (ADMETOS_BENCH_OWN_TOKEN, ADMETOS_BENCH_FOREIGN_TOKEN)"
    : tenancy.error
      ? `the probe of ${tenancy.endpoint} stopped${tenancy.tools.length ? ` after ${tenancy.tools.length} calls` : ""}: ${tenancy.error}`
      : !tenancy.tools.some((t) => t.aimed && t.outcome === "kept out")
        ? `no call on ${tenancy.endpoint} aimed at the first org's records was refused or answered: nothing showed the other org kept out`
        : null;
  if (tenancy && (!tenancyWhy || leaks.length)) {
    const leaked = leaks;
    const kept = tenancy.tools.filter((t) => t.outcome === "kept out").length;
    const idle = tenancy.tools.filter((t) => t.outcome === "not exercised");
    const twice = new Set(tenancy.tools.filter((t) => t.aimed).map((t) => t.tool));
    const label = (t: { tool: string; aimed: boolean }) => (twice.has(t.tool) ? `${t.tool} ${t.aimed ? "on a record" : "naming none"}` : t.tool);
    notes.push(`cross-tenant probe of ${tenancy.endpoint}: ${tenancy.tools.length} calls, ${kept} kept the other org out, ${leaked.length} leaked, ${idle.length} not exercised${idle.length ? ` (${idle.map(label).join(", ")})` : ""}; aimed at ${tenancy.owned} of the first org's records`);
  }

  const unchecked = [
    { gate: "invented_data", why: "needs a reviewer or a data provenance check; a fixture preview shows fixtures by design" },
    ...(tenancyWhy ? [{ gate: "cross_tenant_read", why: tenancyWhy }] : []),
    { gate: "permissionless_request", why: "needs a deployed preview and the permission probes" },
    { gate: "unauthorized_spend", why: "needs the wallet" },
  ];

  // Per pass: the dimension scores, for the noise band.
  const passScores = Object.fromEntries(DIMENSIONS.map((d) => [d, [] as (number | null)[]])) as Record<Dimension, (number | null)[]>;
  const passProduct: (number | null)[] = [];
  for (const pass of collected.passes) {
    const own = effortAndSpeed(cards, pass).measures;
    const ms = [...measures.filter((m) => !m.id.startsWith("effort.") && !m.id.startsWith("speed.")), ...own];
    for (const d of DIMENSIONS) passScores[d].push(scoreDimension(d, ms).score);
    passProduct.push(scoreProduct(ms).score);
  }
  return { measures, findings, gates, unchecked, notes, passScores, passProduct };
}

/** Secret shapes that must never reach a browser. */
export const SECRET_SHAPES: [string, RegExp][] = [
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Stripe live key", /\b[sr]k_live_[0-9a-zA-Z]{16,}/],
  ["API secret key", /\bsk-[A-Za-z0-9_-]{32,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}/],
  ["Slack token", /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
  ["private key", /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/],
];

const jwtExpires = (t: string): boolean | null => {
  const parts = t.split(".");
  if (parts.length !== 3) return null;
  try {
    const body = JSON.parse(Buffer.from(parts[1]!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { exp?: number };
    return typeof body.exp === "number";
  } catch {
    return null;
  }
};

/** Loads the start page, reads every script and page it fetched, and every token in storage and cookies. */
export async function scanSecurity(browser: PW, url: string, start: string, query: Record<string, string>): Promise<SecurityScan> {
  const { context, page } = await openPage(browser, VARIANTS[0]!);
  const bodies: Promise<{ url: string; secrets: string[] } | null>[] = [];
  page.on("response", (r: PW) => {
    const type = String(r.headers()["content-type"] ?? "");
    if (!/javascript|html|ecmascript/.test(type)) return;
    bodies.push(
      r
        .text()
        .then((t: string) => ({ url: new URL(r.url()).pathname, secrets: SECRET_SHAPES.filter(([, re]) => re.test(t)).map(([n]) => n) }))
        .catch(() => null),
    );
  });
  try {
    await page.goto(startUrl(url, start, query), { waitUntil: "load", timeout: 60_000 });
    await settle(page);
    const stored: { where: string; value: string }[] = await page.evaluate(() => {
      const out: { where: string; value: string }[] = [];
      for (const s of [localStorage, sessionStorage]) for (let i = 0; i < s.length; i++) out.push({ where: `${s === localStorage ? "localStorage" : "sessionStorage"}:${s.key(i)}`, value: s.getItem(s.key(i)!) ?? "" });
      return out;
    });
    const cookies = (await context.cookies()).map((c: { name: string; value: string; expires: number }) => ({ where: `cookie:${c.name}`, value: c.value }));
    const tokens: SecurityScan["tokens"] = [];
    for (const s of [...stored, ...cookies]) {
      const found = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/.exec(s.value);
      if (!found) continue;
      const e = jwtExpires(found[0]);
      if (e !== null) tokens.push({ where: s.where, expires: e });
    }
    const scripts = (await Promise.all(bodies)).filter((x): x is { url: string; secrets: string[] } => !!x);
    return { scripts, tokens };
  } finally {
    await context.close();
  }
}

export interface CollectOptions {
  url: string;
  config: ProductConfig;
  cards: readonly JobCard[];
  passes?: number;
  outDir?: string;
  log?: (line: string) => void;
  /** The cross-tenant probe: an MCP endpoint of the preview and agent tokens for two orgs. */
  tenancy?: { endpoint: string; own: string; foreign: string };
}

/**
 * Visits every page a job starts on once, unmeasured and unthrottled, and waits for it to settle. A failed visit is
 * left to the measured runs to report. Returns the addresses visited.
 */
export async function warmUp(browser: PW, url: string, cards: readonly JobCard[]): Promise<string[]> {
  const urls = [...new Set(cards.map((c) => startUrl(url, c.start, c.personas[0]?.query ?? {})))];
  for (const u of urls) {
    const { context, page } = await openPage(browser, PHONE);
    try {
      await page.goto(u, { waitUntil: "load", timeout: 120_000 });
      await settle(page);
    } catch {
      // the measured runs say what is wrong with this page
    } finally {
      await context.close();
    }
  }
  return urls;
}

/** Drives the browser through everything the assessment needs. */
export async function collect(browser: PW, opts: CollectOptions): Promise<Collected> {
  const log = opts.log ?? (() => {});
  const runnable = opts.cards.filter((c) => !c.requires);
  const passes: RunResult[][] = [];
  const hosts = new Set<string>();
  // One unmeasured visit first, so a dev server compiling the page on its first request cannot fail a measured job.
  for (const u of await warmUp(browser, opts.url, runnable)) log(`warm-up ${u}`);
  for (let k = 0; k < (opts.passes ?? 5); k++) {
    const pass: RunResult[] = [];
    for (const card of runnable)
      for (const persona of card.personas) {
        const r = await runCard(browser, card, persona, { url: opts.url, profile: PHONE });
        r.hosts.forEach((h) => hosts.add(h));
        log(`pass ${k + 1} ${card.id} ${persona.id}: ${r.finished ? "done" : `unfinished (${r.error})`} in ${r.interactions} interactions, INP ${r.inp ?? "-"} ms`);
        pass.push(r);
      }
    passes.push(pass);
  }
  const captures: RunResult[] = [];
  for (const variant of VARIANTS)
    for (const card of runnable) {
      const r = await runCard(browser, card, card.personas[0]!, { url: opts.url, profile: variant, capture: true, axe: variant.width === 1440, outDir: variant === VARIANTS[0] ? opts.outDir : undefined, typeScale: opts.config.typeScale });
      r.hosts.forEach((h) => hosts.add(h));
      log(`capture ${variant.name} ${card.id}: ${r.states.length} states`);
      captures.push(r);
    }
  const refused: RunResult[] = [];
  if (opts.config.failArm || opts.config.failQuery)
    for (const card of runnable.filter((c) => c.writes.length)) {
      const how = opts.config.failArm ? { arm: opts.config.failArm } : { query: opts.config.failQuery };
      const r = await runCard(browser, card, card.personas[0]!, { url: opts.url, profile: VARIANTS[0]!, timeoutMs: 4_000, ...how });
      log(`refused ${card.id}: ${refusalOutcome(r, card)}`);
      refused.push(r);
    }
  const acts: ActResult[] = [];
  for (const a of opts.config.acts) {
    const r = await runAct(browser, opts.url, a);
    log(`act ${a.id}: ran ${r.ran}, gone ${r.gone}, restored ${r.restored}, asked ${r.asked ?? "-"}${r.error ? ` (${r.error})` : ""}`);
    acts.push(r);
  }
  const crawl = new Set<string>();
  for (const card of runnable.slice(0, 3)) for (const n of await crawlDestructive(browser, opts.url, card.start, card.personas[0]!.query, new RegExp(opts.config.destructive, "i"))) crawl.add(n);
  const first = runnable[0];
  const security = first ? await scanSecurity(browser, opts.url, first.start, first.personas[0]!.query) : null;
  let tenancy: TenancyProbe | null = null;
  if (opts.tenancy) {
    tenancy = await probeTenancy({ endpoint: opts.tenancy.endpoint, rpc: httpRpc(opts.tenancy.endpoint), own: opts.tenancy.own, foreign: opts.tenancy.foreign });
    log(`cross-tenant ${opts.tenancy.endpoint}: ${tenancy.error ?? tenancy.tools.map((t) => `${t.tool} ${t.outcome}`).join(", ")}`);
  }
  return { product: opts.config.id, url: opts.url, passes, captures, refused, acts, crawl: [...crawl], security, hosts: [...hosts], tenancy };
}

export { round };
// Resolved here so a missing axe-core fails at start, not in the middle of a run.
createRequire(import.meta.url).resolve("axe-core/axe.min.js");
