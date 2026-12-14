// assess() on synthetic runs: per-persona completion in Effort, and the three outcomes of the refusal probe.
import { describe, expect, it } from "vitest";
import { assess, refusalOutcome, type Collected } from "../src/benchmark.ts";
import type { RunResult } from "../src/browser/runner.ts";
import { rawScore, scoreDimension } from "../src/score.ts";
import { buildReport, markdown } from "../src/report.ts";
import { baseCard, config } from "./fixture/notes.ts";

const run = (persona: string, finished: boolean, interactions = 5, steps = baseCard.script.length): RunResult => ({
  card: baseCard.id,
  persona,
  profile: "phone",
  finished,
  error: finished ? null : "the end-state assertion did not hold",
  interactions,
  log: [],
  inp: 20,
  ttnc: baseCard.script.map(() => 100),
  states: [],
  hosts: [],
  keyboardMisses: [],
  steps,
});

const collected = (passes: RunResult[][], refused: RunResult[] = []): Collected => ({ product: "notes", url: "http://127.0.0.1:1", passes, captures: [], refused, acts: [], crawl: [], security: null, hosts: [] });
const assessed = (c: Collected) => assess({ collected: c, cards: [baseCard], registry: [baseCard], config: { ...config, failArm: "__fixtureFail" }, manifests: [] });
const effort = (a: ReturnType<typeof assessed>) => rawScore(a.measures.find((m) => m.id === `effort.${baseCard.id}`)!.raw!);

describe("Effort, per persona", () => {
  it("a persona that never finishes caps the job at zero and is named, while the median uses only those who finished", () => {
    const passes = Array.from({ length: 5 }, () => [run("ada", true, 4), run("ben", true, 4), run("cy", false, 1)]);
    const a = assessed(collected(passes));
    expect(effort(a)).toBe(0);
    const f = a.findings.filter((x) => x.id.startsWith("effort:incomplete:"));
    expect(f.map((x) => x.id)).toEqual([`effort:incomplete:${baseCard.id}:cy`]);
    expect(f[0]!.what).toMatch(/finished 0 of 5 runs/);
    // Fixed, the job scores from the finishers' median (4 against a limit of 2), not from the failed runs' 1.
    expect(rawScore(f[0]!.fixed[`effort.${baseCard.id}`]!)).toBeCloseTo(0.5);
    expect(a.gates).toEqual([]);
    // Each pass sees the same failure.
    expect(a.passScores.effort.every((x) => x === 0)).toBe(true);
  });

  it("a persona that finishes four runs in five caps the job at 80%", () => {
    const passes = Array.from({ length: 5 }, (_, k) => [run("ada", true, 2), run("ben", true, 2), run("cy", k !== 0, 2)]);
    const a = assessed(collected(passes));
    expect(effort(a)).toBeCloseTo(0.8);
    expect(scoreDimension("effort", a.measures).score).toBeCloseTo(0.8);
  });

  it("everyone finishing scores from the median alone", () => {
    const a = assessed(collected([[run("ada", true, 2), run("ben", true, 4), run("cy", true, 4)]]));
    expect(effort(a)).toBeCloseTo(0.5);
    expect(a.findings.some((x) => x.id.startsWith("effort:incomplete:"))).toBe(false);
  });
});

describe("the refusal probe", () => {
  const passes = [[run("ada", true, 2), run("ben", true, 2), run("cy", true, 2)]];

  it("classifies a run as shows success, honest or not exercised", () => {
    expect(refusalOutcome(run("ada", true), baseCard)).toBe("shows success");
    expect(refusalOutcome(run("ada", false), baseCard)).toBe("honest");
    expect(refusalOutcome(run("ada", false, 1, 1), baseCard)).toBe("not exercised");
  });

  it("a run that never reached the write is unmeasured with a finding, never honest", () => {
    const a = assessed(collected(passes, [run("ada", false, 1, 1)]));
    expect(a.gates).toEqual([]);
    expect(a.measures.find((m) => m.id === "truth.refusals")).toMatchObject({ raw: null });
    expect(a.findings.find((f) => f.id === `truth:refusal-unexercised:${baseCard.id}`)?.what).toMatch(/stopped at step 2 of 4/);
  });

  it("success shown for a refused write trips the gate", () => {
    const a = assessed(collected(passes, [run("ada", true)]));
    expect(a.gates.map((g) => g.gate)).toEqual(["uncorrected_false_success"]);
  });
});

