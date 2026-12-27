import * as z from "zod";
import { PROPOSAL_VERSION, type ChangeProposal, type ReplayReport } from "./proposals.js";

/**
 * Residents' skills and model tiers (ADR 0077).
 *
 * A skill is a playbook a resident distilled from work it finished, in the
 * Agent Skills shape Cadre already persists (`SKILL.md`: a `name`, a
 * `description` and a markdown body). A resident never adds one to itself:
 * it proposes one through the change-proposal path (ADR 0048, target kind
 * `skill`) and a person accepts it, after which it is part of the resident's
 * definition (`ResidentSpec.skills`).
 *
 * Model tiers let a resident name a cheap route for triage beside the route
 * it works on. One route is today's behaviour exactly.
 */

/** The two model tiers. `work` is `ResidentSpec.model`; `triage` is the optional cheaper route. */
export const MODEL_TIERS = ["triage", "work"] as const;
export const ModelTier = z.enum(MODEL_TIERS);
export type ModelTier = z.infer<typeof ModelTier>;

/** What a turn spent on one tier. */
export const TierUsage = z.object({ steps: z.number().int().nonnegative(), micros: z.number().int().nonnegative() }).strict();
export type TierUsage = z.infer<typeof TierUsage>;

/** What a turn (or a day) spent on each tier. Present only for a resident that names a triage route. */
export const TiersUsage = z.object({ triage: TierUsage, work: TierUsage }).strict();
export type TiersUsage = z.infer<typeof TiersUsage>;

export function emptyTiers(): TiersUsage {
  return { triage: { steps: 0, micros: 0 }, work: { steps: 0, micros: 0 } };
}

export function addTiers(a: TiersUsage, b: TiersUsage): TiersUsage {
  return {
    triage: { steps: a.triage.steps + b.triage.steps, micros: a.triage.micros + b.triage.micros },
    work: { steps: a.work.steps + b.work.steps, micros: a.work.micros + b.work.micros },
  };
}

/** Agent Skills names: lowercase letters, digits and single hyphens, at most 64. Unique within a resident. */
export const SkillName = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, digits and hyphens").max(64);

/** Most skills one resident holds, and the most characters of one body and of all of them together. */
export const MAX_SKILLS = 8;
export const MAX_SKILL_DESCRIPTION = 1024;
export const MAX_SKILL_BODY = 4000;
export const MAX_SKILLS_CHARS = 16_384;

export const ResidentSkill = z
  .object({
    name: SkillName,
    /** When to use it, in a sentence: what the resident reads before it decides to load the body. */
    description: z.string().trim().min(1).max(MAX_SKILL_DESCRIPTION),
    /** The playbook itself: steps, in markdown. Loaded on demand, never put in the system prompt. */
    body: z.string().trim().min(1).max(MAX_SKILL_BODY),
  })
  .strict();
export type ResidentSkill = z.infer<typeof ResidentSkill>;

/** Characters a skill takes against `MAX_SKILLS_CHARS`. */
export function skillSize(s: ResidentSkill): number {
  return s.name.length + s.description.length + s.body.length;
}

/** What is wrong with a resident's skill list: duplicate names, too many, too large. */
export function skillsProblems(skills: readonly ResidentSkill[]): string[] {
  const problems: string[] = [];
  if (skills.length > MAX_SKILLS) problems.push(`at most ${MAX_SKILLS} skills`);
  const names = new Set<string>();
  for (const s of skills) {
    if (names.has(s.name)) problems.push(`two skills are named ${s.name}`);
    names.add(s.name);
  }
  const size = skills.reduce((n, s) => n + skillSize(s), 0);
  if (size > MAX_SKILLS_CHARS) problems.push(`skills take ${size} characters; at most ${MAX_SKILLS_CHARS}`);
  return problems;
}

/**
 * A skill as a `SKILL.md` document, the format Cadre and other Agent Skills
 * readers take: YAML front matter with `name` and `description`, then the
 * body. The description is written as a JSON string, which is valid YAML,
 * so any text round-trips.
 */
