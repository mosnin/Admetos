import { expect, it } from "vitest";
import {
  MCP_INHERIT, MCP_STATELESS_VERSION, McpBoundary, compareMcpBoundaries, mcpAccess, mcpBinding, mcpGraphSelection,
  type McpProduct, type McpSafety, type Scope, type ToolPolicyDeclaration,
} from "../src/index.js";

const access = (scope: Scope) => ({ principals: ["person", "agent"] as ("person" | "agent")[], scopes: [scope] });
const scopes: Scope[] = ["context:read", "connections:use", "research:read", "context:write", "drive:read"];
const basic = { name: "public_notes", effect: "read", access: access("context:read") } satisfies ToolPolicyDeclaration;
const mixed = { ...basic, name: "mixed", access: access("connections:use") };
const tools: ToolPolicyDeclaration[] = [
  basic, mixed, { ...basic, name: "paid", access: access("research:read") },
  { ...basic, name: "write", effect: "write" }, { name: "legacy", effect: "read" },
  { ...basic, name: "send", effect: "external" }, { ...basic, name: "secrets", areas: ["secrets"] },
  { ...basic, name: "destroy", effect: "destructive" }, { ...basic, name: "risk", irreversible: true },
  { ...basic, name: "elevated", access: access("context:write") },
  { ...basic, name: "quiet", access: { ...access("drive:read"), personRoles: ["owner"], principals: ["person"] } },
];
const product: McpProduct = {
  id: "notes", mcp: "https://notes.example.org/mcp", scopes, tools, protocolVersion: MCP_STATELESS_VERSION,
};
const grant = { app: product.id, binding: await mcpBinding(product), scopes, tools: tools.map(t => t.name) };
const chosen = (): McpBoundary => ({ version: 1, mode: "custom", graph: true, apps: [grant] });
const choices = ["paused", "basic", "reads", undefined] as const;
function rule(safety?: McpSafety, base = MCP_INHERIT) {
  return McpBoundary.parse({ ...base, ...(safety && { safety }) });
}

it("retains a reversible product restriction independently of enrollment, graph and expiry", async () => {
  const read = rule("reads", chosen());
  expect(mcpGraphSelection(read)).toEqual([]);
  expect(mcpAccess([read]).restricted).toBe(true);
  for (const kind of ["person", "agent"] as const) {
    const visible = await mcpAccess([read]).apply(product, scopes, kind, "member");
    expect(visible).toEqual({ scopes: scopes.slice(0, 2), tools: [basic, mixed], restricted: true });
    expect(await mcpAccess([rule("basic")]).apply(product, scopes, kind, "member"))
      .toEqual({ scopes: scopes.slice(0, 1), tools: [basic], restricted: true });
    expect(await mcpAccess([read]).apply({ ...product, protocolVersion: undefined }, scopes, kind, "member")).toBeNull();
    expect(await mcpAccess([read]).apply({ ...product, mcp: "https://other.example.org" }, scopes, kind, "member")).toBeNull();
    expect(await mcpAccess([rule("reads")]).apply({ ...product, protocolVersion: undefined }, scopes, kind, "member")).toBeNull();
  }
  const owner = await mcpAccess([read]).apply(product, scopes, "person", "owner");
  expect(owner?.tools.map(t => t.name)).toEqual(["public_notes", "mixed", "quiet"]);
  const gate = { ...rule("reads"), requireSelection: true } as const;
  expect(mcpAccess([gate], rule("reads")).candidates).toEqual([]);
  expect((await mcpAccess([gate], read).apply(product, scopes, "person", "member"))?.tools).toHaveLength(2);
  expect(mcpAccess([read, { version: 1, mode: "inherit", expiresAt: 10 }]).candidates).toEqual([]);
  for (const safety of ["", null, "normal", 1, false, "resume", "READS", "pause"]) {
    expect(McpBoundary.safeParse({ ...MCP_INHERIT, safety }).success).toBe(false);
  }
});

it("orders the four levels in a receipt comparison, including hidden graph and saved app choices", () => {
  for (const [i, a] of choices.entries()) for (const [j, b] of choices.entries()) {
    for (const target of ["workspace", "team", "person", "agent", "key", "client"] as const) {
      for (const base of [MCP_INHERIT, chosen()]) {
        const change = compareMcpBoundaries(target, rule(a, base), rule(b, base));
        expect(change.relation).toBe(i === j ? "equivalent" : i < j ? "broader" : "narrower");
        expect(change.mayExpand.length > 0).toBe(i < j);
      }
    }
  }
});

it("checks all safety combinations with enrollment, policy, explicit selection, binding, time and scope", async () => {
  const write = { name: "edit", effect: "write", access: access("context:write") } satisfies ToolPolicyDeclaration;
  const app = { ...product, tools: [basic, mixed, write] };
  const permit = { ...grant, tools: app.tools.map(t => t.name), binding: await mcpBinding(app) };
  const blocked = { oauth: "approved", keys: false, agents: false, specialists: false, approved: [] } as const;
  const other = { ...app, mcp: "https://other.example.org/mcp" };
  const rank = [rule("paused"), rule("basic"), rule("reads"), rule()];
  const catalog = choices.map(safety => rule(safety, { version: 1, mode: "custom", graph: true, apps: [permit] }));
  let answers = "";
  // Two bits per layer, workspace through connection, then six independent
  // switches. This oracle has no dependency on the implementation rank.
  for (let bits = 0; bits < 1 << 14; bits++) {
    const [workspace, team, person, client] = [0, 2, 4, 6].map(i => (bits >> i) & 3) as [number, number, number, number];
    const enroll = !!(bits & 256), deny = !!(bits & 512), select = !!(bits & 1024);
    const changed = !!(bits & 2048), expired = !!(bits & 4096), trim = !!(bits & 8192);
    const parent: McpBoundary = {
      mode: "inherit", version: 1, safety: choices[workspace],
      ...(enroll && { requireSelection: true as const }), ...(deny && { clients: { ...blocked, approved: [] } }),
      ...(expired && { expiresAt: 1000 }),
    };
    const parents = [parent, rank[team]!, rank[person]!];
    if (bits & 1) parents.reverse();
    const result = mcpAccess(parents, select ? catalog[client] : rank[client], { kind: "oauth" });
    const current = await result.apply(changed ? other : app, trim ? scopes.slice(1) : scopes, "person", "member");
    const names = current?.tools.map(t => t.name) ?? [];
    const mask = Number(names.includes("public_notes")) + 2 * Number(names.includes("mixed")) +
      4 * Number(names.includes("edit")) + 8 * Number(result.graph);
    const level = Math.min(workspace, team, person, client);
    const live = !(expired || deny || (enroll && !select));
    const expected = (live && level === 3 ? 8 : 0) |
      (live && (!changed || !select) ? [0, 1, 3, 7][level]! & (trim ? 6 : 7) : 0);
    if (mask !== expected || (level < 3 && current && (!current.restricted || current.scopes.length !== names.length))) {
      throw Error("Unexpected safety decision at " + bits);
    }
    answers += mask.toString(16);
  }
  expect(answers).toHaveLength(16_384);
  if (process.env.MCP_SAFETY_AUDIT === "1") console.log("MCP_SAFETY " + JSON.stringify({ answers }));
}, 60_000);