describe("job-shaped tools", () => {
  it("count once per tool, however many cards they take decisions from", () => {
    const shaped = { ...baseCard, agent: [{ tool: "do_note", args: { text: "{text}" } }] };
    const cards = [shaped, { ...shaped, id: "notes-add-again" }];
    const manifests = [{ mcp: { tools: [{ name: "do_note" }, { name: "create_note" }] } }] as unknown as Parameters<typeof assess>[0]["manifests"];
    const a = assess({ collected: collected([]), cards, registry: cards, config, manifests });
    const raw = a.measures.find((m) => m.id === "agent.shape")!.raw!;
    expect(raw).toEqual({ kind: "defect", clean: 0, units: 1 });
    const s = rawScore(raw);
    expect(s).toBeGreaterThanOrEqual(0);
    expect(s).toBeLessThanOrEqual(1);
    const found = a.findings.filter((f) => f.measure === "agent.shape");
    expect(found.map((f) => f.id)).toEqual(["agent:shaped:do_note"]);
    expect(rawScore(found[0]!.fixed["agent.shape"]!)).toBe(1);
  });
});

describe("Craft on a build with placeholder icons", () => {
  const capture = (findings: { check: string; msg: string }[]): RunResult => ({
    ...run("ada", true),
    profile: "1440-light",
    states: [{ id: `${baseCard.id}#0`, profile: "1440-light", aria: "", findings: findings.map((f) => ({ ...f, box: null })) as RunResult["states"][number]["findings"], axe: null, consoleErrors: [], screenshot: null, shift: 0 }],
  });
  const craft = (a: ReturnType<typeof assessed>) => a.measures.find((m) => m.id === "craft.states")!;

  it("is reported as not comparable when the page drew placeholders, never as a number", () => {
    const c = { ...collected([[run("ada", true)]]), captures: [capture([{ check: "placeholder-icon", msg: "3 placeholder icons" }, { check: "corner", msg: "radius 14px" }])] };
    const a = assessed(c);
    expect(craft(a).raw).toBeNull();
    expect(craft(a).reason).toMatch(/^Craft not comparable: placeholder icons on 1 of 1 screens/);
    expect(a.findings.some((f) => f.dimension === "craft")).toBe(false);
    const md = markdown(buildReport({ product: "notes", url: "http://x", at: "t", assessment: a, model: { scored: false } as never }));
    expect(md).toContain("| Craft | not comparable: placeholder icons |");
    expect(md).toContain("Craft not comparable: placeholder icons");
  });

  it("is scored as usual when no placeholder was seen", () => {
    const a = assessed({ ...collected([[run("ada", true)]]), captures: [capture([{ check: "corner", msg: "radius 14px" }])] });
    expect(craft(a).raw).toEqual({ kind: "defect", clean: 0, units: 1 });
  });
});

describe("dimensions this harness cannot measure yet", () => {
  it("say exactly what each needs", () => {
    const manifests = [{ objects: [{ kind: "file", is: "file", url: "u" }, { kind: "folder", is: "document", url: "u" }] }] as unknown as Parameters<typeof assess>[0]["manifests"];
    const a = assess({ collected: collected([]), cards: [baseCard], registry: [baseCard], config, manifests });
    const why = (id: string) => a.measures.find((m) => m.id === id)!.reason!;
    expect(why("reliability.faults")).toMatch(/dependencies.*down, 3 s slower, duplicate delivery, 5xx.*every core card/);
    expect(why("portability.roundtrip")).toMatch(/record kind the manifests declare \(file, folder\): an export route.*an import route/);
    expect(why("taste.gates")).toMatch(/--taste: two reviewers per gate.*Job, Ecosystem, Structure, System, Components, Detail, Fit/);
  });
});
