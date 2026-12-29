import {
  MCP_APPROVAL_RESPONSE_META, McpApprovalObservation, canonicalJson, currentMcpApproval, mcpApprovalBinding,
  mcpApprovalDeliveryId, mcpApprovalInspectionId, mcpDigest, mcpHeldMatch, type McpApprovalInspect,
  type McpApprovalProgress, type McpApprovalResume, type McpChangeRequest, type PendingApproval,
} from "@admetos/contracts";
import type { GatewayReply } from "./mcp-client.js";
import type { GatewayChangeResult, GatewayChangeReview } from "./mcp-change.js";
import { fields, freezeReview } from "./mcp-review-input.js";
import { record } from "./mcp-wire.js";

export type GatewayPendingChange = Extract<GatewayChangeResult, { status: "pending_approval" }>;
export type GatewayApprovalInspection =
  | { readonly status: "unconfirmed"; readonly reason: "transport" | "reply"; readonly canResume: false }
  | {
      readonly status: McpApprovalObservation["status"]; readonly canResume: boolean;
      readonly id: string; readonly tool: string; readonly expiresAt: string;
      readonly approvals?: Readonly<McpApprovalProgress>;
    };
export interface GatewayApprovalInput { pending: GatewayPendingChange; signal: AbortSignal; token: string }
export interface GatewayResumeInput { inspection: GatewayApprovalInspection; signal: AbortSignal; token: string }
export type GatewayResumeResult = Exclude<GatewayChangeResult, GatewayPendingChange>;

type Source = { signal: AbortSignal; token?: string };
type Send = (source: Source, params: { name: "admetos_approval"; arguments: Record<string, unknown> }) => Promise<GatewayReply>;
export interface DeliveryCheck {
  change: { name: string }; check: { app: string; details: { output?: string } };
}
interface Entry {
  ifHeldMatches: string; binding?: string; target: DeliveryCheck;
  requirements: Omit<McpApprovalProgress["needed"][number], "credited">[];
  sequence: number; spent: boolean;
}
type Ready = { pending: GatewayPendingChange; sequence: number; resume: McpApprovalResume };
const invalid = () => new TypeError("Use the original guarded hold and latest approved inspection on this host");
const tokenBinding = (pin: string, token?: string) => token ? mcpDigest(["admetos.hold-client/v1", pin, token]) : undefined;
const uncertain = (reason: "transport" | "reply") => Object.freeze({ status: "unconfirmed", reason, canResume: false } as const);

async function observation(
  response: GatewayReply, pending: GatewayPendingChange, entry: Entry, request: McpApprovalInspect,
) {
  const { result } = response;
  if (response.status !== 200 || response.error || response.receipt || !result || !record(result._meta) ||
      Object.keys(result._meta).some(k => /^com\.admetos(?:\/|$)/i.test(k) && k !== MCP_APPROVAL_RESPONSE_META) ||
      (result.isError !== undefined && result.isError !== false) ||
      !Array.isArray(result.content) || result.content.length !== 1 || !record(result.content[0]) ||
      result.content[0].type !== "text" || result.content[0].text !== JSON.stringify(result.structuredContent)) return;
  const parsed = McpApprovalObservation.safeParse(result.structuredContent);
  if (!parsed.success || canonicalJson(parsed.data) !== canonicalJson(result.structuredContent)) return;
  const row = parsed.data;
  if (row.id !== pending.approval.id || row.tool !== entry.target.change.name || row.expiresAt !== pending.approval.expiresAt ||
      (row.approvals && canonicalJson(row.approvals.needed.map(({ credited: _, ...v }) => v)) !== canonicalJson(entry.requirements)) ||
      result._meta[MCP_APPROVAL_RESPONSE_META] !== await mcpApprovalInspectionId(request, row)) return;
  const now = Date.now();
  if ((row.approvals && now >= Date.parse(row.expiresAt)) ||
      (row.ifApprovalMatches && !currentMcpApproval(row.ifApprovalMatches, now))) return;
  return row;
}

/** No raw proposal, nonce, token or voter reaches these host records.
 * A pending reply may be inspected repeatedly. Only its latest inspection
 * may be used, once per original reply, even if delivery is uncertain. */
