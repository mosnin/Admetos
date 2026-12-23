import { z } from "zod";
import {
  ResidentId,
  ResidentSpec,
  RESIDENT_TRANSITIONS,
  budgetProblems,
  ProposalUrn,
} from "@admetos/contracts";
import { residentsClient } from "@admetos/sdk/agents";

const version = z.number().int().positive();
const spec = ResidentSpec.refine((s) => !budgetProblems(s.budget).length);
const command = z.discriminatedUnion("op", [
  z.object({ op: z.literal("list") }),
  z.object({ op: z.literal("create"), key: z.string().uuid(), spec }),
  z.object({ op: z.literal("update"), id: ResidentId, version, spec }),
  z.object({
    op: z.literal("move"),
    id: ResidentId,
    version,
    move: z.enum(RESIDENT_TRANSITIONS),
  }),
  z.object({
    op: z.literal("summon"),
    id: ResidentId,
    note: z.string().trim().max(2000).optional(),
  }),
  z.object({ op: z.literal("turns"), id: ResidentId }),
  z.object({ op: z.literal("proposals"), id: ResidentId }),
  z.object({
    op: z.literal("decide"),
    id: ResidentId,
    proposal: ProposalUrn,
    decision: z.enum(["accept", "dismiss"]),
  }),
]);
export class RefusedCommand extends Error {}
// The host remains authoritative for ownership, version, permission and budget.
// The browser supplies neither a bearer nor a URL.
export function agentCommands(
  token: () => Promise<string>,
  send?: typeof fetch,
) {
  const api = residentsClient({ token, fetch: send });
  return async (input: unknown, subject: string, manager: boolean) => {
    const parsed = command.safeParse(input);
    if (!parsed.success) throw new RefusedCommand();
    const c = parsed.data;
    if (
      "spec" in c &&
      (c.spec.owner.kind === "person" ? c.spec.owner.sub !== subject : !manager)
    )
      throw new RefusedCommand();
    switch (c.op) {
      case "list":
        return api.list();
      case "create":
        return api.create(c.spec, c.key);
      case "update":
        return api.update(c.id, c.spec, c.version);
      case "move":
        return api.move(c.id, c.move, c.version);
      case "turns":
        return api.turns(c.id, 100);
      case "summon":
        return api.summon(c.id, c.note);
      case "proposals":
        return api.proposals(c.id);
      case "decide":
        return api.decide(c.id, c.proposal, c.decision);
    }
  };
}
