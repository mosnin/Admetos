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
}, 60_000);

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

it("compares the lifetime grant ceiling independently of tools and time and confines it to fixed keys", async () => {
  const scopes: Scope[] = ["drive:read", "drive:app"];
  const grant = { app: "drive", tools, scopes, binding: a };
  const product: McpProduct = {
    id: "drive", mcp: "https://drive.example.org/mcp", scopes, tools: [
      { name: "list", access: { scopes: ["drive:read"], principals: ["person", "agent"] }, effect: "read" },
      { name: "find", access: { scopes: ["drive:read"], principals: ["person"] }, effect: "read" },
      { name: "update", access: { scopes: ["drive:app"], principals: ["person"] }, effect: "write" },
    ],
  };
  const binding = await mcpBinding(product);
  const base = { version: 1, mode: "custom", graph: false, apps: [{ ...grant, binding }] };
  const limit = (readGrantLimit?: number) => McpBoundary.parse({ ...base, readGrantLimit });
  for (const a of [1, 3, 10_000, undefined]) for (const b of [1, 3, 10_000, undefined]) {
    const grow = (b ?? Infinity) > (a ?? Infinity);
    const shrink = (b ?? Infinity) < (a ?? Infinity);
    expect(compareMcpBoundaries("key", limit(a), limit(b))).toEqual({
      relation: grow ? "broader" : shrink ? "narrower" : "equivalent",
      mayExpand: grow ? ["readGrants"] : [], mayReduce: shrink ? ["readGrants"] : [],
    });
  }
  const one = limit(1);
  const less = McpBoundary.parse({ ...base, readGrantLimit: 2, apps: [{ ...grant, binding, tools: ["find"] }] });
  expect(compareMcpBoundaries("key", one, less)).toEqual({
    relation: "mixed", mayExpand: ["readGrants"], mayReduce: ["tools"],
  });
  for (const scope of ["team", "person", "workspace", "agent", "client"] as const) {
    expect(() => compareMcpBoundaries(scope, one, MCP_INHERIT)).toThrow(/Invalid selection/);
  }
  for (const input of [
    ...[0, -1, 1.1, 10_001, "1", null, true].map(readGrantLimit => ({ ...base, readGrantLimit })),
    { ...one, graph: true }, { ...one, apps: [] }, { ...one, requireSelection: true },
    { ...one, apps: [{ ...grant, scopes: ["wallet:charge"] }] },
    { ...one, apps: [{ ...grant, scopes: ["drive:read", "drive:write"] }] },
    { ...one, apps: [{ ...grant, tools: Array.from({ length: 65 }, (_, i) => "read" + i) }] },
  ]) expect(McpBoundary.safeParse(input).success).toBe(false);
  const via = { kind: "key" as const, requiresSelection: true };
  for (const access of [
    mcpAccess([], one), mcpAccess([one], one, via), mcpAccess([], one, { kind: "key" }),
    mcpAccess([], one, { kind: "agent" }), mcpAccess([{ version: 1, mode: "off" }], one, via),
  ]) {
    expect(access.candidates).toEqual([]);
    expect(access.graph).toBe(false);
    expect(await access.apply(product, scopes, "person", "owner")).toBeNull();
  }
  const candidate = mcpAccess([], McpBoundary.parse({ ...one, apps: [{ ...grant, binding, tools: [...tools, "update"] }] }), via);
  expect(candidate.readGrantLimit).toBe(1);
  expect(await candidate.apply(product, scopes, "agent")).toBeNull();
  expect((await candidate.apply(product, scopes, "person", "owner"))?.tools.map(t => t.name)).toEqual(["list", "find"]);
  const proof = { ...base, fixedReadListDigest: a, expiresAt: Math.floor(Date.now() / 1000) + 90 };
  const exact = { ...proof, fixedReadInputs: { v: 1, nonce: crypto.randomUUID(), hashes: [a, b] }, readGrantLimit: 2 };
  const pooled = McpBoundary.parse(exact);
  const once = McpBoundary.parse({ ...exact, oncePerTool: true });
  const single = McpBoundary.parse({ ...exact, readGrantLimit: 1 });
  expect(compareMcpBoundaries("key", pooled, once)).toEqual({
    relation: "narrower", mayExpand: [], mayReduce: ["readGrants"],
  });
  expect(compareMcpBoundaries("key", once, pooled)).toEqual({
    relation: "broader", mayExpand: ["readGrants"], mayReduce: [],
  });
  expect(compareMcpBoundaries("key", once, single)).toEqual({
    relation: "narrower", mayExpand: [], mayReduce: ["readGrants"],
  });
  expect(mcpAccess([], once, via).perToolKey).toBe(true);
  expect(mcpAccess([], pooled, via).perToolKey).toBeUndefined();
  for (const invalid of [
    ...[1, 3, undefined].map(readGrantLimit => ({ ...exact, readGrantLimit, oncePerTool: true })),
    { ...exact, oncePerTool: false }, { ...exact, oncePerTool: "true" },
    { ...proof, oncePerTool: true, readGrantLimit: 2 },
    { ...exact, oncePerTool: true, apps: [{ ...grant, binding, tools: ["find"] }] },
    { ...proof, expiresAt: undefined }, { ...proof, graph: true }, { ...proof, requireSelection: true },
    { ...proof, fixedReadListDigest: "forged" }, { ...proof, fixedReadListDigest: null },
    { ...proof, apps: [{ ...grant, binding, scopes: ["drive:write"] }] },
  ]) expect(McpBoundary.safeParse(invalid).success).toBe(false);
  const selection = McpBoundary.parse({ ...proof, apps: [{ ...grant, binding, tools: [...tools, "update"] }] });
  for (const wrong of [mcpAccess([selection]), mcpAccess([], selection), mcpAccess([], selection, { kind: "oauth" })]) {
    expect(wrong.candidates).toEqual([]);
    expect(await wrong.apply(product, scopes, "person", "owner")).toBeNull();
  }
  const fixed = mcpAccess([], selection, via);
  expect(fixed.readGrantLimit).toBeUndefined();
  expect(await fixed.apply(product, scopes, "agent")).toBeNull();
  expect((await fixed.apply(product, scopes, "person", "owner"))?.tools.map(t => t.name)).toEqual(["list", "find"]);
});

