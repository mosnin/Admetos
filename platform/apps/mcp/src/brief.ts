/**
 * `admetos_brief` (ADR 0067): everything the workspace knows about one record,
 * in one answer small enough to put in front of a model. Pure: the gateway
 * reads the node and its neighbourhood from the Graph at the event bus, and
 * this shapes and bounds them.
 */

import { GRAPH_LIMITS } from "@admetos/contracts";

/** A node as the Graph answers it (`GET /v1/graph/nodes/:urn`). */
export interface GraphNodeView {
  urn: string;
  id: string;
  urns: string[];
  card?: Record<string, unknown>;
  records?: { urn: string; app: string; card: Record<string, unknown> }[];
  recent?: { id: string; type: string; source: string; time: string; actortype: string; subject?: string | null }[];
  claims?: { urn: string; card: Record<string, unknown>; time: string }[];
  truncated?: boolean;
}

/** Full or `view=brief` neighbourhood. Both include the root's aliases. */
export interface GraphNeighbourhood {
  root: string;
  nodes: { id: string; urns?: string[]; card?: Record<string, unknown>; depth: number }[];
  edges: { from: string; rel: string; to: string }[];
  truncated: boolean;
}

export interface Brief {
  urn: string;
  /** The node's canonical URN: the same record as seen by every product that records it. */
  id: string;
  url: string;
  card: Record<string, unknown> | null;
  /** The node's other URNs, in other products (`same_as`). */
  alsoKnownAs: string[];
  neighbours: { urn: string; depth: number; card: Record<string, unknown> | null; url: string }[];
  /** `[from, rel, to]`, between the node and its neighbours' URNs. */
  links: [string, string, string][];
  recent: { type: string; time: string; actor: string }[];
  openClaims: { urn: string; title: string; due?: string }[];
  /** Present when something was left out to keep the brief small, or because the Graph cut it. */
  truncated?: true;
}

/** The brief's ceiling in JSON characters: about four thousand tokens. */
export const MAX_BRIEF_CHARS = GRAPH_LIMITS.briefChars;
/** Depth of the neighbourhood a brief reads, and the most nodes it asks for. */
export const BRIEF_DEPTH = GRAPH_LIMITS.briefDepth;
export const BRIEF_NODES = GRAPH_LIMITS.briefNodes;

/**
 * Shape a node and its neighbourhood into a brief no longer than `max`
 * characters of JSON. When it is too long, the farthest neighbours go first
 * (and the links that name them), then the oldest events, then open claims,
 * then other names; if the record's own card is still too long it is cut to
 * its kind and a short title. Never drop the requested URN to fit a
 * budget. Refuse inconsistent roots or a limit smaller than the identity.
 */
export function assembleBrief(node: GraphNodeView, around: GraphNeighbourhood | null, openUrl: (urn: string) => string, max: number = MAX_BRIEF_CHARS): Brief {
  if (!Number.isSafeInteger(max) || max < 1) throw new RangeError("Expected a positive brief limit");
  const names = new Set(node.urns);
  if (!names.has(node.urn) || !names.has(node.id) || names.size !== node.urns.length) throw new Error("Unexpected brief identity");
  if (around) {
    // Separate Graph reads can straddle a same_as change or a visibility
    // change. Never attach the neighbours of a different identity.
    const roots = around.nodes.filter(n => n.depth === 0);
    const root = roots[0];
    if (around.root !== node.id || roots.length !== 1 || root?.id !== node.id || !Array.isArray(root.urns) ||
        root.urns.length !== names.size || new Set(root.urns).size !== names.size ||
        root.urns.some(u => !names.has(u))) throw new Error("Graph identity changed during the read");
  }
  const neighbours = (around?.nodes ?? [])
    .filter((n) => n.id !== node.id)
    .sort((a, b) => a.depth - b.depth || (a.id < b.id ? -1 : 1))
    .map((n) => ({ urn: n.id, depth: n.depth, card: n.card ?? null, url: openUrl(n.id) }));
  const brief: Brief = {
    urn: node.urn,
    id: node.id,
    url: openUrl(node.id),
    card: node.card ?? null,
    alsoKnownAs: node.urns.filter((u) => u !== node.id),
    neighbours,
    links: (around?.edges ?? []).map((e) => [e.from, e.rel, e.to]),
    recent: (node.recent ?? []).map((e) => ({ type: e.type, time: e.time, actor: e.actortype })),
    openClaims: (node.claims ?? []).map((c) => ({
      urn: c.urn,
      title: typeof c.card.title === "string" ? c.card.title : "",
      ...(typeof c.card.due === "string" ? { due: c.card.due } : {}),
    })),
    ...(node.truncated || around?.truncated ? { truncated: true as const } : {}),
  };

  // Measure the full document once. Removing an array element removes
  // its exact encoded length and one comma unless it was the last item.
  // Index incident edges once, so a link between two removed nodes pays
  // for one removal only. Preserve order even for equal-valued tuples.
  let chars = JSON.stringify(brief).length;
  if (chars <= max) return brief;
  if (!brief.truncated) {
    brief.truncated = true;
    chars += ',"truncated":true'.length;
  }
  function dropped(item: unknown, remaining: number) {
    chars -= JSON.stringify(item).length + (remaining ? 1 : 0);
  }
  const incident = new Map<string, Brief["links"]>();
  const links = new Set(brief.links);
  for (const link of links) {
    for (const id of [link[0], link[2]]) {
      const edges = incident.get(id);
      if (edges) edges.push(link);
      else incident.set(id, [link]);
    }
  }
  while (chars > max && brief.neighbours.length) {
    const gone = brief.neighbours.pop()!;
    dropped(gone, brief.neighbours.length);
    for (const link of incident.get(gone.urn) ?? []) {
      if (links.delete(link)) dropped(link, links.size);
    }
  }
  brief.links = [...links];
  for (const entries of [brief.recent, brief.openClaims]) {
    while (chars > max && entries.length) dropped(entries.pop(), entries.length);
  }
  while (chars > max && brief.alsoKnownAs.length) {
    const last = brief.alsoKnownAs.length - 1;
    const drop = brief.alsoKnownAs[last] === brief.urn ? last - 1 : last;
    if (drop < 0) break;
    dropped(brief.alsoKnownAs.splice(drop, 1)[0], brief.alsoKnownAs.length);
  }
  // Recheck the exact output before releasing it.
  const size = () => JSON.stringify(brief).length;
  if (size() > max && brief.card) {
    const { is, title } = brief.card;
    brief.card = {
      ...(typeof is === "string" ? { is } : {}),
      ...(typeof title === "string" ? { title: title.slice(0, 120) } : {}),
    };
    brief.truncated = true;
  }
  if (size() > max) {
    brief.card = null;
    brief.truncated = true;
  }
  if (size() > max) throw new RangeError("Brief identity does not fit");
  return brief;
}
