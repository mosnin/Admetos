import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Merge just this table into the product's existing schema.
export default defineSchema({
  mcpCommands: defineTable({
    orgId: v.string(),
    operation: v.string(),
    digest: v.string(),
    startedAt: v.number(),
    completedAt: v.union(v.number(), v.null()),
  }).index("by_operation", ["orgId", "operation"]).index("by_completion", ["completedAt"]),
});