it("compares choices beneath restrictions independently of object order, policy order and references", () => {
  const base = { ...full, clients: { ...closed, approved: [pin(a)] } };
  const saved = { ...base, safety: "paused" };
  // The UI allows a policy to change while paused. Array order affects
  // exact preservation even when permission coverage is unchanged.
  const same: unknown[] = [
    base, structuredClone(base),
    { ...base, expiresAt: undefined, requireChangeReview: true },
    { ...base, clients: { ...base.clients, approved: [{ binding: a, id: "row" }] } },
  ];
  const different: unknown[] = [
    { ...base, expiresAt: 1234 }, { ...base, clients: undefined },
    { ...base, clients: { ...base.clients, requireDpop: true } },
    { ...base, clients: { ...base.clients, approved: [pin(b)] } },
    { ...base, graph: false }, { ...base, apps: [] },
    { ...base, apps: [{ ...grant, scopes: [...scopes].reverse() }] },
    { ...base, apps: [{ ...grant, tools: [...tools].reverse() }] },
    { ...base, apps: [{ ...grant, tools: ["find"] }] },
    { ...base, apps: [{ ...grant, binding: b }] },
  ];
  const before = McpBoundary.parse(saved);
  for (const [expected, entries] of [[true, same], [false, different]] as const) {
    for (const entry of entries) {
      const after = McpBoundary.parse(entry);
      for (const comparison of [compareMcpBoundaries("workspace", before, after),
        compareMcpBoundaries("workspace", after, before)]) {
        expect(comparison.underlying?.identical).toBe(expected);
        if (expected) expect(comparison.underlying).toMatchObject({
          relation: "equivalent", mayExpand: [], mayReduce: [],
        });
      }
    }
  }
  const current = McpBoundary.parse(base);
  expect(compareMcpBoundaries("workspace", before, current).underlying?.identical).toBe(true);
  if (current.mode !== "custom") throw Error();
  current.apps[0]!.tools[1] = "renamed";
  const diff = compareMcpBoundaries("workspace", before, current);
  expect(diff.underlying).toEqual({ identical: false, relation: "mixed", mayExpand: ["tools"], mayReduce: ["tools"], relaxesSafety: true });
});

it("keeps exact subset checks on both sides of the small-list cutoff", () => {
  const selection = (tools: string[]) => McpBoundary.parse({ ...full, apps: [{ ...grant, tools }] });
  for (const width of [1, 2, 7, 8, 9, 2000]) {
    const names = Array.from({ length: width }, (_, i) => "read_" + i);
    const before = selection(names);
    const after = selection([...names].reverse());
    expect(compareMcpBoundaries("workspace", before, after).relation).toBe("equivalent");
    if (width > 1) {
      const less = selection(names.slice(1));
      expect(compareMcpBoundaries("workspace", less, before).relation).toBe("broader");
      expect(compareMcpBoundaries("workspace", before, less).relation).toBe("narrower");
    }
    const substitute = selection([...names.slice(0, -1), "other"]);
    expect(compareMcpBoundaries("workspace", before, substitute)).toEqual({
      relation: "mixed", mayExpand: ["tools"], mayReduce: ["tools"],
    });
  }
});
