import { expect, it } from "vitest";
import { admitsTool, type ToolPolicyDeclaration, type Scope } from "@admetos/contracts";
import { minimumScopes } from "../src/mcp-scope-plan.js";

function subsets<T>(items: T[]) {
  return Array.from({ length: 1 << items.length }, (_, mask) => items.filter((_, i) => mask & (1 << i)));
}

function productTool(name: string, scopes: Scope[]): ToolPolicyDeclaration {
  return { name, access: { scopes, principals: ["person"] }, effect: "read" };
}

it("matches an exhaustive admission oracle over all three-tool, three-scope relationships and ceilings", () => {
  const options = subsets<Scope>(["org:read", "context:read", "context:write"]);
  const nonempty = options.slice(1);
  let inspected = 0;
  let feasible = 0;
  for (const a of nonempty) for (const b of nonempty) for (const c of nonempty) {
    const products = [productTool("alpha", a), productTool("beta", b), productTool("gamma", c)];
    for (const tools of subsets(products)) for (const ceiling of options) {
      // Independent oracle. Enumerate all sets and use the runtime
      // policy function, without deriving a union in the test.
      const legal = options.filter(scopes => scopes.every(s => ceiling.includes(s)) &&
        tools.every(t => admitsTool(t, scopes, "person", "member")));
      const minimum = legal.filter(candidate => legal.every(other => candidate.every(scope => other.includes(scope))));
      inspected += options.length;
      const result = minimumScopes(tools, ceiling);
      if (!result) {
        if (legal.length) throw Error("Solver lost a legal selection");
        continue;
      }
      feasible++;
      const scopes = result.map(r => r.scope);
      if (minimum.length !== 1 || JSON.stringify(scopes) !== JSON.stringify(minimum[0])) {
        throw Error("The computed set differs from the unique least permission set");
      }
      for (const { scope, witness, count } of result) {
        const reduced = scopes.filter(s => s !== scope);
        const blocked = tools.filter(t => !admitsTool(t, reduced, "person", "member"));
        if (blocked.length !== count || blocked[0]?.name !== witness) throw Error("Incorrect necessity witness");
      }
    }
  }
  expect(inspected).toBe(175_616);
  // A ceiling of size k admits 2^k - 1 nonempty requirements per
  // selected tool. Unselected tools have seven possible declarations.
  expect(feasible).toBe(7 ** 3 + 3 * 8 ** 3 + 3 * 10 ** 3 + 14 ** 3);
});

it("never infers a scope from a name, an effect, absent access, an empty principal list or an empty declaration", () => {
  expect(minimumScopes([], ["context:read"])).toEqual([]);
  expect(minimumScopes([{ name: "read", effect: "read" }], ["org:read"])).toBeUndefined();
  expect(minimumScopes([productTool("read", [])], ["org:read"])).toBeUndefined();
  const invisible = productTool("read", ["org:read"]);
  invisible.access!.principals = [];
  expect(minimumScopes([invisible], ["org:read"])).toBeUndefined();
  const paid = productTool("list_cards", ["cards:pay"]);
  expect(minimumScopes([paid], ["org:read", "drive:read"])).toBeUndefined();
  expect(minimumScopes([paid], ["org:read", "cards:pay"])).toEqual([
    { scope: "cards:pay", witness: "list_cards", count: 1 },
  ]);
});

it("keeps one witness per scope for a full editor page and follows the order of the current ceiling", () => {
  const tools = Array.from({ length: 1_000 }, (_, i) => productTool("report_" + i, i % 2
    ? ["org:read", "context:read"] : ["context:read"]));
  expect(minimumScopes(tools, ["context:read", "context:write", "org:read"])).toEqual([
    { scope: "context:read", witness: "report_0", count: 1_000 },
    { scope: "org:read", witness: "report_1", count: 500 },
  ]);
});
