import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  MCP_INHERIT, MCP_STATELESS_VERSION, McpBoundary, McpClientRules, McpOAuthTicketApproval,
  compareMcpBoundaries, mcpAccess, mcpBinding, mcpClientAllowed, mcpFixedReadInputs,
  type McpConnection, type McpProduct,
} from "../src/index.js";

const digest = "sha256:" + "1".repeat(64);
const pin = { id: "host", binding: digest };
const alias = { id: "other", binding: digest };
const changed = { id: "host", binding: "sha256:" + "2".repeat(64) };
const product: McpProduct = {
  id: "drive", scopes: ["drive:read", "drive:write"], mcp: "https://drive.example.org/mcp",
  protocolVersion: MCP_STATELESS_VERSION,
  tools: [
    { name: "list", effect: "read", access: { principals: ["person"], scopes: ["drive:read"] } },
    { name: "create", effect: "write", access: { principals: ["person"], scopes: ["drive:write"] } },
  ],
};
const boundary = { version: 1, mode: "custom", graph: false, expiresAt: Math.floor(Date.now() / 1000) + 600,
  apps: [{ app: "drive", tools: ["list"], binding: await mcpBinding(product), scopes: ["drive:read"] }] };
const inputs = (await mcpFixedReadInputs('{"drive_list":{}}', ["drive_list"], crypto.randomUUID()))!;
const approval = McpOAuthTicketApproval.parse({ boundary, tickets: { v: 1, inputs, readListDigest: digest } });
const fixed = { ...boundary, fixedReadListDigest: digest, fixedReadInputs: inputs };
const once = McpBoundary.parse({ ...fixed, readGrantLimit: 1, oncePerTool: true });
const pooled = McpBoundary.parse({ ...fixed, readGrantLimit: 1 });
const strict = McpClientRules.parse({ oauth: "all", keys: true, approved: [], agents: false, specialists: false,
  requireKeyTickets: true, requireOAuthTickets: true });

it("requires committed tickets and preserves dormant changes without broadening a key block", () => {
  for (const flag of ["requireKeyTickets", "requireOAuthTickets"]) {
    for (const v of [false, null, 0, 1, "true"]) expect(McpClientRules.safeParse({ ...strict, [flag]: v }).success).toBe(false);
  }
  expect(McpClientRules.safeParse({ ...strict, keys: false }).success).toBe(false);
  for (const requiresSelection of [true, false]) {
    for (const selected of [undefined, MCP_INHERIT, McpBoundary.parse(boundary), McpBoundary.parse(fixed), pooled, once]) {
      expect(mcpClientAllowed(strict, { kind: "key", requiresSelection }, undefined, selected))
        .toBe(requiresSelection && selected === once);
    }
  }
  const off = McpBoundary.parse({ ...MCP_INHERIT, mode: "off", clients: strict });
  const block = McpBoundary.parse({ version: 1, mode: "off", clients: {
    ...strict, oauth: "approved", keys: false, requireKeyTickets: undefined, requireOAuthTickets: undefined,
  } });
  expect(compareMcpBoundaries("workspace", off, block)).toMatchObject({ relation: "equivalent",
    ticketRules: { mayExpand: ["oauth"], mayReduce: ["keys"] } });
});

