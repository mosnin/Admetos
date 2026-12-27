import { z } from "zod";
import { OperationKey } from "./application.js";
import { CellLayout } from "./geometry.js";
import { AppId, Slug } from "./ids.js";

// Even if every old and new copy can run at once, all fleet aggregates
// remain exact safe integers. The individual caps are positive on a live gate.
export const MAX_FLEET_SPLITS = 65_536;
const copies = z.number().int().min(0).max(1_000_000);
const positive = z.number().int().positive();
const cap = positive.max(1_000_000_000);
const profile = z.strictObject({
  layout: CellLayout,
  limits: z.strictObject({ total: cap, perWorkspace: cap, perCell: cap }),
});
const group = z.strictObject({
  name: Slug,
  copies: copies.positive(),
  handoff: z.enum(["exclusive", "overlap"]),
  before: profile.nullable(),
  after: profile.nullable(),
});

/**
 * All concurrently possible gates for one independent budget. Each group
 * represents interchangeable slots. Exclusive replacement requires confirmed
 * retirement of the old gate, including work that has not yet been routed.
 * This description cannot attest to the actual process inventory.
 */
export const FleetWindow = z.strictObject({
  fleetVersion: z.literal(1),
  appId: AppId,
  domain: Slug,
  reference: OperationKey,
  budget: z.strictObject({
    layout: CellLayout,
    limits: z.strictObject({ total: positive, perWorkspace: positive, perCell: positive }),
  }),
  expected: z.strictObject({ before: copies, after: copies }),
  groups: z.array(group).min(1).max(256),
}).superRefine((window, ctx) => {
  if (ctx.issues.length) return;
  const names = new Set<string>();
  let before = 0, after = 0, splits = 0;
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  for (const g of window.groups) {
    if (names.has(g.name)) issue("Duplicate gate group");
    names.add(g.name);
    if (!g.before && !g.after) issue("Unoccupied gate group");
    if (g.before) { before += g.copies; splits += g.before.layout.splits.length; }
    if (g.after) { after += g.copies; splits += g.after.layout.splits.length; }
    if (g.before && g.after) {
      const a = g.before.layout, b = g.after.layout;
      if (a.revision > b.revision) issue("A replacement cannot reverse a layout revision");
      if (a.revision === b.revision) {
        const other = new Set(b.splits);
        if (a.depth !== b.depth || a.splits.length !== b.splits.length || a.splits.some((s) => !other.has(s))) {
          issue("A changed layout needs a later revision");
        }
      }
    }
  }
  if (before !== window.expected.before || after !== window.expected.after) issue("Unexpected fleet inventory");
  if (splits > MAX_FLEET_SPLITS) issue("Too many explicit splits in local layouts");
});
export type FleetWindow = z.infer<typeof FleetWindow>;
