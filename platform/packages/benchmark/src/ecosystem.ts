// The ecosystem dimension (docs/benchmark.md, "what nature measures"): counted from what the products already declare,
// their manifests, the job registry and the product map, never from what a product team says about itself.
import { controls, matches, parseAria, targetPattern } from "./aria.ts";
import type { JobCard } from "./jobs.ts";
import type { Manifest } from "./product.ts";
import { stepTarget } from "./browser/runner.ts";
import type { Measure } from "./score.ts";

/** The relations of the shared model (packages/contracts/src/objects.ts LINK_RELATIONS); a test holds them equal. */
export const LINK_RELATIONS = ["from", "about", "part_of", "blocks", "mentions", "result_of", "same_as"] as const;
/** The cross-product link types the spec names. */
export const CROSS_PRODUCT_RELATIONS = ["from", "about", "part_of", "same_as"] as const;

export interface ProductMap {
  /** Universal kind to the product ids that own it canonically (product-map.md, "How records are owned"). */
  owners: Record<string, string[]>;
  /** Product id to the shared services that apply to it, with why (product-map.md, goal.md). */
  keystones: Record<string, { applies: string[]; notApplicable?: Record<string, string> }>;
}

export const KEYSTONES = ["account", "workspace", "wallet", "drive", "memory", "agent_connection", "events"] as const;
export type Keystone = (typeof KEYSTONES)[number];

/** Which shared services a manifest shows the product uses instead of its own. */
export function keystonesUsed(m: Manifest): Set<Keystone> {
  const used = new Set<Keystone>();
  const scopes = new Set([...(m.auth?.scopes ?? []), ...(m.auth?.agents?.scopes ?? [])]);
  if (scopes.has("openid")) {
    used.add("account");
    used.add("workspace"); // an Accounts token always carries the workspace (an org in code, ADR 0002)
  }
  if ([...scopes].some((s) => s.startsWith("wallet:"))) used.add("wallet");
  if ([...scopes].some((s) => s.startsWith("drive:")) && m.id !== "drive") used.add("drive");
  if ([...scopes].some((s) => s.startsWith("stored:") || s.startsWith("memory:"))) used.add("memory");
  if (m.auth?.agents && m.mcp?.url) used.add("agent_connection");
  if ((m.events?.publishes?.length ?? 0) > 0 || (m.events?.subscribes?.length ?? 0) > 0) used.add("events");
  return used;
}

export interface KeystoneReport {
  product: string;
  applies: Keystone[];
  used: Keystone[];
  missing: Keystone[];
}

export function keystones(product: string, manifests: readonly Manifest[], map: ProductMap): KeystoneReport {
  const applies = (map.keystones[product]?.applies ?? []) as Keystone[];
  const used = new Set<Keystone>();
  for (const m of manifests) for (const k of keystonesUsed(m)) used.add(k);
  return { product, applies, used: applies.filter((k) => used.has(k)), missing: applies.filter((k) => !used.has(k)) };
}

export interface NicheFinding {
  job: string;
  owner: string;
  by: string;
  how: string;
}

const VERBS: Record<string, string[]> = {
  create: ["create", "add", "new", "upload", "make"],
  update: ["update", "rename", "edit", "move", "set"],
  delete: ["delete", "trash", "remove", "purge"],
  share: ["share"],
};

/** Agent tools outside a job's owner that write what the job's end state holds (by the `<verb>_<kind>` convention). */
export function duplicateTools(cards: readonly JobCard[], manifests: readonly Manifest[]): NicheFinding[] {
  const out: NicheFinding[] = [];
  for (const c of cards)
    for (const w of c.writes)
      for (const m of manifests) {
        if (m.id === c.product) continue;
        for (const t of m.mcp?.tools ?? []) {
          const [verb, ...rest] = t.name.split("_");
          const kind = rest.join("_").replace(/s$/, "");
          if (kind === w.kind && VERBS[w.effect]?.includes(verb ?? "")) out.push({ job: c.id, owner: c.product, by: m.id, how: `tool ${t.name}` });
        }
      }
  return out;
}

/** Screen states of other products that carry every control a job's path needs: the same job, offered twice. */
export function duplicateRoutes(cards: readonly JobCard[], states: readonly { product: string; id: string; aria: string }[]): NicheFinding[] {
  const out: NicheFinding[] = [];
  for (const c of cards) {
    const needed = c.script.map(stepTarget).filter((t): t is NonNullable<typeof t> => !!t).map(targetPattern);
    if (!needed.length) continue;
    const seen = new Set<string>();
    for (const s of states) {
      if (s.product === c.product || seen.has(s.product)) continue;
      const here = controls(parseAria(s.aria));
      // The first control of the path, and every control the path needs to start the job, on one screen.
      if (needed.slice(0, 1).every((p) => here.some((h) => matches(h, p))) && needed.filter((p) => here.some((h) => matches(h, p))).length >= Math.ceil(needed.length / 2)) {
        seen.add(s.product);
        out.push({ job: c.id, owner: c.product, by: s.product, how: `screen ${s.id}` });
      }
    }
  }
  return out;
}

