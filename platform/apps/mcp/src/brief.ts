import { MCP_GRAPH_BRIEF } from "@admetos/contracts";

/**
 * `admetos_brief` (ADR 0067): everything the workspace knows about one record,
 * in one answer small enough to put in front of a model. Pure: the gateway
 * reads the node and its neighbourhood from the Graph at the event bus, and
 * this shapes and bounds them.
 */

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

/** A neighbourhood as the Graph answers it (`GET /v1/graph/neighbours`). */
export interface GraphNeighbourhood {
  root: string;
  nodes: { id: string; urns: string[]; card?: Record<string, unknown>; depth: number }[];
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
export const MAX_BRIEF_CHARS = 16_000;
/** Depth of the neighbourhood a brief reads, and the most nodes it asks for. */
export const BRIEF_DEPTH = MCP_GRAPH_BRIEF.depth;
export const BRIEF_NODES = MCP_GRAPH_BRIEF.limit;

/**
 * Shape a node and its neighbourhood into a brief no longer than `max`
 * characters of JSON. When it is too long, the farthest neighbours go first
 * (and the links that name them), then the oldest events, then open claims,
 * then other names; if the record's own card is still too long it is cut to
 * its kind and a short title. The result never exceeds `max`.
 */
export function assembleBrief(node: GraphNodeView, around: GraphNeighbourhood | null, openUrl: (urn: string) => string, max = MAX_BRIEF_CHARS): Brief {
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

  const size = () => JSON.stringify(brief).length;
  while (size() > max && brief.neighbours.length) {
    const gone = brief.neighbours.pop()!;
    brief.links = brief.links.filter(([f, , t]) => f !== gone.urn && t !== gone.urn);
    brief.truncated = true;
  }
  while (size() > max && brief.recent.length) {
    brief.recent.pop();
    brief.truncated = true;
  }
  while (size() > max && brief.openClaims.length) {
    brief.openClaims.pop();
    brief.truncated = true;
  }
  while (size() > max && brief.alsoKnownAs.length) {
    brief.alsoKnownAs.pop();
    brief.truncated = true;
  }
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
  return brief;
}
