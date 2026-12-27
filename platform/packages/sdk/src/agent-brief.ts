import * as z from "zod";
import { ObjectUrn, parseUrn, type TaintLabel } from "@admetos/contracts";
import type { GraphBrief, GraphObservation } from "./graph.js";
import { freezeJson } from "./json.js";
import { AdmetosError, encodeJson, parseJson } from "./transport.js";

const fields = ["kind", "title", "neighbours", "neighbourTitles", "recent", "openClaims"] as const;
const Urn = ObjectUrn.refine(urn => parseUrn(urn) !== null);
const Selection = z.strictObject({
  urn: Urn,
  expose: z.array(z.enum(fields)).min(1).max(fields.length),
  aliases: z.array(Urn).max(31).default([]),
  allowTruncated: z.boolean().default(false),
  maxBytes: z.number().int().min(1).max(16_384).default(4096),
});

/** Trusted host selection. Never fill this from a model proposal or a card. */
export interface ModelBriefOptions {
  readonly urn: string;
  /** Record kind and title, graph structure, optional neighbour titles, activity or claim titles and due dates. */
  readonly expose: readonly (typeof fields)[number][];
  /** Exact set of other visible names expected for this root, excluding urn. Defaults to none. */
  readonly aliases?: readonly string[];
  /** Accept an explicitly incomplete result. A partial result cannot establish absence. */
  readonly allowTruncated?: boolean;
  /** UTF-8 ceiling for the entire JSON context. Default 4096, maximum 16384. */
  readonly maxBytes?: number;
}

/** Provenance for host policy only. Never a grant or a new target. */
export interface BriefSource {
  readonly urn: string;
  readonly id: string;
  readonly aliases: readonly string[];
  readonly truncated: boolean;
  readonly bytes: number;
  readonly untrusted: Readonly<TaintLabel>;
}

export type CheckedBrief = z.output<typeof Selection>;

export function prepareBrief(input: ModelBriefOptions): CheckedBrief {
  const profile = Selection.safeParse(parseJson(encodeJson(input, 16_384))).data;
  if (!profile || new Set(profile.expose).size !== profile.expose.length ||
      (profile.expose.includes("neighbourTitles") && !profile.expose.includes("neighbours")) ||
      new Set([profile.urn, ...profile.aliases]).size !== profile.aliases.length + 1) {
    throw new AdmetosError("invalid_argument");
  }
  return freezeJson(profile);
}

export function projectBrief(profile: CheckedBrief, result: GraphObservation<GraphBrief>, started: number) {
  const { value, untrusted } = result;
  // Gateway graph reads stamp the label as the read begins. Refuse stale
  // output even if no previous turn input was labelled. Allow issuer clock skew.
  const since = Date.parse(untrusted.since);
  if (!Number.isFinite(since) || since < started - 30_000 || since > Date.now() + 30_000) {
    throw new AdmetosError("invalid_response", true);
  }
  const aliases = [value.id, ...value.alsoKnownAs].filter(name => name !== profile.urn).sort();
  const truncated = value.truncated === true;
  if (aliases.length !== profile.aliases.length || !aliases.every(name => profile.aliases.includes(name)) ||
      (truncated && !profile.allowTruncated)) throw new AdmetosError("precondition_failed", true);

  const show = (field: (typeof fields)[number]) => profile.expose.includes(field);
  const data: Record<string, unknown> = {};
  if (show("kind")) data.kind = value.card?.is ?? null;
  if (show("title")) data.title = value.card?.title ?? null;
  if (show("neighbours")) {
    const ids = new Map([[value.id, 0]]);
    data.neighbours = value.neighbours.map(({ urn, depth, card }, i) => {
      const index = i + 1;
      ids.set(urn, index);
      return { index, depth, kind: card?.is ?? null, ...(show("neighbourTitles") ? { title: card?.title ?? null } : {}) };
    });
    // IDs exist by the Graph reader's edge check. Keep the root at index 0.
    data.links = value.links.map(([from, rel, to]) => [ids.get(from)!, rel, ids.get(to)!]);
  }
  if (show("recent")) data.recent = value.recent.map(({ type, time, actor }) => ({ type, time, actor }));
  if (show("openClaims")) data.openClaims = value.openClaims.map(({ title, due }) => ({ title, ...(due ? { due } : {}) }));

  let content: string;
  try {
    content = encodeJson({ untrusted: true, truncated, hasAliases: aliases.length > 0, data }, profile.maxBytes);
  } catch {
    throw new AdmetosError("payload_too_large", true);
  }
  const source: BriefSource = freezeJson({
    urn: profile.urn, id: value.id, aliases, truncated, bytes: new TextEncoder().encode(content).length, untrusted,
  });
  return { source, context: Object.freeze({ content }) };
}
