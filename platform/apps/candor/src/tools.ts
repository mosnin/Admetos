import { MCP_TOOL_SCOPES_META, type ToolPolicyDeclaration } from "@admetos/contracts";
import type { Principal } from "./auth.js";
import type { Outcome } from "./errors.js";
import { EVIDENCE_STATUSES, EVIDENCE_TIERS, RESTRICTED_TIERS, type EvidenceService } from "./evidence.js";

/**
 * The one registry of Candor's MCP tools (ADR 0078 decision 8): `tools/list`
 * answers from it and the manifest's `mcp.tools` is its declarations, a test
 * holding the two equal. Names are declared without the prefix; the gateway
 * federates them as `candor_<name>`.
 *
 * No tool returns document bytes, a signed URL or a Drive link, and no tool
 * approves, decides or edits policy. Every declaration says its `output`
 * explicitly: evidence metadata is written by the workspace's own people, so
 * it is `trusted`; tools that return what an outsider wrote (M4, M5) say
 * `untrusted`.
 */
export interface ToolContext {
  caller: Principal;
  /** The gateway's policy receipt for this call (`admetos-receipt-id`), a reference to record and never an authority. */
  receipt: string | null;
}

export interface ToolServices {
  evidence: EvidenceService;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  declaration: ToolPolicyDeclaration;
  run(s: ToolServices, ctx: ToolContext, args: Record<string, unknown>): Promise<Outcome<unknown>>;
}

/** What every tool needs: Candor's agent scope (`auth.agents.scopes`). */
export const TOOL_SCOPE = "drive:app";

const evidenceRef = { type: "string", description: "The evidence item's URN (urn:admetos:candor:evidence:ev_...).", maxLength: 256 };

export const TOOLS: ToolDef[] = [
  {
    name: "evidence_list",
    description: "List the workspace's security evidence: title, tier (public, nda, approval), validity dates and status. Metadata only; never the file's bytes or a link to them.",
    inputSchema: {
      type: "object",
      properties: {
        tier: { type: "string", enum: [...EVIDENCE_TIERS], description: "Only items of this tier." },
        status: { type: "string", enum: [...EVIDENCE_STATUSES], description: "Only items in this state." },
        cursor: { type: "string", maxLength: 200, description: "The cursor a previous page answered, for the next one." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    declaration: { name: "evidence_list", effect: "read", output: "trusted" },
    run: (s, ctx, a) => s.evidence.list(ctx.caller, a),
  },
  {
    name: "evidence_get",
    description: "Read one evidence item's metadata: its tier, validity dates, status and the Company OS documents it is evidence of. Never the bytes.",
    inputSchema: { type: "object", properties: { evidence: evidenceRef }, required: ["evidence"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    declaration: { name: "evidence_get", effect: "read", output: "trusted" },
    run: (s, ctx, a) => s.evidence.get(ctx.caller, a.evidence),
  },
  {
    name: "evidence_set_tier",
    description:
      "Change who may see an evidence item: public (on the published trust page, no grant), nda (after an emailed code and the NDA) or approval (also a person's decision). Lowering to public publishes it. Answers the tier it replaced, which puts it back.",
    inputSchema: {
      type: "object",
      properties: { evidence: evidenceRef, tier: { type: "string", enum: [...EVIDENCE_TIERS], description: "The new tier." } },
      required: ["evidence", "tier"],
      additionalProperties: false,
    },
    // Not destructive, and the previous tier puts it back; one of its values publishes to outsiders, so it is
    // declared external (ADR 0025: what is declared is checked strictly) whatever the value.
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    declaration: {
      name: "evidence_set_tier",
      effect: "external",
      target: { argument: "evidence" },
      cardinality: { records: 1 },
      facts: [{ name: "tier", argument: "tier", type: "enum", values: [...EVIDENCE_TIERS] }],
      // Taken back by restricting to the tier it replaced: undoing a publish needs no second publish. Undoing a
      // tightening would loosen, which only this external tool does, so that undo fails and a person decides.
      compensation: { tool: "evidence_restrict_tier", arguments: { evidence: "/arguments/evidence", tier: "/result/previousTier" } },
      observe: { tool: "evidence_get", arguments: { evidence: "/arguments/evidence" }, fields: { "/result/tier": "/arguments/tier" } },
      output: "trusted",
    },
    run: (s, ctx, a) => s.evidence.setTier(ctx.caller, a.evidence, a.tier),
  },
  {
    name: "evidence_restrict_tier",
    description:
      "Make an evidence item harder to reach, never easier: from public to nda or approval, or from nda to approval. A tier that would loosen it is refused (use evidence_set_tier, which the workspace's policy checks as publishing). Answers the tier it replaced.",
    inputSchema: {
      type: "object",
      properties: { evidence: evidenceRef, tier: { type: "string", enum: [...RESTRICTED_TIERS], description: "The new, stricter tier." } },
      required: ["evidence", "tier"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    declaration: {
      name: "evidence_restrict_tier",
      effect: "write",
      target: { argument: "evidence" },
      cardinality: { records: 1 },
      facts: [{ name: "tier", argument: "tier", type: "enum", values: [...RESTRICTED_TIERS] }],
      // Its inverse would loosen the item, which is external: a person takes it back with evidence_set_tier.
      compensation: "manual",
      output: "trusted",
    },
    run: (s, ctx, a) => s.evidence.setTier(ctx.caller, a.evidence, a.tier, { restrictOnly: true }),
  },
];

/** What the manifest's `mcp.tools` must equal. */
export function toolDeclarations(): ToolPolicyDeclaration[] {
  return TOOLS.map((t) => t.declaration);
}

/** The tools as `tools/list` answers them, each naming the scope it needs so the gateway lists it only to a token that holds it. */
export function listedTools() {
  return TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations, _meta: { [MCP_TOOL_SCOPES_META]: [TOOL_SCOPE] } }));
}
