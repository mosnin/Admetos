import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Merge these private tables into the product's existing schema.
export default defineSchema({
  mcpReadRedemptions: defineTable({
    ticket: v.string(), expiresAt: v.number(), bucket: v.string(),
  }).index("by_ticket", ["ticket"]).index("by_expiry", ["bucket", "expiresAt"]),
  mcpCommands: defineTable({
    orgId: v.string(),
    operation: v.string(),
    digest: v.string(),
    startedAt: v.number(),
    completedAt: v.union(v.number(), v.null()),
  }).index("by_operation", ["orgId", "operation"]).index("by_completion", ["completedAt"]),
});
