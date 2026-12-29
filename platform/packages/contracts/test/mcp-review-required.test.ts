import { expect, it } from "vitest";
import {
  MCP_INHERIT, MCP_STATELESS_VERSION, McpBoundary, compareMcpBoundaries, mcpAccess,
  mcpAuthority, mcpBinding, mcpDigest, mcpExchangeTools, validReviewGrant,
  type McpDestinationGrant, type McpProduct, type Scope, type ToolPolicyDeclaration,
} from "../src/index.js";

const requirement = { requireChangeReview: true } as const;
const constrained = { ...MCP_INHERIT, ...requirement };
const scopes: Scope[] = ["context:read", "context:write"];
const read: ToolPolicyDeclaration = {
  name: "get", effect: "read", access: { scopes: ["context:read"], principals: ["person"] },
};
const change: ToolPolicyDeclaration = {
  name: "put", effect: "write", access: { scopes: ["context:write"], principals: ["person"], personRoles: ["owner"] },
};
const app: McpProduct = {
  id: "notes", mcp: "https://notes.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, scopes, tools: [read, change],
};
const control = await mcpDigest("fixture");
const layer = (n: boolean) => n ? constrained : MCP_INHERIT;

it("accepts only an explicit restriction and reports its removal even under disconnected or paused rules", () => {
  for (const v of [false, null, 0, 1, "false", "true", "", {}, []]) {
    expect(McpBoundary.safeParse({ ...MCP_INHERIT, requireChangeReview: v }).success).toBe(false);
  }
  for (const kind of ["workspace", "team", "person", "client", "agent", "key"] as const) {
    for (const base of [MCP_INHERIT, { version: 1, mode: "off" }, { ...MCP_INHERIT, safety: "paused" }] as const) {
      const limit = McpBoundary.parse({ ...base, ...requirement });
      const require = compareMcpBoundaries(kind, base, limit);
      const remove = compareMcpBoundaries(kind, limit, base);
      expect(require.mayExpand).toEqual([]);
      expect(require.underlying).toMatchObject({ identical: true, relaxesSafety: false });
      expect(remove.underlying).toMatchObject({ identical: true, relaxesSafety: true });
      if (base === MCP_INHERIT) {
        expect(require.mayReduce).toEqual(["directChanges"]);
        expect(remove.mayExpand).toEqual(["directChanges"]);
      }
    }
  }
});

it("excludes legacy, credential and misdeclared read tools while preserving graph and ordinary read gates", async () => {
  const access = mcpAccess([constrained]);
  const apply = (product: McpProduct) => access.apply(product, scopes, "person", "owner");
  expect(access.graph).toBe(true);
  expect(await apply({ ...app, protocolVersion: undefined })).toBeNull();
  expect(await apply({ ...app, tools: [read, { ...change, access: undefined }] })).toBeNull();
  for (const unsupported of [
    { ...change, credential: true as const }, { ...read, credential: true as const },
    { ...read, irreversible: true as const }, { ...read, areas: ["secrets" as const] },
  ]) {
    const product = { ...app, tools: [read, { ...unsupported, name: "other" }] };
    expect(validReviewGrant({ ...product, ...requirement })).toBe(false);
    expect(await apply(product)).toEqual({ tools: [read], scopes: ["context:read"], restricted: true, ...requirement });
  }
  expect(validReviewGrant({ ...app, ...requirement })).toBe(true);
  expect(validReviewGrant({ ...app, tools: [], ...requirement })).toBe(false);
  expect(validReviewGrant({ ...app, requireChangeReview: false } as unknown as McpDestinationGrant)).toBe(false);
  for (const via of [{ kind: "agent" }, { kind: "key" }, { kind: "oauth" }, { kind: "specialist" }] as const) {
    const a = mcpAccess([MCP_INHERIT, ...Array(32).fill(constrained)], MCP_INHERIT, via);
    const b = mcpAccess([MCP_INHERIT], constrained, via);
    expect(await a.apply(app, scopes)).toEqual(await b.apply(app, scopes));
    expect(b.requireChangeReview && a.requireChangeReview).toBe(true);
  }
});

it("checks the complete action rule interaction table", async () => {
  const products = [app, { ...app, tools: [read, { ...change, credential: true as const }] }];
  const grants = await Promise.all(products.map(async p => ({ app: p.id, binding: await mcpBinding(p), scopes, tools: ["get", "put"] })));
  const blocked = { oauth: "approved", keys: false, agents: false, specialists: false, approved: [] } as const;
  const safety = ["paused", "basic", "reads", undefined] as const;
  let answers = "";
  const tally: Record<string, number> = {};
  for (let mask = 0; mask < 65536; mask++) {
    const fact = (i: number) => !!(mask & (1 << i));
    const level = (mask >> 4) & 3;
    const graph = fact(6), role = fact(7), scope = fact(8), chosen = fact(9), credential = fact(10);
    const definition = fact(11), sent = fact(12), same = fact(13), live = fact(14), client = fact(15);
    const product = products[+credential]!;
    const grant = grants[+credential]!;
    const connection: McpBoundary = {
      version: 1, mode: "custom", graph, ...(fact(3) && requirement), ...(live ? {} : { expiresAt: 1 }),
      apps: [{ ...grant, tools: chosen ? grant.tools : ["get"], binding: same ? grant.binding : control }],
    };
    const parents: McpBoundary[] = [
      { ...layer(fact(0)), safety: safety[level], ...(!client && { clients: { ...blocked, approved: [] } }) },
      layer(fact(1)), layer(fact(2)),
    ];
    if (graph) parents.reverse();
    const access = mcpAccess(parents, connection, { kind: "oauth" });
    const grantRow = await access.apply(product, scope ? scopes : ["context:read"], "person", role ? "owner" : "member");
    const required = !!(mask & 15);
    let dispatch = false;
    if (grantRow?.tools.some(t => t.name === change.name)) {
      const entry = { ...product, ...grantRow };
      const presented = { ...entry, requireChangeReview: sent ? true as const : undefined };
      const [expected, claim] = await Promise.all([mcpAuthority(entry, "put"), mcpAuthority(presented, "put")]);
      const eligible = mcpExchangeTools(entry, {
        ...claim, purpose: "call", tool: "put", effect: "write", request: control, ...(definition && { definition: control }),
      });
      dispatch = claim.authority === expected.authority && eligible?.length === 1;
    }
    const row = +access.graph + 2 * Number(!!grantRow?.tools.some(t => t.name === "get")) +
      4 * Number(!!grantRow?.tools.some(t => t.name === "put")) + 8 * Number(dispatch);
    const open = live && client;
    const readAllowed = open && same && level > 0;
    const action = readAllowed && level === 3 && role && scope && chosen && !(required && credential);
    const permit = action && sent === required && (definition ? !credential : !required);
    if (access.requireChangeReview !== required ||
        row !== +(open && graph && level === 3) + 2 * +readAllowed + 4 * +action + 8 * +permit) {
      throw Error("Unexpected route result at " + mask);
    }
    const hex = row.toString(16);
    answers += hex;
    tally[hex] = (tally[hex] ?? 0) + 1;
  }
  expect(answers.length).toBe(65536);
  if (process.env.MCP_REVIEW_REQUIREMENT === "1") console.log("MCP_REVIEW_REQUIREMENT " +
    JSON.stringify({ cases: answers.length, tally, digest: await mcpDigest(answers) }));
}, 60_000);