it.runIf(process.env.MCP_PERSONAL_TICKET_GRID === "1")("compares every ordered pair of personal admission sets and projects product and graph access", async () => {
  const credentialSets: { setting: McpBoundary; allowed: number }[] = [];
  const trace: number[] = [];
  type Case = { via?: McpConnection; selected: McpBoundary; eligible: boolean; limited?: boolean };
  for (let mask = 0; mask < 128; mask++) {
    const bit = (i: number) => !!(mask & (1 << i));
    for (const keys of ["block", "tickets", "any"]) {
      const clients = McpClientRules.parse({
        oauth: bit(0) ? "approved" : "all", ...(bit(1) && { requireDpop: true }),
        ...(bit(2) && { requireOAuthTickets: true }), approved: [...(bit(3) ? [pin] : []), ...(bit(4) ? [alias] : [])],
        specialists: bit(5), agents: bit(6), keys: keys !== "block", ...(keys === "tickets" && { requireKeyTickets: true }),
      });
      const setting = { ...MCP_INHERIT, clients };
      const cases: Case[] = [
        { selected: MCP_INHERIT, eligible: false },
        { selected: MCP_INHERIT, via: { kind: "agent" }, eligible: bit(6) },
        { selected: MCP_INHERIT, via: { kind: "specialist" }, eligible: bit(5) },
        { selected: MCP_INHERIT, via: { kind: "key" }, eligible: keys === "any" },
        ...[McpBoundary.parse(boundary), McpBoundary.parse(fixed), pooled, once].map((selected, i) =>
          ({ selected, via: { kind: "key" as const, requiresSelection: true },
            eligible: keys === "any" || (keys === "tickets" && i === 3), limited: true })),
      ];
      for (const registration of [undefined, pin, alias, changed]) for (const dpop of [false, true]) {
        const reviewed = registration === pin && bit(3) || registration === alias && bit(4);
        const eligible = (!bit(0) || reviewed) && (!bit(1) || !!registration && dpop);
        const oauth = { kind: "oauth" as const, dpop, registration };
        cases.push({ via: oauth, selected: MCP_INHERIT, eligible: eligible && !bit(2) },
          { via: { ...oauth, approval }, selected: MCP_INHERIT, eligible, limited: true });
      }
      let allowed = 0;
      for (const [index, { via, selected, eligible, limited }] of cases.entries()) {
        const ok = mcpClientAllowed(clients, via, undefined, selected);
        if (ok !== eligible) throw Error("admission " + JSON.stringify({ mask, keys, index, ok }));
        if (ok) allowed |= 1 << index;
        for (let phase = 0; phase < 8; phase++) {
          const required = !!(phase & 1);
          const paused = !!(phase & 2);
          const disabled = !!(phase & 4);
          const parent = McpBoundary.parse({ version: 1, mode: disabled ? "off" : "inherit",
            ...(paused && { safety: "paused" }), ...(required && { requireSelection: true }) });
          const access = mcpAccess([setting, parent], selected, via);
          const visible = eligible && !disabled && !paused && (!required || !!limited);
          const agent = via?.kind === "agent";
          const tools = (await access.apply(product, product.scopes, agent ? "agent" : "person"))?.tools ?? [];
          const actual = Number(access.graph) + 2 * Number(tools.some(t => t.name === "list")) +
            4 * Number(tools.some(t => t.name === "create"));
          const expected = !visible ? 0 : agent ? 1 : limited ? 2 : 7;
          if (actual !== expected) throw Error("projection " + JSON.stringify({ mask, keys, index, phase, actual, expected }));
          trace.push(actual);
        }
      }
      credentialSets.push({ setting, allowed });
    }
  }
  const counts = { equivalent: 0, mixed: 0, narrower: 0, broader: 0 };
  const allPairs: number[] = [];
  for (const before of credentialSets) for (const after of credentialSets) {
    const extra = after.allowed & ~before.allowed;
    const fewer = before.allowed & ~after.allowed;
    const expected = extra ? fewer ? "mixed" : "broader" : fewer ? "narrower" : "equivalent";
    const { relation } = compareMcpBoundaries("workspace", before.setting, after.setting);
    if (relation !== expected) throw Error("transition " + JSON.stringify({ before, after, expected, relation }));
    counts[relation]++;
    allPairs.push(["equivalent", "broader", "narrower", "mixed"].indexOf(relation));
  }
  const hash = (values: number[]) => createHash("sha256").update(Uint8Array.from(values)).digest("hex");
  expect(credentialSets.length).toBe(384);
  expect(trace.length).toBe(73728);
  expect(allPairs.length).toBe(147456);
  console.log("MCP_PERSONAL_TICKETS " + JSON.stringify({ admitted: credentialSets.map(x => x.allowed),
    projections: trace.length, transitions: allPairs.length, counts, projectionHash: hash(trace), transitionHash: hash(allPairs) }));
}, 120_000);
