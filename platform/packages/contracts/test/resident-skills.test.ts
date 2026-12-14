import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  ChangeProposal,
  MAX_SKILLS,
  MAX_SKILLS_CHARS,
  REFLECT_MIN_TOOL_CALLS,
  ResidentSkill,
  ResidentSpec,
  TurnEventData,
  acceptanceProblems,
  parseSkillMd,
  reflectionDue,
  skillMd,
  skillReplay,
  skillSetHash,
  skillsProblems,
} from "../src/index.js";

// Route aliases only: what a gateway names, never a vendor's model id.
const spec = { name: "Inbox", instructions: "Sort new tasks.", owner: { kind: "person", sub: "usr_ada00001" }, model: { via: "admetos", model: "acme/strong" }, wakes: [] };
const skill = (name: string, body = "1. Read the task.\n2. Label it.") => ({ name, description: `Use when ${name} comes up.`, body });
const NOW = "2026-12-14T12:00:00.000Z";

describe("model tiers (ADR 0077)", () => {
  it("leaves a one-route definition exactly as it was: nothing added, nothing defaulted", () => {
    const parsed = ResidentSpec.parse(spec);
    expect("triage" in parsed).toBe(false);
    expect("skills" in parsed).toBe(false);
    expect("reflect" in parsed).toBe(false);
  });

  it("takes a triage route under the same rules as the work route: a named credential, never a key", () => {
    expect(ResidentSpec.safeParse({ ...spec, triage: { via: "byok", model: "acme/fast", credential: "conn_acme" } }).success).toBe(true);
    expect(ResidentSpec.safeParse({ ...spec, triage: { via: "byok", model: "acme/fast" } }).success).toBe(false);
    expect(ResidentSpec.safeParse({ ...spec, triage: { via: "admetos", model: "acme/fast", apiKey: "x" } }).success).toBe(false);
  });

  it("reports spend per tier on a turn event only when there are tiers", () => {
    const base = { resident: "res_0123456789abcdefghijklmnop", turn: "trn_0123456789abcdefghijklmnop", wake: "event", outcome: "completed", steps: 3, toolCalls: 1, micros: 9 };
    expect(TurnEventData.safeParse(base).success).toBe(true);
    expect(TurnEventData.safeParse({ ...base, tiers: { triage: { steps: 1, micros: 1 }, work: { steps: 2, micros: 8 } } }).success).toBe(true);
    expect(TurnEventData.safeParse({ ...base, tiers: { triage: { steps: -1, micros: 0 }, work: { steps: 0, micros: 0 } } }).success).toBe(false);
  });
});

describe("resident skills (ADR 0077)", () => {
  it("names a skill the Agent Skills way and bounds it", () => {
    expect(ResidentSkill.safeParse(skill("weekly-digest")).success).toBe(true);
    for (const bad of ["Weekly", "weekly digest", "-digest", "digest-", "a--b", "x".repeat(65)]) expect(ResidentSkill.safeParse(skill(bad)).success).toBe(false);
    expect(ResidentSkill.safeParse(skill("long", "x".repeat(4001))).success).toBe(false);
  });

  it("refuses duplicate names, too many skills and too many characters in a definition", () => {
    expect(ResidentSpec.safeParse({ ...spec, skills: [skill("a"), skill("b")] }).success).toBe(true);
    expect(ResidentSpec.safeParse({ ...spec, skills: [skill("a"), skill("a")] }).success).toBe(false);
    expect(ResidentSpec.safeParse({ ...spec, skills: Array.from({ length: MAX_SKILLS + 1 }, (_, i) => skill(`s${i}`)) }).success).toBe(false);
    const big = Array.from({ length: 5 }, (_, i) => skill(`s${i}`, "x".repeat(3900)));
    expect(skillsProblems(big).some((p) => p.includes(String(MAX_SKILLS_CHARS)))).toBe(true);
  });

  it("round-trips through SKILL.md, whatever the description holds (property)", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9]{1,10}(-[a-z0-9]{1,10}){0,3}$/), fc.string({ minLength: 1, maxLength: 200 }), fc.string({ minLength: 1, maxLength: 400 }), (name, description, body) => {
        const s = ResidentSkill.safeParse({ name, description, body });
        fc.pre(s.success);
        const back = parseSkillMd(skillMd(s.data!));
        expect(back).toEqual({ ok: true, skill: s.data });
      }),
      { seed: 20261214, numRuns: 200 },
    );
    expect(parseSkillMd("no front matter").ok).toBe(false);
  });

  it("hashes a skill set without regard to order, and no skills as nothing", async () => {
    const a = ResidentSkill.parse(skill("a"));
    const b = ResidentSkill.parse(skill("b"));
    expect(await skillSetHash([])).toBeNull();
    expect(await skillSetHash(undefined)).toBeNull();
    expect(await skillSetHash([a, b])).toBe(await skillSetHash([b, a]));
    expect(await skillSetHash([a])).not.toBe(await skillSetHash([a, b]));
    expect(await skillSetHash([a])).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("reflects only when asked, on a completed turn with enough calls, once a day, with room left", () => {
    const due = { reflect: true, outcome: "completed", toolCalls: REFLECT_MIN_TOOL_CALLS, day: "2026-12-14", lastReflectionDay: "2026-12-13", offered: 0, skills: 0 };
    expect(reflectionDue(due)).toBe(true);
    expect(reflectionDue({ ...due, reflect: undefined })).toBe(false);
    expect(reflectionDue({ ...due, outcome: "fenced" })).toBe(false);
    expect(reflectionDue({ ...due, toolCalls: REFLECT_MIN_TOOL_CALLS - 1 })).toBe(false);
    expect(reflectionDue({ ...due, lastReflectionDay: "2026-12-14" })).toBe(false);
    expect(reflectionDue({ ...due, offered: 3 })).toBe(false);
    expect(reflectionDue({ ...due, skills: MAX_SKILLS })).toBe(false);
  });

  it("is a change proposal only a person accepts, never an agent under any mandate", async () => {
    const to = (await skillSetHash([ResidentSkill.parse(skill("a"))]))!;
    const p = ChangeProposal.parse({
      version: 1,
      id: "urn:admetos:agents:proposal:prp_1",
      target: { kind: "skill", ref: "urn:admetos:agents:resident:res_0123456789abcdefghijklmnop", from: null },
      to,
      summary: ["Adds the skill a"],
      reason: { kind: "requested" },
      proposer: { kind: "agent", id: "urn:admetos:agents:resident:res_0123456789abcdefghijklmnop" },
      replay: skillReplay(to, null, NOW),
      state: "offered",
      createdAt: NOW,
      expiresAt: "2026-12-28T12:00:00.000Z",
    });
    expect(acceptanceProblems(p, { kind: "person", id: "usr_ada00001" }, NOW)).toEqual([]);
    expect(acceptanceProblems(p, { kind: "agent", id: "agt_other", mandate: "mnd_00000000000000000000000000" }, NOW)).toContain("only a person accepts a change to a skill");
  });
});
