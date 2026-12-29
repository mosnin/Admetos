import { expect, it } from "vitest";
import { MCP_PILOT_READ_SCOPES } from "@admetos/contracts";
import { readFleet } from "./mcp-read-fleet.js";

const fleet = (sizes: number[]) => sizes.map((size, i) => ({
  app: "project-" + String(i).padStart(2, "0"),
  scope: MCP_PILOT_READ_SCOPES[i % MCP_PILOT_READ_SCOPES.length]!,
  names: Array.from({ length: size }, (_, j) => "record.get_" + String(j).padStart(2, "0")),
}));
const largest = () => fleet([53, ...Array<number>(11).fill(1)]);

it("attains the tight review budget at the 64-read, 12-app limit and rechecks each call on a second replica", async () => {
  const result = await readFleet(largest());
  expect(result).toEqual({ apps: 12, reads: 64, requests: 11, listings: 20, rechecked: 64,
    receipts: 64, excluded: 12, revoked: true });
}, 60_000);

it("meets both tight budgets at once with independent receipts and signed group checks on a second replica", async () => {
  const result = await readFleet(largest(), { maxRequests: 22, maxProductListings: 29, maxMixedGroups: 4 });
  expect(result).toEqual({ apps: 12, reads: 64, requests: 11, listings: 20, rechecked: 29,
    groups: 22, mixed: 4, receipts: 64, excluded: 12, revoked: true });
  if (process.env.MCP_GROUP_FLEET === "1") console.log("MCP_GROUP_FLEET " + JSON.stringify(result));
}, 60_000);

it("executes the frozen maximum preview under two concurrency caps and stops a second preview at revocation", async () => {
  const result = await readFleet(largest(), { maxRequests: 22, maxProductListings: 29, maxMixedGroups: 4 }, true);
  expect(result).toEqual({ apps: 12, reads: 64, requests: 11, listings: 20, rechecked: 29,
    groups: 22, mixed: 4, receipts: 64, excluded: 12, revoked: true, waves: 10, peakReads: 8, peakGroups: 3 });
  if (process.env.MCP_PLAN_FLEET === "1") console.log("MCP_PLAN_FLEET " + JSON.stringify(result));
}, 60_000);

it.each([0, 2, 4, 6, 8])("reaches each efficient choice with a cap of %i mixed groups", async cap => {
  const result = await readFleet(fleet(Array<number>(12).fill(2)), { maxMixedGroups: cap });
  expect(result).toEqual({ apps: 12, reads: 24, requests: 4, listings: 12, rechecked: 12 + cap / 2,
    groups: 12 - cap / 2, mixed: cap, receipts: 24, excluded: 12, revoked: true });
  if (process.env.MCP_GROUP_FLEET === "1") console.log("MCP_GROUP_FLEET " + JSON.stringify(result));
}, 60_000);
