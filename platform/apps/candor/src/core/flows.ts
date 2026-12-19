// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * The access flow: the steps an outside reviewer goes through between asking
 * for evidence and holding a grant. A flow is a directed graph; edges carry
 * optional conditions (`src/core/expr.ts`) over the request's state. The
 * interpreter is deterministic: the first edge, in order, whose condition
 * holds is taken. Validation guarantees a start node, no dangling edges,
 * every node reachable, an exit from every non-terminal node with an
 * unconditional fallback, and no unconditional cycle.
 *
 * Changes from Atrium: the node set is closed to `request_access`,
 * `verify_email`, `agreement`, `await_approval`, `grant` and `end`
 * (no forms, rooms, redirects or free-text messages, so a flow cannot send a
 * reviewer off Candor's origin or render authored markup); `grant` and `end`
 * are the only terminals; the state is the request's, not a form's; and a
 * flow that reaches `grant` without passing `verify_email` is refused,
 * because every guest proves an address (ADR 0078 decision 9).
 */
import { z } from "zod";
import { evaluate, exprSchema } from "./expr.js";

export const NODE_TYPES = ["request_access", "verify_email", "agreement", "await_approval", "grant", "end"] as const;
export type NodeType = (typeof NODE_TYPES)[number];
const TERMINAL: ReadonlySet<NodeType> = new Set(["grant", "end"]);

const nodeId = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);

export const flowNodeSchema = z
  .object({
    id: nodeId,
    type: z.enum(NODE_TYPES),
    title: z.string().max(200).optional(),
  })
  .strict();
export type FlowNode = z.infer<typeof flowNodeSchema>;

export const flowEdgeSchema = z.object({ from: nodeId, to: nodeId, when: exprSchema.optional() }).strict();
export type FlowEdge = z.infer<typeof flowEdgeSchema>;

export const flowSchema = z
  .object({
    id: z.string().min(1).max(64),
    start: nodeId,
    nodes: z.array(flowNodeSchema).min(1).max(50),
    edges: z.array(flowEdgeSchema).max(200),
  })
  .strict();
export type FlowDefinition = z.infer<typeof flowSchema>;

/** What the interpreter knows about one access request. No address: only its domain. */
export interface FlowState {
  requested: boolean;
  emailVerified: boolean;
  /** The NDA revision the guest accepted; 0 when none. */
  ndaAccepted: number;
  /** The workspace's current NDA revision; an `agreement` node needs this one. */
  ndaRevision: number;
  approved: boolean;
  /** The highest tier among the evidence asked for. */
  tier: "public" | "nda" | "approval";
  emailDomain: string | null;
}

export function emptyState(ndaRevision = 1): FlowState {
  return { requested: false, emailVerified: false, ndaAccepted: 0, ndaRevision, approved: false, tier: "nda", emailDomain: null };
}

function outEdges(flow: FlowDefinition): Map<string, FlowEdge[]> {
  const out = new Map<string, FlowEdge[]>();
  for (const e of flow.edges) out.set(e.from, [...(out.get(e.from) ?? []), e]);
  return out;
}

