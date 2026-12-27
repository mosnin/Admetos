import { expect, it } from "vitest";
import {
  compareMcpBoundaries, MCP_INHERIT, McpClientRules, mcpAccess, mcpClientAllowed,
  type McpConnection, type McpBoundary,
} from "../src/index.js";

const first = { id: "host", binding: "sha256:" + "1".repeat(64) };
const second = { id: "host", binding: "sha256:" + "2".repeat(64) };
const alias = { id: "another", binding: first.binding };
const routes: (McpConnection | undefined)[] = [
  undefined, { kind: "agent" }, { kind: "key" }, { kind: "specialist" },
  ...[undefined, first, second, alias].flatMap(registration => [false, true].map(dpop =>
    ({ kind: "oauth" as const, registration, dpop }))),
];

it("matches independent proof, review and non-OAuth decisions including every policy change", () => {
  const checks: { setting: McpBoundary; allowed: number }[] = [];
  const observed: string[] = [];
  for (let mask = 0; mask < 128; mask++) {
    const bit = (n: number) => Boolean(mask & 1 << n);
    const client = McpClientRules.parse({
      keys: bit(0), agents: bit(1), specialists: bit(2), ...(bit(3) && { requireDpop: true }),
      oauth: bit(4) ? "approved" : "all",
      approved: [...(bit(5) ? [first] : []), ...(bit(6) ? [alias] : [])],
    });
    const setting = { ...MCP_INHERIT, clients: client };
    const expected = [
      false, bit(1), bit(0), bit(2),
      !bit(3) && !bit(4), !bit(3) && !bit(4),
      !bit(3) && (!bit(4) || bit(5)), !bit(4) || bit(5),
      !bit(3) && !bit(4), !bit(4),
      !bit(3) && (!bit(4) || bit(6)), !bit(4) || bit(6),
    ];
    let allowed = 0;
    for (const [i, route] of routes.entries()) {
      const decision = mcpClientAllowed(client, route);
      if (decision !== expected[i] || mcpAccess([setting], MCP_INHERIT, route).graph !== decision) {
        throw Error(`Unexpected decision for route ${i} under setting ${mask}`);
      }
      if (decision) allowed |= 1 << i;
    }
    observed.push(allowed.toString(16));
    checks.push({ setting, allowed });
  }
  checks.push({ setting: MCP_INHERIT, allowed: (1 << routes.length) - 1 });
  for (const a of checks) for (const b of checks) {
    const more = b.allowed & ~a.allowed;
    const less = a.allowed & ~b.allowed;
    const actual = compareMcpBoundaries("workspace", a.setting, b.setting);
    const relation = more ? less ? "mixed" : "broader" : less ? "narrower" : "equivalent";
    if (actual.relation !== relation || !!actual.mayExpand.length !== !!more || !!actual.mayReduce.length !== !!less) {
      throw Error(JSON.stringify({ a, b, actual, relation }));
    }
  }
  expect(checks.length ** 2).toBe(16641);
  if (process.env.MCP_EVIDENCE) console.log("MCP_CLIENT_PROOF " + JSON.stringify(observed));
});

it("rejects ambiguous sender-proof rules", () => {
  const base = { keys: true, agents: false, specialists: true, oauth: "all", approved: [] };
  for (const value of [0, 1, "true", null, false]) {
    expect(McpClientRules.safeParse({ ...base, requireDpop: value }).success).toBe(false);
  }
  expect(McpClientRules.safeParse({ ...base, requireDPoP: true }).success).toBe(false);
});
