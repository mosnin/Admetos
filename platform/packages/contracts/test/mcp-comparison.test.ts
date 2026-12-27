import { expect, it } from "vitest";
import {
  MCP_INHERIT, McpBoundary, compareMcpBoundaries, mcpAccess, mcpBinding,
  type McpProduct, type Scope, type McpClientRules,
} from "../src/index.js";

const scopes: Scope[] = ["drive:read", "drive:write"];
const tools = ["find", "list"];
const a = "sha256:" + "a".repeat(64);
const b = "sha256:" + "b".repeat(64);
const grant = { app: "drive", tools, scopes, binding: a };
const full = { version: 1, mode: "custom", graph: true, apps: [grant] } as const;
const all: McpClientRules = { keys: true, specialists: true, agents: true, approved: [], oauth: "all" };
const closed: McpClientRules = { keys: false, specialists: false, agents: false, approved: [], oauth: "approved" };
const pin = (binding: string) => ({ id: "row", binding });
const modes: McpBoundary[] = [
  { version: 1, mode: "off" }, MCP_INHERIT,
  ...[true, false].flatMap(graph => [
    [], [grant], [{ ...grant, binding: b }], [{ ...grant, tools: ["find"] }],
    [{ ...grant, scopes: ["drive:write"] as Scope[] }], [grant, { ...grant, app: "notes" }],
  ].map(apps => ({ ...full, graph, apps }))),
];

// Independently enumerate possible requests. Include future catalog entries,
// unresolved connection context, an unreviewed OAuth client and the same
// client id at two different registrations. One bit per request.
function requests(x: McpBoundary, parent: boolean) {
  if (x.mode === "off") return 0n;
  let allowed = 0n;
  let bit = 1n;
  for (const time of [0, 1, 2]) {
    for (const condition of [false, true]) {
      // condition denotes an enrolled connection for a parent, and an
      // enrollment requirement for an individual rule.
      const enrolled = parent ? !x.requireSelection || condition : !condition || x.mode === "custom";
      for (const via of ["keys", "agents", "specialists", a, b, "other", "unknown"]) {
        const c = x.clients;
        const route = !c || (via === "keys" || via === "agents" || via === "specialists"
          ? c[via] : via !== "unknown" && (c.oauth === "all" || c.approved.some(p => p.binding === via)));
        const enabled = time < (x.expiresAt ?? Infinity) && enrolled && route;
        if (enabled && (x.mode === "inherit" || x.graph)) allowed |= bit;
        bit <<= 1n;
        for (const app of ["drive", "notes", "future"]) {
          for (const binding of [a, b]) {
            for (const tool of tools) {
              for (const scope of scopes) {
                if (enabled && (x.mode === "inherit" || x.apps.some(g => g.app === app && g.binding === binding &&
                  g.tools.includes(tool) && g.scopes.includes(scope)))) allowed |= bit;
                bit <<= 1n;
              }
            }
          }
        }
      }
    }
  }
  return allowed;
}

it("matches finite set differences for every ordered pair of saved settings", () => {
  const clients = [
    undefined, all, closed, { ...all, agents: false }, { ...all, specialists: false }, { ...all, keys: false },
    { ...closed, approved: [pin(a)] }, { ...closed, approved: [pin(b)] }, { ...all, approved: [pin(a)] },
  ];
  let checked = 0;
  for (const parent of [true, false]) {
    const policies = modes.flatMap(mode => (mode.mode === "off" ? [undefined] : [undefined, 1, 2]).flatMap(expiresAt =>
      (parent ? [true, undefined] : [undefined]).flatMap(requireSelection => (parent ? clients : [undefined]).map(client => {
        const rule = McpBoundary.parse({ ...mode, ...(expiresAt && { expiresAt }), requireSelection, clients: client });
        return { rule, bits: requests(rule, parent) };
      }))));
    for (const old of policies) for (const next of policies) {
      const x = compareMcpBoundaries(parent ? "workspace" : "key", old.rule, next.rule);
      const increases = (next.bits & ~old.bits) !== 0n;
      const decreases = (old.bits & ~next.bits) !== 0n;
      const expected = increases ? decreases ? "mixed" : "broader" : decreases ? "narrower" : "equivalent";
      if (x.relation !== expected || !!x.mayExpand.length !== increases || !!x.mayReduce.length !== decreases) {
        throw Error(JSON.stringify({ expected, x, old: old.rule, next: next.rule }));
      }
      checked++;
    }
  }
  expect(checked).toBe(720 ** 2 + 40 ** 2);
});