export function validateFlow(input: unknown): { ok: true; flow: FlowDefinition } | { ok: false; issues: string[] } {
  const parsed = flowSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const flow = parsed.data;
  const issues: string[] = [];
  const byId = new Map<string, FlowNode>();
  for (const n of flow.nodes) {
    if (byId.has(n.id)) issues.push(`duplicate node "${n.id}"`);
    byId.set(n.id, n);
  }
  if (!byId.has(flow.start)) issues.push(`start node "${flow.start}" does not exist`);
  for (const e of flow.edges) {
    if (!byId.has(e.from)) issues.push(`edge from unknown node "${e.from}"`);
    if (!byId.has(e.to)) issues.push(`edge to unknown node "${e.to}"`);
    const from = byId.get(e.from);
    if (from && TERMINAL.has(from.type)) issues.push(`terminal node "${e.from}" cannot have outgoing edges`);
  }
  if (issues.length) return { ok: false, issues };

  const out = outEdges(flow);
  for (const n of flow.nodes) {
    if (TERMINAL.has(n.type)) continue;
    const edges = out.get(n.id) ?? [];
    if (edges.length === 0) issues.push(`node "${n.id}" has no exit`);
    else if (edges.every((e) => e.when)) issues.push(`node "${n.id}" needs a fallback edge without a condition`);
  }
  const seen = new Set<string>();
  const stack = [flow.start];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of out.get(id) ?? []) stack.push(e.to);
  }
  for (const n of flow.nodes) if (!seen.has(n.id)) issues.push(`node "${n.id}" is unreachable`);
  // A cycle made only of fallback edges would loop forever.
  const fallbackNext = new Map<string, string>();
  for (const [from, edges] of out) {
    const fb = edges.find((e) => !e.when);
    if (fb) fallbackNext.set(from, fb.to);
  }
  for (const n of flow.nodes) {
    const visited = new Set<string>();
    let cur: string | undefined = n.id;
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      cur = fallbackNext.get(cur);
    }
    if (cur === n.id) {
      issues.push(`unconditional cycle through "${n.id}"`);
      break;
    }
  }
  // Every path to a grant passes an address check.
  const unverified = new Set<string>();
  const walk = [flow.start];
  while (walk.length) {
    const id = walk.pop()!;
    if (unverified.has(id)) continue;
    const node = byId.get(id)!;
    if (node.type === "verify_email") continue;
    unverified.add(id);
    if (node.type === "grant") issues.push(`grant node "${id}" is reachable without verify_email`);
    for (const e of out.get(id) ?? []) walk.push(e.to);
  }
  return issues.length ? { ok: false, issues } : { ok: true, flow };
}

function edgeCtx(s: FlowState) {
  return { tier: s.tier, email_domain: s.emailDomain, email_verified: s.emailVerified, approved: s.approved, nda_accepted: s.ndaAccepted };
}

/** Can the request move past this node? Terminals are never passed. */
export function nodeSatisfied(node: FlowNode, s: FlowState): boolean {
  switch (node.type) {
    case "request_access":
      return s.requested;
    case "verify_email":
      return s.emailVerified;
    case "agreement":
      return s.ndaRevision > 0 && s.ndaAccepted >= s.ndaRevision;
    case "await_approval":
      return s.approved;
    default:
      return false;
  }
}

/** Walk from the start through every satisfied node; return the node the request waits on (or the terminal reached) and the trail. */
export function resolveCurrent(flow: FlowDefinition, s: FlowState): { node: FlowNode; path: string[] } {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const out = outEdges(flow);
  let node = byId.get(flow.start)!;
  const path = [node.id];
  for (let steps = 0; steps < flow.nodes.length + 1; steps++) {
    if (TERMINAL.has(node.type) || !nodeSatisfied(node, s)) return { node, path };
    const ctx = edgeCtx(s);
    const next = (out.get(node.id) ?? []).find((e) => !e.when || evaluate(e.when, ctx));
    if (!next) return { node, path };
    node = byId.get(next.to)!;
    path.push(node.id);
  }
  throw new Error("flow did not converge");
}

/**
 * The default: ask, prove the address, accept the NDA, then a person
 * approves anything in the `approval` tier; `nda`-tier evidence is granted
 * once the NDA is accepted.
 */
export function defaultFlow(): FlowDefinition {
  return {
    id: "default",
    start: "request",
    nodes: [
      { id: "request", type: "request_access" },
      { id: "verify", type: "verify_email" },
      { id: "nda", type: "agreement" },
      { id: "approval", type: "await_approval" },
      { id: "grant", type: "grant" },
    ],
    edges: [
      { from: "request", to: "verify" },
      { from: "verify", to: "nda" },
      { from: "nda", to: "approval", when: { op: "eq", path: "tier", value: "approval" } },
      { from: "nda", to: "grant" },
      { from: "approval", to: "grant" },
    ],
  };
}
