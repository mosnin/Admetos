import {
  internalMutationGeneric, internalQueryGeneric, type DataModelFromSchemaDefinition,
  type GenericQueryCtx, type MutationBuilder, type QueryBuilder,
} from "convex/server";
import { v } from "convex/values";
import { checkMcpCommandAddress, checkMcpCommandInput, MCP_COMPLETED_DAYS, type Admission } from "@admetos/sdk/mcp-commands";
import type { McpCommandEvidence } from "@admetos/contracts";
import type schema from "./schema.js";

type Data = DataModelFromSchemaDefinition<typeof schema>;
const internalMutation: MutationBuilder<Data, "internal"> = internalMutationGeneric;
const internalQuery: QueryBuilder<Data, "internal"> = internalQueryGeneric;
const address = { orgId: v.string(), operation: v.string() };
const write = { ...address, digest: v.string() };

async function find(db: GenericQueryCtx<Data>["db"], { orgId, operation }: { orgId: string; operation: string }) {
  checkMcpCommandAddress(operation, orgId);
  // A read of the full index range is part of the mutation. Concurrent
  // insertions contend on that range. Duplicate records must fail closed.
  const row = await db.query("mcpCommands")
    .withIndex("by_operation", q => q.eq("orgId", orgId).eq("operation", operation)).unique();
  if (row) {
    checkMcpCommandInput(row.digest);
    if (row.completedAt !== null && (!Number.isSafeInteger(row.completedAt) || row.completedAt <= 0)) {
      throw Error("Invalid command state");
    }
  }
  return row;
}

// Database work only. Convex may re-execute a mutation before committing
// it. External effects belong in the action after a confirmed "start".
export const reserve = internalMutation({
  args: write,
  handler: async ({ db }, args): Promise<Admission> => {
    checkMcpCommandInput(args.digest);
    const row = await find(db, args);
    if (row) {
      if (row.digest !== args.digest) return "conflict";
      return row.completedAt === null ? "submitted" : "complete";
    }
    await db.insert("mcpCommands", { ...args, startedAt: Date.now(), completedAt: null });
    return "start";
  },
});

export const complete = internalMutation({
  args: write,
  handler: async ({ db }, args) => {
    checkMcpCommandInput(args.digest);
    const row = await find(db, args);
    if (!row || row.digest !== args.digest || row.completedAt !== null) throw Error("MCP completion not recorded");
    await db.patch("mcpCommands", row._id, { completedAt: Date.now() });
    return null;
  },
});

export const observe = internalQuery({
  args: address,
  handler: async ({ db }, args): Promise<McpCommandEvidence> => {
    const row = await find(db, args);
    if (!row) return { operation: args.operation, state: "absent" };
    return { operation: args.operation, state: row.completedAt === null ? "submitted" : "complete", digest: row.digest };
  },
});

export const prune = internalMutation({
  args: {},
  handler: async ({ db }) => {
    const before = Date.now() - MCP_COMPLETED_DAYS * 86_400_000;
    const rows = await db.query("mcpCommands").withIndex("by_completion",
      q => q.gt("completedAt", 0).lt("completedAt", before)).take(1000);
    await Promise.all(rows.map(row => db.delete("mcpCommands", row._id)));
    return rows.length;
  },
});

// Only authenticated product actions call this internal mutation. Each
// mutation observes the whole ticket index range before insert. Never run
// the product read inside the retriable mutation. Spread cleanup over
// sixteen disjoint ranges selected by the first fingerprint digit.
export const redeem = internalMutation({
  args: { ticket: v.string(), expiresAt: v.number() },
  handler: async ({ db }, { ticket, expiresAt }): Promise<boolean> => {
    const now = Math.floor(Date.now() / 1000);
    if (!/^sha256:[a-f0-9]{64}$/.test(ticket) || !Number.isSafeInteger(expiresAt) ||
        expiresAt <= now || expiresAt > now + 65) return false;
    const known = await db.query("mcpReadRedemptions").withIndex("by_ticket", q => q.eq("ticket", ticket)).unique();
    if (known) return false;
    const bucket = ticket.charAt(7);
    const old = await db.query("mcpReadRedemptions")
      .withIndex("by_expiry", q => q.eq("bucket", bucket).lte("expiresAt", now - 600)).take(8);
    for (const row of old) await db.delete("mcpReadRedemptions", row._id);
    await db.insert("mcpReadRedemptions", { ticket, expiresAt, bucket });
    return true;
  },
});
