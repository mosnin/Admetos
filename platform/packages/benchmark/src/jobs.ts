// Job cards and the registry (docs/benchmark.md, "Job cards"). Cards are written by the platform team, versioned and
// hashed; the harness derives every count a team could inflate (decisions, content fields) from the persona fixtures.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

/** A control as a person names it: its role and accessible name. `{key}` in a name is filled from the persona. */
export const Target = z.object({ role: z.string().min(1), name: z.string().min(1), exact: z.boolean().optional(), nth: z.number().int().min(0).optional() });
export type Target = z.infer<typeof Target>;

/** One step of a scripted (regression) path. The stranger agent never sees these. */
export const Step = z.union([
  z.object({ click: Target }),
  /** A double-click: one gesture, as a person makes it. */
  z.object({ dblclick: Target }),
  z.object({ fill: Target, value: z.string() }),
  z.object({ press: z.string().min(1) }),
  /** A file picked in the system dialog: one interaction, as a person spends it. */
  z.object({ upload: Target, file: z.object({ name: z.string().min(1), bytes: z.number().int().min(0) }) }),
]);
export type Step = z.infer<typeof Step>;

/** A machine-checkable end-state assertion: a control or text that must (or must not) be on screen, after uncounted navigation. */
export const Check = z.union([
  z.object({ visible: Target }),
  z.object({ absent: Target }),
  z.object({ text: z.string().min(1) }),
  /**
   * One element of a role holding every one of these texts: a change read off one row (a person and the access they
   * were given), which text anywhere on screen cannot tell from a row that was already there.
   */
  z.object({ row: z.object({ role: z.string().min(1), has: z.array(z.string().min(1)).min(1) }) }),
  /** Navigation that only reads (opening a view to look): not counted as effort. */
  z.object({ open: Target }),
]);
export type Check = z.infer<typeof Check>;

export const Persona = z.object({
  id: z.string().min(1),
  /** Query parameters the preview takes to load this persona's data (e.g. `scenario=org`). */
  query: z.record(z.string(), z.string()).default({}),
  /** What this person brings: their own words and data, typed or pasted once (content fields). */
  brings: z.record(z.string(), z.string()).default({}),
  /** What this person wants that is theirs to choose (the free variables of the end state). */
  wants: z.record(z.string(), z.string()).default({}),
  /** Data that existed before the job started. A field whose value is always found here is computable, not a decision. */
  before: z.record(z.string(), z.string()).default({}),
});
export type Persona = z.infer<typeof Persona>;

export const AgentCall = z.object({ tool: z.string().min(1), args: z.record(z.string(), z.string()).default({}) });
export type AgentCall = z.infer<typeof AgentCall>;

export const JobCard = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  version: z.number().int().min(1),
  /** The one owning product: a job has exactly one. */
  product: z.string().min(1),
  /** The job in one sentence, as a person would say it. `{key}` is filled from the persona. */
  sentence: z.string().min(1),
  kind: z.enum(["core", "first-run"]).default("core"),
  /** Where the job starts, relative to the product's preview origin. */
  start: z.string().startsWith("/"),
  personas: z.array(Persona).min(3),
  /** The end state as fields, each a template over the persona (`{brings.title}`, `{wants.role}`, a literal). */
  fields: z.record(z.string(), z.string()),
  assert: z.array(Check).min(1),
  script: z.array(Step).min(1),
  /** The agent's regression path through the one Admetos connection: tool calls, filled from the persona. */
  agent: z.array(AgentCall).default([]),
  /** The record writes the end state holds, as kind and verb: what a second product would duplicate. */
  writes: z.array(z.object({ kind: z.string(), effect: z.enum(["create", "update", "delete", "share"]) })).default([]),
  /** Set when the preview cannot run the job (it needs a service the preview does not have). Reported, never scored as zero. */
  requires: z.string().optional(),
});
export type JobCard = z.infer<typeof JobCard>;

/** A held-out card: its existence and hash are in the repository, its sentence and fixtures are not. */
export const HeldOutRef = z.object({ id: z.string(), product: z.string(), heldOut: z.literal(true), hash: z.string().regex(/^[a-f0-9]{64}$/) });
export type HeldOutRef = z.infer<typeof HeldOutRef>;

export const RegistryEntry = z.union([JobCard.extend({ hash: z.string().regex(/^[a-f0-9]{64}$/) }), HeldOutRef]);

export const Registry = z.object({ registryVersion: z.literal(1), jobs: z.array(RegistryEntry) });

