import type { DataModelFromSchemaDefinition, FunctionReference, GenericActionCtx } from "convex/server";
import type { Admission, McpCommands } from "@admetos/sdk/mcp-commands";
import type { McpReadRedemptions } from "@admetos/sdk/mcp";
import type { McpCommandEvidence } from "@admetos/contracts";
import type schema from "./schema.js";

type Read = { orgId: string; operation: string };
type Write = Read & { digest: string };
type Action = Pick<GenericActionCtx<DataModelFromSchemaDefinition<typeof schema>>, "runMutation" | "runQuery">;
type Ticket = { ticket: string; expiresAt: number };

export function convexMcpReadRedemptions(ctx: Pick<Action, "runMutation">, refs: {
  redeem: FunctionReference<"mutation", "internal", Ticket, boolean>;
}): McpReadRedemptions {
  return { redeem: (ticket, expiresAt) => ctx.runMutation(refs.redeem, { ticket, expiresAt }) };
}
type Internal = {
  reserve: FunctionReference<"mutation", "internal", Write, Admission>;
  complete: FunctionReference<"mutation", "internal", Write, null>;
  observe: FunctionReference<"query", "internal", Read, McpCommandEvidence>;
};

// Construct within the authenticated product action. Pass only the
// generated internal.mcpCommands references from this deployment.
export function convexMcpCommands(ctx: Action, refs: Internal): Required<McpCommands> {
  return {
    reserve: (operation, digest, orgId) => ctx.runMutation(refs.reserve, { operation, digest, orgId }),
    async complete(operation, digest, orgId) { await ctx.runMutation(refs.complete, { operation, digest, orgId }); },
    observe: (operation, orgId) => ctx.runQuery(refs.observe, { operation, orgId }),
  };
}