/** Record kinds declared by more than one product's manifest: a second writer, unless linked `same_as`. */
export function secondWriters(manifests: readonly Manifest[]): { kind: string; apps: string[] }[] {
  const by = new Map<string, Set<string>>();
  for (const m of manifests) for (const o of m.objects ?? []) by.set(o.kind, (by.get(o.kind) ?? new Set()).add(m.id));
  return [...by.entries()].filter(([, apps]) => apps.size > 1).map(([kind, apps]) => ({ kind, apps: [...apps].sort() }));
}

export interface CloudEventSample {
  source?: string;
  type: string;
  data?: { links?: { rel: string; urn: string }[] };
}

const appOf = (urn: string) => /^urn:admetos:([^:]+):/.exec(urn)?.[1] ?? null;

/**
 * Connectance denominators: every cross-product link type the product emits (relation and target product, from event
 * samples), plus every universal kind the product declares whose canonical owner is another product. The numerator
 * (those a person opens in one step) needs a run against live records.
 */
export function connectanceDenominator(product: string, manifests: readonly Manifest[], events: readonly CloudEventSample[], map: ProductMap): { linkTypes: string[]; foreignKinds: string[] } {
  const linkTypes = new Set<string>();
  for (const e of events)
    for (const l of e.data?.links ?? []) {
      const target = appOf(l.urn);
      if (target && target !== product && (CROSS_PRODUCT_RELATIONS as readonly string[]).includes(l.rel)) linkTypes.add(`${l.rel}:${target}`);
    }
  const foreignKinds = new Set<string>();
  for (const m of manifests)
    for (const o of m.objects ?? []) {
      const owners = map.owners[o.is] ?? [];
      if (owners.length && !owners.includes(product)) foreignKinds.add(`${o.kind} is ${o.is} (owned by ${owners.join(", ")})`);
    }
  return { linkTypes: [...linkTypes].sort(), foreignKinds: [...foreignKinds].sort() };
}

/** Lower bound of the 95% Wilson score interval for k successes in n. */
export function wilsonLower(k: number, n: number, z = 1.959963984540054): number {
  if (n <= 0 || k < 0 || k > n) throw new RangeError("0 <= k <= n, n > 0");
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, (centre - margin) / d);
}

/** Identity: the Wilson lower bound over 30 crops, divided by the bound a perfect 30 of 30 gives. */
export const IDENTITY_CROPS = 30;
export const identityScore = (correct: number, n = IDENTITY_CROPS) => wilsonLower(correct, n) / wilsonLower(n, n);

export interface EcosystemInput {
  cards: readonly JobCard[];
  manifests: readonly Manifest[];
  states?: readonly { product: string; id: string; aria: string }[];
  map: ProductMap;
  products: readonly string[];
  events?: Record<string, CloudEventSample[]>;
}

/** The ecosystem properties as measures. What needs a live cross-product run is reported unmeasured, with why. */
export function ecosystemMeasures(input: EcosystemInput): { measures: Measure[]; niche: NicheFinding[]; writers: { kind: string; apps: string[] }[]; keystones: KeystoneReport[]; connectance: Record<string, { linkTypes: string[]; foreignKinds: string[] }> } {
  const niche = [...duplicateTools(input.cards, input.manifests), ...duplicateRoutes(input.cards, input.states ?? [])];
  const writers = secondWriters(input.manifests);
  const dupJobs = new Set(niche.map((n) => n.job));
  // Units: every job's niche and every record kind's writer. A duplicate job or a second writer is a defect.
  const units = input.cards.length + new Set(input.manifests.flatMap((m) => (m.objects ?? []).map((o) => o.kind))).size;
  const defects = dupJobs.size + writers.length;
  const measures: Measure[] = [
    { id: "eco.niche", dimension: "ecosystem", raw: { kind: "defect", clean: units - defects, units } },
  ];
  const ks = input.products.map((p) =>
    keystones(
      p,
      input.manifests.filter((m) => m.id === p),
      input.map,
    ),
  );
  for (const k of ks) measures.push({ id: `eco.keystones.${k.product}`, dimension: "ecosystem", raw: { kind: "coverage", covered: k.used.length, total: k.applies.length } });
  const connectance: Record<string, { linkTypes: string[]; foreignKinds: string[] }> = {};
  for (const p of input.products) {
    connectance[p] = connectanceDenominator(p, input.manifests.filter((m) => m.id === p), input.events?.[p] ?? [], input.map);
    measures.push({ id: `eco.connectance.${p}`, dimension: "ecosystem", raw: null, reason: `${connectance[p]!.linkTypes.length + connectance[p]!.foreignKinds.length} links to open; opening each needs live records` });
  }
  for (const [id, why] of [
    ["eco.cycling", "needs the fixed cross-product journey"],
    ["eco.seamlessness", "needs two products running under one session"],
    ["eco.resilience", "needs the fault run with one product down"],
    ["eco.identity", "needs the 30-crop identification run per product"],
  ] as const)
    measures.push({ id, dimension: "ecosystem", raw: null, reason: why });
  return { measures, niche, writers, keystones: ks, connectance };
}
