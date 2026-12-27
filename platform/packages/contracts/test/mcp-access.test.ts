import { describe, expect, it, vi } from "vitest";
import { MCP_INHERIT, McpBoundary, mcpAccess, mcpBinding, type McpProduct, type Scope } from "../src/index.js";

const scopes: Scope[] = ["context:read", "context:write"];
const tools = ["list_items", "edit_item"];
const product: McpProduct = {
  id: "items", mcp: "https://items.example.com/mcp", scopes,
  tools: [{ name: tools[0]!, effect: "read" }, { name: tools[1]!, effect: "write" }],
};
const binding = await mcpBinding(product);
const full = { app: product.id, binding, scopes, tools };

describe("MCP ceilings", () => {
  it("takes the first deadline across levels, even during a binding check", async () => {
    const now = 1800000000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    try {
      const deadlines = [undefined, now - 1, now, now + 1, now + 300];
      const inherit = (expiresAt?: number) => McpBoundary.parse({ ...MCP_INHERIT, expiresAt });
      const choose = (expiresAt?: number) => McpBoundary.parse({ version: 1, mode: "custom", apps: [full], graph: true, expiresAt });
      for (const a of deadlines) for (const b of deadlines) for (const c of deadlines) {
        const expected = Math.min(a ?? Infinity, b ?? Infinity, c ?? Infinity);
        const access = mcpAccess([inherit(a), choose(b)], choose(c));
        expect(access.expiresAt ?? Infinity).toBe(expected);
        expect(access.expired).toBe(expected <= now);
        expect(access.candidates).toEqual(expected <= now ? [] : ["items"]);
        expect(access.graph).toBe(expected > now);
        expect(!!await access.apply(product, scopes)).toBe(expected > now);
      }
      const timed = inherit(now + 1);
      expect(mcpAccess([{ ...timed, requireSelection: true }], timed).graph).toBe(false);
      expect(mcpAccess([timed], { version: 1, mode: "off" }).graph).toBe(false);
      const inherited = mcpAccess([timed]);
      expect(inherited.restricted).toBe(true);
      expect((await inherited.apply(product, scopes))?.restricted).toBe(true);
      const cached = mcpAccess([timed], choose());
      clock.mockReturnValue((now + 1) * 1000 - 1);
      const pending = cached.apply(product, scopes);
      expect(cached.graph).toBe(true);
      clock.mockReturnValue((now + 1) * 1000);
      expect(await pending).toBeNull();
      for (const access of [inherited, cached]) {
        expect(access.candidates).toEqual([]);
        expect(access.graph).toBe(false);
        expect(await access.apply(product, scopes)).toBeNull();
      }
    } finally { clock.mockRestore(); }
  });

  it("refuses malformed deadlines and never turns off a denial on a timer", () => {
    for (const expiresAt of [null, 0, -1, 0.5, 253402300800, "1800000001", false, NaN, Infinity]) {
      expect(McpBoundary.safeParse({ ...MCP_INHERIT, expiresAt }).success).toBe(false);
    }
    expect(McpBoundary.safeParse({ mode: "off", version: 1, expiresAt: 1800000001 }).success).toBe(false);
  });

  it("exhausts the workspace, principal and client lattice for a two-tool, two-scope app", async () => {
    // Independent bit-mask oracle. The implementation uses real sets, not these masks.
    const choices: { b: McpBoundary; s: number; t: number; graph: boolean }[] = [
      { b: MCP_INHERIT, s: 3, t: 3, graph: true },
      { b: { version: 1, mode: "off" }, s: 0, t: 0, graph: false },
    ];
    const select = <T>(items: T[], mask: number) => items.filter((_, i) => mask & (1 << i));
    for (const graph of [false, true]) {
      choices.push({ b: { version: 1, mode: "custom", graph, apps: [] }, s: 0, t: 0, graph });
      for (let s = 1; s <= 3; s++) for (let t = 1; t <= 3; t++) {
        const apps = [{ ...full, scopes: select(scopes, s), tools: select(tools, t) }];
        choices.push({ b: McpBoundary.parse({ version: 1, mode: "custom", graph, apps }), s, t, graph });
      }
    }
    let cases = 0;
    for (const a of choices) for (const b of choices) for (const c of choices) {
      const s = a.s & b.s & c.s;
      const t = a.t & b.t & c.t;
      for (const workspace of [false, true]) for (const personal of [false, true]) {
        const parents = [
          workspace ? { ...a.b, requireSelection: true as const } : a.b,
          personal ? { ...b.b, requireSelection: true as const } : b.b,
        ];
        const actual = mcpAccess(parents, c.b);
        const outcome = await actual.apply(product, ["openid", ...scopes, "org:read"]);
        const gate = (!workspace && !personal) || c.b.mode === "custom";
        if (actual.graph !== (gate && a.graph && b.graph && c.graph) ||
            (!gate && actual.candidates?.length !== 0) ||
            !!outcome !== !!(gate && s && t) ||
            (outcome && (outcome.scopes.join() !== select(scopes, s).join() ||
                outcome.tools.map(v => v.name).join() !== select(tools, t).join() ||
                !!outcome.restricted !== [a, b, c].some(v => v.b.mode === "custom")))) {
          throw Error(JSON.stringify({ a, b, c, workspace, personal, gate, s, t, outcome }));
        }
        cases++;
      }
    }
    expect(cases).toBe(42_592);
  }, 30_000);

  it("does not infer an individually approved connection from parent grants or an invalid selector", async () => {
    const approved: McpBoundary = { version: 1, mode: "custom", graph: true, apps: [full] };
    const strict: McpBoundary = { ...approved, requireSelection: true };
    for (const result of [mcpAccess([strict]), mcpAccess([strict, approved]), mcpAccess([approved], strict)]) {
      expect(result.graph).toBe(false);
      expect(result.candidates).toEqual([]);
      expect(await result.apply(product, scopes)).toBeNull();
    }
    expect(McpBoundary.safeParse({ ...approved, requireSelection: false }).success).toBe(false);
    expect(McpBoundary.safeParse({ ...approved, requireSelection: "true" }).success).toBe(false);
    expect(mcpAccess([strict, strict], approved).graph).toBe(true);
  });

  it("never grows beyond live authority, even if the boundaries are repeated or reordered", async () => {
    const one: McpBoundary = { version: 1, mode: "custom", apps: [full], graph: true };
    const two: McpBoundary = { version: 1, mode: "custom", apps: [{ ...full, tools: ["list_items"] }], graph: false };
    for (const layers of [[one, two], [two, one, two, MCP_INHERIT]]) {
      const access = mcpAccess(layers);
      expect(access.graph).toBe(false);
      expect(await access.apply(product, [])).toBeNull();
      expect(await access.apply(product, ["context:read"])).toEqual({ tools: [product.tools[0]], scopes: ["context:read"], restricted: true });
      expect(await access.apply({ ...product, id: "other" }, scopes)).toBeNull();
      expect(await access.apply({ ...product, mcp: "https://other.example.com/" }, scopes)).toBeNull();
      expect(await access.apply({ ...product, scopes: ["context:read"] }, scopes)).toBeNull();
      expect(await access.apply({ ...product, tools: [{ name: "list_items", effect: "external" }] }, scopes)).toBeNull();
      expect(await mcpBinding({ ...product, tools: [...product.tools].reverse(), scopes: [...scopes].reverse() })).toBe(binding);
    }
  });

  it("rejects ambiguous or unversioned choices instead of silently widening", () => {
    const base = { version: 1, mode: "custom", graph: false, apps: [full] };
    for (const patch of [
      { version: 2 }, { allow: true }, { mode: "inherit" }, { graph: "false" }, { apps: [full, full] },
      ...[{ tools: [] }, { tools: ["*"] }, { tools: ["list_items", "list_items"] }, { scopes: ["openid"] }, { binding: null }].map((v) => ({ apps: [{ ...full, ...v }] })),
    ]) expect(McpBoundary.safeParse({ ...base, ...patch }).success).toBe(false);
  });
});
it("matches a direct per-name oracle across every team depth and parent order", async () => {
  // A fixed seed makes each of 33 team counts run the same reproducible
  // mix of omitted, reordered, stale and overlapping app selections.
  let seed = 0x2784;
  const chance = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / (2 ** 32) < 1 / n;
  };
  const products: McpProduct[] = ["items", "notebooks", "work"].map(id => ({
    id, mcp: "https://" + id + ".example.com/mcp", scopes,
    tools: Array.from({ length: 12 }, (_, i) => ({ name: "tool_" + i, effect: "read" })),
  }));
  const bindings = await Promise.all(products.map(p => mcpBinding(p)));
  const select = <T>(items: T[]) => {
    const some = items.filter(() => !chance(8));
    if (!some.length) some.push(items[0]!);
    return chance(2) ? some.reverse() : some;
  };
  function level(parent: boolean): McpBoundary {
    const requireSelection = parent && chance(8) ? true : undefined;
    if (chance(100)) return { version: 1, mode: "off" };
    if (chance(4)) return { version: 1, mode: "inherit", requireSelection };
    const apps = products.flatMap((app, i) => chance(35) ? [] : [{
      app: app.id, scopes: select(scopes), tools: select(app.tools.map(t => t.name)),
      binding: chance(60) ? bindings[(i + 1) % bindings.length]! : bindings[i]!,
    }]);
    return { version: 1, mode: "custom", graph: !chance(9), apps: chance(2) ? apps : apps.reverse(), requireSelection };
  }
  let picks = 0;
  let removed = 0;
  for (let teams = 0; teams <= 32; teams++) {
    for (let trial = 0; trial < 16; trial++) {
      const parents = Array.from({ length: 2 + teams }, () => level(true));
      const leaf = level(false);
      const all = [...parents, leaf];
      const open = all.every(r => r.mode !== "off") &&
        (parents.every(r => !r.requireSelection) || leaf.mode === "custom");
      const selections = all.flatMap(r => r.mode === "custom" ? [r.apps] : []);
      const graph = open && all.every(r => r.mode !== "custom" || r.graph);
      const versions = [mcpAccess(parents, leaf), mcpAccess([...parents].reverse(), leaf),
        mcpAccess([...parents, ...parents], leaf)];
      for (const version of versions) expect(version.graph).toBe(graph);
      for (const [index, product] of products.entries()) {
        const rows = selections.map(apps => apps.find(row => row.app === product.id));
        const match = open && rows.every(r => r?.binding === bindings[index]);
        const held = select(scopes);
        const eligible = held.filter(s => rows.every(r => r?.scopes.includes(s)));
        const tools = product.tools.filter(t => rows.every(r => r?.tools.includes(t.name)));
        const expected = match && eligible.length && tools.length
          ? { tools, scopes: eligible, ...(selections.length ? { restricted: true } : {}) } : null;
        if (expected) picks++; else removed++;
        for (const version of versions) expect(await version.apply(product, held)).toEqual(expected);
      }
    }
  }
  expect(picks + removed).toBe(1584);
  expect(picks).toBeGreaterThan(100);
  expect(removed).toBeGreaterThan(100);
}, 30_000);
describe("workspace client admission", () => {
  const pin = { id: "client_a", binding: "sha256:" + "a".repeat(64) };
  const other = { id: "client_b", binding: "sha256:" + "b".repeat(64) };
  const restricted = {
    oauth: "approved" as const, keys: false, agents: false, specialists: false, approved: [pin],
  };

  it("requires the row and binding on the same review and validates the whole rule", async () => {
    const saved = { version: 1 as const, mode: "inherit" as const, clients: { ...restricted, approved: [pin, other] } };
    expect(McpBoundary.parse(saved)).toEqual(saved);
    for (const extra of [
      { oauth: "*" }, { any: true }, { keys: undefined }, { approved: "all" }, { approved: [pin, pin] },
      { approved: [{ ...pin, binding: "*" }] }, { approved: [{ ...pin, id: "https://invalid/" }] },
      { approved: Array.from({ length: 257 }, (_, i) => ({ ...pin, id: "c" + i })) },
    ]) expect(McpBoundary.safeParse({ ...saved, clients: { ...restricted, ...extra } }).success).toBe(false);
    const mixed = { kind: "oauth" as const, registration: { id: pin.id, binding: other.binding } };
    for (const denied of [
      mcpAccess([saved], MCP_INHERIT, mixed), mcpAccess([saved], MCP_INHERIT, { kind: "oauth" }),
      mcpAccess([saved], MCP_INHERIT), mcpAccess([], saved, { kind: "oauth", registration: pin }),
    ]) {
      expect(denied.graph).toBe(false);
      expect(denied.candidates).toEqual([]);
      expect(await denied.apply(product, scopes)).toBeNull();
    }
  });

  it("checks every client kind against every combination of eight approval conditions", async () => {
    const selection: McpBoundary = { version: 1, mode: "custom", graph: true, apps: [full] };
    const fields = ["approvedOnly", "pin", "sameId", "sameRegistration", "keys", "specialists", "agents", "selected"];
    for (const kind of ["oauth", "key", "specialist", "agent", "missing"] as const) {
      let results = "";
      for (let bits = 0; bits < 256; bits++) {
        const has = (index: number) => (bits & (1 << index)) !== 0;
        const parent: McpBoundary = {
          version: 1, mode: "inherit", requireSelection: true,
          clients: {
            oauth: has(0) ? "approved" : "all",
            approved: has(1) ? [{ id: has(2) ? pin.id : other.id, binding: has(3) ? pin.binding : other.binding }] : [],
            keys: has(4), specialists: has(5), agents: has(6),
          },
        };
        const via = kind === "missing" ? undefined : { kind, registration: pin };
        const actual = mcpAccess([parent], has(7) ? selection : MCP_INHERIT, via);
        const allowed = has(7) && {
          oauth: !has(0) || (has(1) && has(2) && has(3)), key: has(4),
          specialist: has(5), agent: has(6), missing: false,
        }[kind];
        expect(actual.graph).toBe(allowed);
        expect(actual.restricted).toBe(true);
        const listed = await actual.apply(product, scopes);
        expect(!!listed).toBe(allowed);
        if (listed) expect(listed.restricted).toBe(true);
        results += listed ? "1" : "0";
      }
      if (process.env.MCP_EVIDENCE === "1") console.log("MCP_CLIENTS " + JSON.stringify({ kind, fields, results }));
    }
  });
});
it("enforces independent key selection, tenant, team, member and client rules in every combination", async () => {
  const selected: McpBoundary = { version: 1, mode: "custom", graph: true, apps: [full] };
  const choices: Array<McpBoundary | undefined> = [
    undefined, MCP_INHERIT, { version: 1, mode: "off" }, selected, { ...selected, graph: false }, { ...selected, apps: [] },
  ];
  let checked = 0;
  for (let mask = 0; mask < 128; mask++) for (const [idx, choice] of choices.entries()) {
    const [workspace, team, person, key, keys, enabled, graph] = Array.from({ length: 7 }, (_, i) => !!(mask & (1 << i)));
    const rule = (required: boolean | undefined) => required ? { requireSelection: true as const } : {};
    const parents: McpBoundary[] = [
      { ...selected, graph: !!graph, ...rule(workspace),
        clients: { oauth: "all", approved: [], keys: !!keys, specialists: false, agents: false } },
      { version: 1, mode: enabled ? "inherit" : "off", ...rule(team) },
      { ...MCP_INHERIT, ...rule(person) },
    ];
    const access = mcpAccess(parents, choice, { kind: "key", requiresSelection: !!key });
    const canInherit = !(workspace || team || person || key);
    const open = !!(enabled && keys && (idx > 2 || (idx < 2 && canInherit)));
    const productAllowed = open && idx !== 5;
    if (!!(await access.apply(product, scopes)) !== productAllowed || access.graph !== !!(open && graph && idx !== 4) ||
        (!productAllowed && access.candidates?.length !== 0)) throw Error(JSON.stringify({ mask, idx }));
    checked++;
  }
  expect(checked).toBe(768);
});
