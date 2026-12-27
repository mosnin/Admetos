import { expect, it } from "vitest";
import {
  admitsTool, declarationTightens, effectiveDeclaration, mcpAccess, mcpAuthority, mcpBinding,
  ToolAccess, type McpProduct, type MemberRole, type Scope, type ToolPolicyDeclaration,
} from "../src/index.js";

const roles: MemberRole[] = ["member", "admin", "owner"];
const available = (mask: number) =>
  (["context:read", "org:read"] satisfies Scope[]).filter((_, i) => mask & (1 << i));

function declaration(actors: number, scopes: number, implicit = false): ToolPolicyDeclaration {
  const people = roles.filter((_, i) => actors & (1 << i));
  return {
    name: "get_record", effect: "read",
    access: ToolAccess.parse({
      scopes: available(scopes), principals: [...(people.length ? ["person"] : []), ...(actors & 8 ? ["agent"] : [])],
      ...(people.length && !implicit ? { personRoles: people } : {}),
    }),
  };
}

function decisions(tool: ToolPolicyDeclaration) {
  let bits = 0;
  for (let mask = 0; mask < 4; mask++) {
    const held = available(mask);
    for (const [i, role] of roles.entries()) {
      if (admitsTool(tool, held, "person", role)) bits |= 1 << (4 * mask + i);
    }
    if (admitsTool(tool, held, "agent", "agent")) bits |= 8 << (4 * mask);
  }
  return bits;
}

it("intersects every nonempty actor set and required scope set, including omitted role limits", () => {
  // Three person roles and an agent. Masks are independent of role names,
  // array order or spelling of the unrestricted person branch.
  const cases = [];
  for (let actor = 1; actor < 16; actor++) for (let need = 1; need < 4; need++) {
    for (const implicit of (actor & 7) === 7 ? [false, true] : [false]) {
      const tool = declaration(actor, need, implicit);
      let mask = 0;
      for (let held = 0; held < 4; held++) if ((need & held) === need) mask |= actor << (held * 4);
      expect(decisions(tool)).toBe(mask);
      cases.push({ actor, need, implicit, mask, tool });
    }
  }
  expect(cases).toHaveLength(51);
  const rows: number[] = [];
  for (const a of cases) for (const b of cases) {
    const effective = effectiveDeclaration(a.tool, b.tool);
    const actual = decisions(effective);
    const tightens = declarationTightens(a.tool, b.tool);
    if (actual !== (a.mask & b.mask) || tightens !== ((b.mask & ~a.mask) === 0) ||
        !ToolAccess.safeParse(effective.access).success) {
      throw Error(JSON.stringify({ a, b, effective, actual, tightens }));
    }
    rows.push(actual | (Number(tightens) << 16));
  }
  expect(rows).toHaveLength(2601);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_ROLES " + JSON.stringify({
    axes: cases.map(({ actor, need, implicit }) => [actor, need, implicit]), rows,
  }));
});

it("rejects ambiguous grants and role claims that cannot establish a named permission", () => {
  const scope = ["context:read"];
  for (const personRoles of [[], ["member", "admin", "member"], ["agent"], ["app"], ["superuser"], null, "owner"]) {
    expect(ToolAccess.safeParse({ scopes: scope, principals: ["person"], personRoles }).success).toBe(false);
  }
  expect(ToolAccess.safeParse({ scopes: scope, principals: ["agent"], personRoles: ["admin"] }).success).toBe(false);
  const owner = declaration(4, 1);
  for (const role of [undefined, null, "", "app", "agent", "member", "admin", "Owner", "admin,owner"]) {
    expect(admitsTool(owner, scope, "person", role)).toBe(false);
  }
  expect(admitsTool(owner, scope, "agent", "owner")).toBe(false);
  expect(admitsTool(owner, scope, "person", "owner")).toBe(true);
  expect(admitsTool(declaration(7, 1, true), scope, "person", "member")).toBe(true);
});

it("binds the audience to the installation, permit and saved choices while team editors see only people", async () => {
  const product: McpProduct = {
    id: "notes", mcp: "https://notes.example.com/mcp", scopes: available(1),
    tools: [declaration(4, 1), { ...declaration(8, 1), name: "agent_read" }],
  };
  const changed = { ...product, tools: [declaration(6, 1), product.tools[1]!] };
  const binding = await mcpBinding(product);
  expect(binding).not.toBe(await mcpBinding(changed));
  for (const tool of [undefined, "get_record"]) {
    expect(await mcpAuthority(product, tool)).not.toEqual(await mcpAuthority(changed, tool));
  }
  const selected = mcpAccess([{ version: 1, mode: "custom", graph: false, apps: [
    { app: "notes", binding, scopes: available(1), tools: ["get_record", "agent_read"] },
  ] }]);
  expect((await selected.apply(product, available(1)))?.tools).toHaveLength(2);
  expect((await selected.apply(product, available(1), "people"))?.tools.map(t => t.name)).toEqual(["get_record"]);
  expect((await selected.apply(product, available(1), "agent"))?.tools.map(t => t.name)).toEqual(["agent_read"]);
  expect(await selected.apply(product, available(1), "person")).toBeNull();
  expect(await selected.apply(product, available(1), "person", "admin")).toBeNull();
  expect((await selected.apply(product, available(1), "person", "owner"))?.tools.map(t => t.name)).toEqual(["get_record"]);
  expect(await selected.apply(changed, available(1), "person", "owner")).toBeNull();
});