export function createApprovalScope(
  send: Send, session: AbortSignal | undefined,
  source: (input: Source, session: boolean) => Source,
  decode: (target: DeliveryCheck, response: string, reply: GatewayReply) => GatewayResumeResult,
) {
  let entries = new WeakMap<GatewayPendingChange, Entry>();
  let ready = new WeakMap<GatewayApprovalInspection, Ready>();
  session?.addEventListener("abort", () => { entries = new WeakMap(); ready = new WeakMap(); }, { once: true });
  function active(pending: GatewayPendingChange, entry: Entry, sequence: number, context: Source) {
    context.signal.throwIfAborted();
    session?.throwIfAborted();
    if (entries.get(pending) !== entry || sequence !== entry.sequence) throw invalid();
  }

  return {
    async remember(
      pending: GatewayPendingChange, review: GatewayChangeReview, change: McpChangeRequest,
      raw: PendingApproval, context: Source,
    ) {
      const { tool, argumentsHash, obligations, traceId, receipt } = raw;
      if (!pending.requiresApprovalCheck || !review.check.requiresApprovalCheck || !change.requireApprovalCheck ||
          obligations.length > 10 || Date.parse(pending.approval.expiresAt) <= Date.now()) throw invalid();
      const ifHeldMatches = await mcpHeldMatch(await mcpApprovalBinding(change), {
        ...pending.approval, tool, argumentsHash, obligations, traceId, receipt,
      });
      const binding = await tokenBinding(ifHeldMatches, context.token);
      session?.throwIfAborted();
      context.signal.throwIfAborted();
      entries.set(pending, {
        ifHeldMatches, binding, sequence: 0, spent: false,
        target: { change: { name: tool }, check: { app: review.check.app, details: { output: review.check.details.output } } },
        requirements: obligations.map(({ count, approvers, role }) => ({ count, approvers, role })),
      });
    },

    discardApproval(pending: GatewayPendingChange) { entries.delete(pending); },

    async inspectApproval(input: Omit<GatewayApprovalInput, "token"> & Source): Promise<GatewayApprovalInspection> {
      const copy = fields(input, session ? ["signal", "pending"] : ["token", "signal", "pending"]);
      const { pending } = copy;
      const entry = entries.get(pending);
      if (!entry) throw invalid();
      const sequence = ++entry.sequence;
      const context = source(copy, !!session);
      if (entry.binding !== await tokenBinding(entry.ifHeldMatches, context.token)) throw invalid();
      active(pending, entry, sequence, context);
      const request: McpApprovalInspect = { mode: "inspect", id: pending.approval.id,
        ifHeldMatches: entry.ifHeldMatches, checkNonce: crypto.randomUUID() };
      let reply: GatewayReply;
      try { reply = await send(context, { name: "admetos_approval", arguments: request }); }
      catch { return uncertain("transport"); }
      try {
        const row = await observation(reply, pending, entry, request);
        active(pending, entry, sequence, context);
        if (!row) return uncertain("reply");
        const { ifApprovalMatches, approvalCheck: _, ...info } = row;
        const inspection = freezeReview({ ...info, canResume: !!ifApprovalMatches && !entry.spent });
        if (ifApprovalMatches && !entry.spent) ready.set(inspection, {
          pending, sequence, resume: { ...request, mode: "resume", ifApprovalMatches },
        });
        return inspection;
      } catch { return uncertain("reply"); }
    },

    async resumeChange(input: Omit<GatewayResumeInput, "token"> & Source): Promise<GatewayResumeResult> {
      const copy = fields(input, session ? ["signal", "inspection"] : ["token", "signal", "inspection"]);
      const state = ready.get(copy.inspection);
      const entry = state && entries.get(state.pending);
      if (!state || !entry || entry.spent || state.sequence !== entry.sequence) throw invalid();
      entry.spent = true;
      ready.delete(copy.inspection);
      const context = source(copy, !!session);
      const { resume } = state;
      const [binding, expected] = await Promise.all([
        tokenBinding(entry.ifHeldMatches, context.token), mcpApprovalDeliveryId(resume),
      ]);
      if (binding !== entry.binding || !currentMcpApproval(resume.ifApprovalMatches, Date.now())) throw invalid();
      active(state.pending, entry, state.sequence, context);
      let response: GatewayReply;
      try {
        response = await send(context, { name: "admetos_approval", arguments: resume });
        context.signal.throwIfAborted();
        session?.throwIfAborted();
      } catch { return { status: "unconfirmed", reason: "transport" }; }
      if (entries.get(state.pending) !== entry) return { status: "unconfirmed", reason: "reply" };
      try { return freezeReview(decode(entry.target, expected, response)); }
      catch { return { status: "unconfirmed", reason: "reply" }; }
    },
  };
}