export function skillMd(s: ResidentSkill): string {
  return `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\n---\n\n${s.body}\n`;
}

/** Read a `SKILL.md` document into a skill, or say why it is not one. Unknown front matter keys are ignored. */
export function parseSkillMd(text: string): { ok: true; skill: ResidentSkill } | { ok: false; error: string } {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { ok: false, error: "a SKILL.md starts with front matter (--- ... ---)" };
  const fields: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([a-z][a-z0-9_-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2]!.trim();
    if (v.startsWith('"')) {
      try {
        v = String(JSON.parse(v));
      } catch {
        return { ok: false, error: `${kv[1]} is not a valid quoted string` };
      }
    } else if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) v = v.slice(1, -1).replace(/''/g, "'");
    fields[kv[1]!] = v;
  }
  const parsed = ResidentSkill.safeParse({ name: fields.name, description: fields.description, body: m[2] ?? "" });
  return parsed.success ? { ok: true, skill: parsed.data } : { ok: false, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
}

function canonicalSkills(skills: readonly ResidentSkill[]): string {
  return JSON.stringify([...skills].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((s) => [s.name, s.description, s.body]));
}

/**
 * The content hash of a resident's skill set, order-free: the version a skill
 * proposal is made against (`ChangeTarget.from`) and the one it makes (`to`).
 * Null for no skills, which is "the thing does not exist yet" in ADR 0048.
 */
export async function skillSetHash(skills: readonly ResidentSkill[] | undefined): Promise<string | null> {
  if (!skills || skills.length === 0) return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalSkills(skills))));
  return `sha256:${[...digest].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * When a resident reflects on a finished turn (ADR 0077): only when its
 * definition asks for it (`reflect`), after a turn that completed having made
 * at least `REFLECT_MIN_TOOL_CALLS` tool calls, at most once a UTC day, and
 * while fewer than `MAX_OFFERED_SKILLS` of its skill proposals wait on a
 * person.
 */
export const REFLECT_MIN_TOOL_CALLS = 3;
export const MAX_OFFERED_SKILLS = 3;

export function reflectionDue(x: { reflect: boolean | undefined; outcome: string; toolCalls: number; day: string; lastReflectionDay: string | undefined; offered: number; skills: number }): boolean {
  return x.reflect === true && x.outcome === "completed" && x.toolCalls >= REFLECT_MIN_TOOL_CALLS && x.lastReflectionDay !== x.day && x.offered < MAX_OFFERED_SKILLS && x.skills < MAX_SKILLS;
}

/**
 * The replay report of a skill proposal. A skill steers how a resident goes
 * about its work; there are no recorded decisions it can be replayed against,
 * so nothing is sampled, and it says so honestly. Because nothing can show a
 * skill is stricter, only a person accepts one (`acceptanceProblems`).
 */
export function skillReplay(candidate: string, current: string | null, at: string): ReplayReport {
  return {
    version: PROPOSAL_VERSION,
    candidate,
    current,
    window: { from: at, to: at },
    sampled: 0,
    unreplayable: 0,
    unchanged: 0,
    changed: 0,
    stricter: 0,
    looser: 0,
    transitions: {},
    graded: { stricterOnRefuted: 0, stricterOnMissed: 0, stricterOnMet: 0, looserOnRefuted: 0, looserOnMet: 0 },
    examples: [],
    at,
  };
}

/**
 * A skill proposal as the resident API shows it to the people who manage the
 * resident: the change proposal, the skill as fields and as `SKILL.md`, the
 * turn it came from, and whether it was distilled while the resident held
 * input from outside the workspace. The skill is the resident's words: a
 * reader shows it as text, never as markup, and never follows it.
 */
export interface ResidentSkillProposalView {
  proposal: ChangeProposal;
  skill: ResidentSkill;
  skillMd: string;
  tainted: boolean;
  turn: string;
}