/** The canonical form of a card (keys sorted, hash removed) and its SHA-256. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .filter((k) => k !== "hash" && (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export const hashCard = (card: unknown) => createHash("sha256").update(canonical(card)).digest("hex");

export interface LoadedRegistry {
  cards: JobCard[];
  heldOut: HeldOutRef[];
  /** Held-out cards whose contents were supplied (at release); their hashes matched. */
  heldOutCards: JobCard[];
}

/**
 * Loads the registry and checks it: every hash matches its card, every job has one owning product, ids are unique.
 * Held-out contents come from `heldOutPath` (or BENCHMARK_HELDOUT), a file kept outside the repository.
 */
export function loadRegistry(raw: unknown, heldOutRaw?: unknown): LoadedRegistry {
  const reg = Registry.parse(raw);
  const ids = new Set<string>();
  const cards: JobCard[] = [];
  const heldOut: HeldOutRef[] = [];
  for (const entry of reg.jobs) {
    if (ids.has(entry.id)) throw new Error(`job ${entry.id} appears twice; each job has exactly one owning product`);
    ids.add(entry.id);
    if ("heldOut" in entry) {
      heldOut.push(entry);
      continue;
    }
    const { hash, ...card } = entry;
    const parsed = JobCard.parse(card);
    if (hashCard(parsed) !== hash) throw new Error(`job ${entry.id}: its hash does not match its contents; the platform team re-hashes a changed card`);
    cards.push(parsed);
  }
  const heldOutCards: JobCard[] = [];
  if (heldOutRaw !== undefined) {
    const list = z.array(JobCard).parse(heldOutRaw);
    for (const c of list) {
      const ref = heldOut.find((h) => h.id === c.id);
      if (!ref) throw new Error(`held-out card ${c.id} is not declared in the registry`);
      if (ref.product !== c.product) throw new Error(`held-out card ${c.id} names ${c.product}, the registry ${ref.product}`);
      if (hashCard(c) !== ref.hash) throw new Error(`held-out card ${c.id}: its hash does not match the registry`);
      heldOutCards.push(c);
    }
  }
  return { cards, heldOut, heldOutCards };
}

export function readRegistry(path: string, heldOutPath = process.env.BENCHMARK_HELDOUT): LoadedRegistry {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const held = heldOutPath ? JSON.parse(readFileSync(heldOutPath, "utf8")) : undefined;
  return loadRegistry(raw, held);
}

/** Fills `{brings.x}`, `{wants.x}`, `{before.x}` and the short `{x}` (brings, then wants, then before) from a persona. */
export function fill(template: string, p: Persona): string {
  return template.replace(/\{([a-z]+\.)?([A-Za-z0-9_]+)\}/g, (all, ns: string | undefined, key: string) => {
    const space = ns?.slice(0, -1);
    const v = space === "brings" ? p.brings[key] : space === "wants" ? p.wants[key] : space === "before" ? p.before[key] : (p.brings[key] ?? p.wants[key] ?? p.before[key]);
    if (v === undefined) throw new Error(`persona ${p.id} has no value for ${all}`);
    return v;
  });
}

export type FieldClass = "decision" | "content" | "computable" | "fixed";

export interface Derived {
  decisions: number;
  content: number;
  /** The limit of Effort for this job: decisions + content fields. */
  limit: number;
  fields: Record<string, FieldClass>;
}

/**
 * Derives the decision count from the fixtures, never from what anyone typed in:
 * - fixed: the same value for every persona (a default can be right for all of them);
 * - content: for every persona, the value is one of that persona's own words or data (`brings`), at one key;
 * - computable: for every persona, the value is found in the data that existed before the job, at one key;
 * - decision: otherwise. A free variable of the end state.
 */
export function deriveDecisions(card: JobCard): Derived {
  const fields: Record<string, FieldClass> = {};
  for (const [name, template] of Object.entries(card.fields)) {
    const values = card.personas.map((p) => fill(template, p));
    const sameAt = (bag: (p: Persona) => Record<string, string>) =>
      Object.keys(bag(card.personas[0]!)).some((k) => card.personas.every((p, i) => bag(p)[k] === values[i]));
    if (values.every((v) => v === values[0])) fields[name] = "fixed";
    else if (sameAt((p) => p.brings)) fields[name] = "content";
    else if (sameAt((p) => p.before)) fields[name] = "computable";
    else fields[name] = "decision";
  }
  const decisions = Object.values(fields).filter((c) => c === "decision").length;
  const content = Object.values(fields).filter((c) => c === "content").length;
  return { decisions, content, limit: decisions + content, fields };
}
