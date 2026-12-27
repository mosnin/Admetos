import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { record } from "@admetos/sdk/mcp-wire";
import { IDEMPOTENCY_META, UNTRUSTED_INPUT_META, mcpDigest } from "@admetos/contracts";
import type { AnswerType } from "./core/questionnaire.js";

/**
 * LLM drafting, behind a port and off by default (ADR 0078 decision 13).
 *
 * The deterministic matcher drafts every review. Only when an owner or admin
 * has opted the workspace in (`org_settings.llm_opt_in`) and a person asks
 * for it does Candor hand the questions the matcher could not answer to a
 * `Drafter`. What the drafter receives is exactly `DraftRequest`: the
 * questions' own text, section and type, the workspace's approved answers
 * (text and citation URNs) and nothing else. There is no field for bytes,
 * a Drive URN's content, a signed URL, a title of a piece of evidence or a
 * reviewer's identity, so the port cannot carry them; test/drafting.test.ts
 * holds that, and that Drive is never read while drafting.
 *
 * What comes back is a proposal, never an answer: every draft goes through
 * the same cite-or-reject check as a person's (`src/reviews.ts`), an uncited
 * or unresolvable draft becomes `needs_human`, and a person approves every
 * item before anything leaves the workspace.
 *
 * The production adapter is the drafting agent reached through the Admetos
 * MCP gateway (`gatewayDrafter`): the call is an agent's tool call, so Govern
 * decides it, the budget applies and the gateway labels the questions as
 * text from outside the workspace (ADR 0040). It needs an agent token for
 * the gateway, which only Govern can have minted (ADR 0011); until a
 * drafting agent is registered for Candor, the composition root wires no
 * drafter and opted-in drafting answers `service_unavailable`.
 */
export interface DraftQuestion {
  itemId: string;
  section: string;
  text: string;
  answerType: AnswerType;
  options?: string[];
}

export interface DraftSource {
  answerId: string;
  version: number;
  question: string;
  text: string;
  /** URNs only: Company OS documents and Candor evidence records, never their content. */
  citations: string[];
}

export interface DraftRequest {
  org: string;
  reviewId: string;
  questions: DraftQuestion[];
  library: DraftSource[];
}

export interface Draft {
  itemId: string;
  text: string;
  citations: string[];
}

export type DraftOutcome = { ok: true; drafts: Draft[]; receipt: string | null } | { ok: false; code: "unavailable" | "refused"; message: string };

export interface Drafter {
  draft(req: DraftRequest): Promise<DraftOutcome>;
}

/** The most questions sent in one call, and the most approved answers sent with them. */
export const DRAFT_LIMITS = { questions: 50, library: 200, text: 8000, citations: 19 } as const;

/** Keep only what a drafter may answer with: known items, bounded text, URN-shaped citations. */
export function sanitizeDrafts(raw: unknown, itemIds: ReadonlySet<string>): Draft[] {
  if (!Array.isArray(raw)) return [];
  const out: Draft[] = [];
  const seen = new Set<string>();
  for (const d of raw.slice(0, DRAFT_LIMITS.questions)) {
    if (!d || typeof d !== "object") continue;
    const { itemId, text, citations } = d as { itemId?: unknown; text?: unknown; citations?: unknown };
    if (typeof itemId !== "string" || !itemIds.has(itemId) || seen.has(itemId)) continue;
    if (typeof text !== "string" || !text.trim()) continue;
    const cites = Array.isArray(citations) ? citations.filter((c): c is string => typeof c === "string" && /^urn:admetos:[a-z0-9-]+:[a-z_]+:[A-Za-z0-9_.~-]+$/.test(c) && c.length <= 256) : [];
    seen.add(itemId);
    out.push({ itemId, text: text.trim().slice(0, DRAFT_LIMITS.text), citations: [...new Set(cites)].slice(0, DRAFT_LIMITS.citations) });
  }
  return out;
}

/**
 * The drafting agent through the MCP gateway: one `tools/call` of `tool` at
 * the workspace's gateway endpoint with an agent token, the request as the
 * arguments and the drafts as the structured result. Govern's receipt id is
 * kept as a reference on the review items it drafted, never as an authority.
 */
export function gatewayDrafter(opts: { endpoint(org: string): string; tool: string; agentToken(org: string): Promise<string>; fetch: typeof fetch }): Drafter {
  return {
    async draft(req) {
      let reply;
      try {
        const client = createGatewayClient({ url: opts.endpoint(req.org), fetch: opts.fetch, client: { name: "admetos-candor", version: "1" } });
        const args = { reviewId: req.reviewId, questions: req.questions, library: req.library };
        reply = await client.request({
          token: await opts.agentToken(req.org), signal: AbortSignal.timeout(60_000), id: 1, method: "tools/call",
          params: { name: opts.tool, arguments: args, _meta: {
            // One intent per review input. A retry must not bill twice.
            [IDEMPOTENCY_META]: await mcpDigest(["candor.draft/v1", req.org, opts.tool, args]),
            [UNTRUSTED_INPUT_META]: { since: new Date().toISOString(), app: "candor", tool: "review_get" },
          } },
        });
      } catch {
        return { ok: false, code: "unavailable", message: "the drafting agent did not answer" };
      }
      if (reply.status === 401 || reply.status === 403 || reply.error) return { ok: false, code: "refused", message: "the gateway refused the drafting agent" };
      const result = reply.result;
      if (!result) return { ok: false, code: "unavailable", message: "the gateway's answer was not a tool result" };
      const content = record(result.structuredContent) ? result.structuredContent : undefined;
      if (result.isError || content?.status === "pending_approval") return { ok: false, code: "refused", message: "the workspace's policy did not let the drafting agent run" };
      const ids = new Set(req.questions.map((q) => q.itemId));
      return { ok: true, drafts: sanitizeDrafts(content?.drafts, ids), receipt: reply.receipt ?? null };
    },
  };
}