it("flags equal counts with a different version, tool, scope, callback or deadline", () => {
  const one = McpBoundary.parse({ ...full, expiresAt: 100, clients: { ...closed, approved: [pin(a)] },
    apps: [{ ...grant, tools: ["find"], scopes: ["drive:read"] }] });
  const two = McpBoundary.parse({ ...full, expiresAt: 101, clients: { ...closed, approved: [pin(b)] },
    apps: [{ ...grant, binding: b, tools: ["list"], scopes: ["drive:write"] }] });
  expect(compareMcpBoundaries("workspace", one, two)).toEqual({
    relation: "mixed", mayExpand: ["bindings", "oauth", "scopes", "time", "tools"],
    mayReduce: ["bindings", "oauth", "scopes", "tools"],
  });
  expect(() => compareMcpBoundaries("team", one, two)).toThrow(/Invalid selection/);
});

it("a custom connection can both narrow a list and satisfy a saved gate in the live evaluator", async () => {
  const product: McpProduct = { id: "drive", mcp: "https://drive.example.org/mcp", scopes, tools: [
    { name: "find", effect: "read" }, { name: "list", effect: "read" },
  ] };
  const individual = McpBoundary.parse({ ...full, apps: [{ ...grant, tools: ["find"], binding: await mcpBinding(product) }] });
  const gated = [{ ...MCP_INHERIT, requireSelection: true as const }];
  expect(await mcpAccess(gated, MCP_INHERIT).apply(product, scopes)).toBeNull();
  expect((await mcpAccess(gated, individual).apply(product, scopes))?.tools).toHaveLength(1);
  expect((await mcpAccess([], MCP_INHERIT).apply(product, scopes))?.tools).toHaveLength(2);
  expect(compareMcpBoundaries("agent", MCP_INHERIT, individual)).toEqual({
    relation: "mixed", mayExpand: ["selected"], mayReduce: ["catalog"],
  });
  expect(compareMcpBoundaries("team", MCP_INHERIT, individual).relation).toBe("narrower");
});
it("retains independent product and client decisions when counts happen to agree", () => {
  const fields = ["enrollment", "time", "oauth", "graph", "apps", "bindings", "tools", "scopes", "keys", "agents", "specialists"];
  const policy = (mask: number): McpBoundary => ({
    ...full, ...(!(mask & 1) && { requireSelection: true }),
    expiresAt: mask & 2 ? 101 : 100,
    clients: {
      ...closed, approved: [pin(mask & 4 ? b : a)],
      keys: !!(mask & 256), agents: !!(mask & 512), specialists: !!(mask & 1024),
    },
    graph: !!(mask & 8),
    apps: [
      { ...grant, binding: mask & 32 ? b : a, tools: [mask & 64 ? "list" : "find"],
        scopes: [mask & 128 ? "drive:write" : "drive:read"] },
      ...(mask & 16 ? [{ ...grant, app: "notes" }] : []),
    ],
  });
  const base = policy(0);
  const observed: string[] = [];
  for (let mask = 0; mask < 2 ** fields.length; mask++) {
    const { mayExpand } = compareMcpBoundaries("workspace", base, policy(mask));
    const wanted = fields.filter((_, index) => mask & (1 << index)).sort();
    if (mayExpand.join() !== wanted.join()) throw new Error("Incorrect expansion reasons at mask " + mask);
    observed.push(mayExpand.length ? "1" : "0");
  }
  if (process.env.MCP_EVIDENCE) console.log("MCP_COMPARISON " + JSON.stringify({ fields, observed: observed.join("") }));
});
