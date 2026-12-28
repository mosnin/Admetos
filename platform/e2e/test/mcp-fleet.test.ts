import { expect, it } from "vitest";
import { MCP_PILOT_READ_SCOPES } from "@admetos/contracts";
import { readFleet } from "./mcp-read-fleet.js";

it("attains the tight review budget at the 64-read, 12-app limit and rechecks each call on a second replica", async () => {
  const result = await readFleet(Array.from({ length: 12 }, (_, i) => ({
    app: "project-" + String(i).padStart(2, "0"),
    scope: MCP_PILOT_READ_SCOPES[i % MCP_PILOT_READ_SCOPES.length]!,
    names: Array.from({ length: i ? 1 : 53 }, (_, j) => "record.get_" + String(j).padStart(2, "0")),
  })));
  expect(result).toEqual({ apps: 12, reads: 64, requests: 11, listings: 20, rechecked: 64,
    receipts: 64, excluded: 12, revoked: true });
}, 60_000);
