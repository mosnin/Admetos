import { expect, it } from "vitest";
import {
  MCP_DEFINITION_META, MCP_INHERIT, MCP_STATELESS_VERSION, McpBoundary, McpEffectiveInputs, McpExchangePermit, McpInputFields,
  McpInputGuard, McpInputLimits, McpPermit, McpToolLimit, compareMcpBoundaries, hasMcpInputFields,
  matchesMcpInputGuard, mcpAccess, mcpAuthority, mcpBinding, mcpDigest, mcpExchangeInputs, mcpExchangeTools,
  mcpInputFields, mcpInputFieldLookup, mcpInputSelection, mcpInputsFor, mcpIssuedPermit, mcpLimitFact, mcpLimitedChangePermit, mcpPermit,
  relaxesMcpInputLimits, validMcpInputLimits, validReviewGrant, type McpProduct, type ToolPolicyDeclaration,
} from "../src/index.js";

const tool: ToolPolicyDeclaration = {
  name: "send", effect: "external", access: { principals: ["person", "agent"], scopes: ["context:write"] },
  facts: [
    { name: "tier", type: "enum", argument: "visibility", values: ["a", "b", "c"] },
    { name: "recipient", type: "domain", argument: "domain" },
    { name: "bill", type: "amount", argument: "micros" },
    { name: "items", type: "count", argument: "count" },
  ],
};
const product: McpProduct = {
  id: "notes", mcp: "https://notes.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, scopes: ["context:read", "context:write"],
  tools: [tool, { ...tool, name: "save", effect: "write" },
    { name: "filter", effect: "read", access: { principals: ["person", "agent"], scopes: ["context:read"] } }],
};
const binding = await mcpBinding(product), hash = await mcpDigest("other");
const bill = { tool: "send", name: "bill", type: "amount", max: 1000 } as const;
const items = { tool: "send", name: "items", type: "count", max: 10 } as const;
const domains: McpToolLimit = { tool: "send", name: "recipient", type: "domain", allow: ["a.example", "b.example"] };
const tier: McpToolLimit = { tool: "send", name: "tier", type: "enum", allow: ["a", "b"] };
const rules = [bill, items, domains, tier];
const level = (limits: McpToolLimit[], pin = binding) => ({ ...MCP_INHERIT,
  ...(limits.length ? { inputLimits: [{ app: product.id, binding: pin, rules: limits }] } : {}) });
const access = (levels: McpBoundary[], app = product) => mcpAccess(levels).apply(app, app.scopes, "person", "owner");
const fields = ["micros", "count", "domain", "visibility"];
const args = { visibility: "a", micros: 1000, count: 0, domain: "b.example" };
const base = level(rules);
const optional = process.env.MCP_INPUT_LIMITS === "1";

it("requires canonical bounded rules, one saved version per product and strict grant envelopes", () => {
  const row = base.inputLimits![0]!;
  const many = Array.from({ length: 32 }, (_, i) => ({ ...bill, tool: "send" + (i + 10) }));
  const long = Array.from({ length: 8 }, (_, i) => (i + "a".repeat(62) + ".") + ("b".repeat(60) + ".").repeat(2) + "c".repeat(63));
  expect(McpBoundary.parse(base)).toEqual(base);
  expect(McpInputLimits.safeParse([{ ...row, rules: many }]).success).toBe(true);
  expect(McpToolLimit.safeParse({ ...domains, allow: long }).success).toBe(true);
  for (const inputLimits of [
    [], null, true, [row, row], [{ ...row, app: "zeta" }, row], [{ ...row, app: "admetos" }],
    [{ ...row, binding: "v1" }], [{ ...row, grant: true }],
    [{ ...row, rules: many }, { ...row, app: "reports" }],
    ...[[], [...rules, tier], [...rules].reverse(), [...many, { ...bill, tool: "z" }],
      many.map(({ tool }) => ({ ...domains, tool, allow: long }))].map(rules => [{ ...row, rules }]),
  ]) expect(McpBoundary.safeParse({ ...MCP_INHERIT, inputLimits }).success).toBe(false);
  for (const bad of [
    {}, { ...bill, type: "id" }, { ...items, name: "*" }, { ...bill, tool: "*" }, { ...bill, allow: [1] },
    ...[-1, 0.1, "0", null, false, Number.MAX_SAFE_INTEGER + 1].map(max => ({ ...bill, max })),
    ...[[], [""], ["a", "a"], ["b", "a"], ["a/b"], ["a", 1], Array.from("123456789")].map(allow => ({ ...tier, allow })),
    ...["Test.example", "bad.", "a@example.org", "a.example.", "*.example", "https://a.example", "x"].map(v => ({ ...domains, allow: [v] })),
  ]) expect(McpToolLimit.safeParse(bad).success).toBe(false);
  for (const mode of ["off", "inherit", "custom"] as const) {
    const origin = McpBoundary.parse({ ...base, mode, safety: "paused", ...(mode === "custom" && { graph: true, apps: [] }) });
    const diff = compareMcpBoundaries("team", origin, { ...origin, inputLimits: undefined });
    expect(diff.mayExpand).toEqual([]);
    expect(diff.underlying?.relaxesSafety).toBe(true);
  }
  expect(McpEffectiveInputs.safeParse([tier, bill]).success).toBe(false);
  expect(McpEffectiveInputs.safeParse([...many, { ...bill, tool: "z" }]).success).toBe(true);
});

it("never resolves a credential, read, unknown choice, ambiguous, reserved or indirect input", () => {
  expect(validMcpInputLimits(product.tools, rules)).toBe(true);
  for (const row of [{ ...bill, type: "count" as const }, { ...bill, tool: "filter" }, { ...bill, tool: "missing" },
    { ...tier, allow: ["undefined"] }, { ...bill, name: "unsupported" }]) {
    expect(validMcpInputLimits(product.tools, [row])).toBe(false);
  }
  const f = tool.facts![2]!;
  for (const changed of [
    { access: undefined }, { effect: "read" as const }, { credential: true },
    ...["constructor", "__proto__", "prototype", "idempotencyKey", "_meta", "items[0]", "a.b", "/x"].map(argument =>
      ({ facts: [{ ...f, argument }] })),
    { facts: [f, { ...f, name: "duplicate" }] }, { facts: [f, { ...f, argument: "duplicate" }] },
    { facts: [{ ...f, type: "id" as const }] },
  ]) expect(mcpLimitFact({ ...tool, ...changed } as ToolPolicyDeclaration, "bill")).toBeUndefined();
  expect(validMcpInputLimits([tool, tool], [bill])).toBe(false);
});

it("closes just the affected product on a stale binding and just one tool on a disjoint set", async () => {
  expect(await access([base])).toMatchObject({ tools: product.tools, inputLimits: rules, restricted: true, requireChangeReview: true });
  const actor = await mcpAccess([base]).apply(product, product.scopes, "agent", "agent");
  expect(actor?.inputLimits).toEqual(rules);
  for (const changed of [
    { mcp: product.mcp + "/changed" }, { protocolVersion: undefined }, { scopes: ["context:write"] },
    { tools: product.tools.slice(0, 1) }, { tools: product.tools.concat({ name: "new", effect: "read" }) },
    { tools: [{ ...tool, facts: [] }] },
  ]) expect(await access([base], { ...product, ...changed })).toBeNull();
  expect(await access([base, level([bill], hash)])).toBeNull();
  expect(await access([level([{ ...tier, allow: ["e"] }])])).toBeNull();
  expect(await access([level([{ ...bill, type: "count" }])])).toBeNull();
  expect(relaxesMcpInputLimits(base.inputLimits, level(rules, hash).inputLimits)).toBe(true);
  expect(await access([base], { ...product, id: "reports" })).toEqual({ tools: product.tools, scopes: product.scopes });
  const grant = await access([base, level([{ ...tier, allow: ["c"] }]), base]);
  expect(grant?.tools).toEqual(product.tools.slice(1));
  expect(grant?.inputLimits).toBeUndefined();
  expect(grant?.requireChangeReview).toBe(true);
  const reads = await mcpAccess([base]).apply(product, ["context:read"], "person", "owner");
  expect(reads?.inputLimits).toBeUndefined();
  expect(reads?.tools).toEqual(product.tools.slice(2));
  expect(await access([{ ...base, safety: "paused" }])).toBeNull();
});

it("requires explicit scalar data properties and redacts every choice from host hints", () => {
  const hints = mcpInputFields(rules, tool)!;
  const indexed = mcpInputFieldLookup(rules);
  expect(indexed?.(tool)).toEqual(hints);
  expect(indexed?.(product.tools[2])).toBeUndefined();
  expect(indexed?.()).toBeUndefined();
  expect(mcpInputFieldLookup()).toBeUndefined();
  expect(mcpInputFieldLookup([tier])?.(tool)).toEqual([hints.at(-1)]);
  expect(indexed?.(tool)).toEqual(hints);
  expect(hints).toEqual(fields.map((argument, i) => ({ argument, type: rules[i]!.type })));
  expect(hasMcpInputFields(hints, args)).toBe(true);
  expect(mcpInputSelection(tool, rules, args)).toEqual([1000, 0, 1, 0]);
  expect(mcpInputFields(rules, product.tools[1])).toBeUndefined();
  expect(mcpInputsFor(rules, "save")).toEqual([]);
  for (const invalid of [
    [], [...hints, hints[0]], [{ ...hints[0], allow: ["a"] }], [{ argument: "domain", type: "urn" }],
  ]) expect(McpInputFields.safeParse(invalid).success).toBe(false);
  for (const field of fields) for (const value of [null, true, [], {}, undefined, ...(field === "micros" || field === "count" ?
    ["0", 1.2, -1, 1e18, NaN, Infinity] : [0, "a@b.example", "b.example/path"])]) {
    const input = { ...args, [field]: value };
    expect(hasMcpInputFields(hints, input)).toBe(false);
    expect(mcpInputSelection(tool, rules, input)).toBeUndefined();
  }
  for (const input of [
    { ...args, micros: 1001 }, { ...args, count: 11 }, { ...args, domain: "sub.b.example" },
    { ...args, domain: "B.example" }, { ...args, visibility: "c" }, Object.create(args),
    Object.defineProperty({ ...args }, "domain", { enumerable: false }),
    Object.defineProperty({ ...args }, "count", { get() { throw Error("Called getter"); } }),
  ]) expect(mcpInputSelection(tool, rules, input)).toBeUndefined();
});

it("projects all 35 levels over 500 tools identically on either side of the small lookup cutoff", () => {
  const tools: ToolPolicyDeclaration[] = Array.from({ length: 500 }, (_, i) => ({ ...tool, name: "publish" + i }));
  const rows = tools.flatMap(t => rules.map(r => ({ ...r, tool: t.name })));
  for (const n of [0, 1, 2, 8, 9, 32, 35 * 32]) {
    const current = rows.slice(0, n);
    const fields = mcpInputFieldLookup(current);
    const values = tools.map(t => fields?.(t));
    expect(values).toEqual(tools.map(t => mcpInputFields(current, t)));
    expect(values.flat().filter(Boolean)).toHaveLength(n);
  }
  for (const n of [1, 2, 9]) {
    const lookup = mcpInputFieldLookup(rows.slice(0, n));
    expect(() => lookup?.({ ...tools[0]!, facts: [] })).toThrow("Unresolved");
  }
});

it("fits the longest simultaneous change, field projections and five approvals in one bounded exchange", async () => {
  const fields = Array.from({ length: 8 }, (_, i) => "a".repeat(63) + i);
  const name = "t".repeat(128), max = Number.MAX_SAFE_INTEGER;
  const change: ToolPolicyDeclaration = { ...tool, name,
    facts: fields.map((argument, i) => ({ name: "f" + i, argument, type: "amount" })) };
  const grant = { ...product, tools: [change], requireChangeReview: true as const,
    inputLimits: fields.map((_, i) => ({ tool: name, name: "f" + i, type: "amount" as const, max })),
    changeApproval: { irreversible: { people: 5, admins: 5 } } };
  const approval = { reference: hash, expiresAt: 253402300799, admins: 5,
    people: Array.from({ length: 5 }, (_, i) => "p".repeat(199) + i) };
  const args = Object.fromEntries(fields.map(f => [f, max]));
  const call = { params: { name, arguments: args, _meta: { [MCP_DEFINITION_META]: hash } },
    definition: hash, receipt: "pdr_review" };
  const request = await mcpLimitedChangePermit(grant, call, approval);
  const encoded = new TextEncoder().encode(JSON.stringify(request));
  expect(encoded.byteLength).toBeLessThanOrEqual(3072);
  expect(await mcpExchangeInputs(grant, request)).toBe(true);
  const ticket = McpPermit.parse(mcpIssuedPermit(request));
  if (ticket.purpose !== "call" || !ticket.inputs) throw Error("Missing input guard");
  expect(ticket.inputs.fields).toEqual(fields);
  expect(await matchesMcpInputGuard(ticket.inputs, ticket.request, args)).toBe(true);
  expect(await matchesMcpInputGuard(ticket.inputs, ticket.request, { ...args, [fields.at(-1)!]: max - 1 })).toBe(false);
});

it("joins voting evidence with input checks and issues only the product-side restriction", async () => {
  const call = { params: { name: tool.name, arguments: args, _meta: { [MCP_DEFINITION_META]: hash } },
    definition: hash, receipt: "pdr_test" };
  const approval = { reference: hash, people: ["reviewer"], admins: 1, expiresAt: 1900000000 };
  for (const votes of [false, true]) {
    const layer = votes ? { ...base, changeApproval: { irreversible: { people: 1, admins: 1 } } } : base;
    const grant = { ...product, ...await access([layer]) };
    const witness = votes ? approval : undefined;
    expect(validReviewGrant(grant)).toBe(true);
    expect(validReviewGrant({ ...grant, requireChangeReview: undefined })).toBe(false);
    expect(validReviewGrant({ ...grant, inputLimits: [{ ...tier, allow: ["z"] }] })).toBe(false);
    expect(await mcpAuthority(grant)).not.toEqual(await mcpAuthority({ ...grant, inputLimits: [bill] }));
    await expect(mcpPermit(grant, call)).rejects.toThrow();
    await expect(mcpLimitedChangePermit(grant, call, votes ? undefined : approval)).rejects.toThrow();
    await expect(mcpLimitedChangePermit(grant, { ...call, params: { ...call.params, arguments: {} } }, witness)).rejects.toThrow();
    const request = McpExchangePermit.parse(await mcpLimitedChangePermit(grant, call, witness));
    expect(mcpExchangeTools(grant, request)).toEqual([tool]);
    expect(await mcpExchangeInputs(grant, request)).toBe(true);
    if (!("selection" in request)) throw Error("Missing input selection");
    expect(request.selection).toEqual([1000, 0, 1, 0]);
    expect(request.inputs.fields).toEqual(fields);
    expect(request.approval).toEqual(witness);
    expect(JSON.stringify(request)).not.toContain("b.example");
    expect(McpPermit.safeParse(request).success).toBe(false);
    const permit = McpPermit.parse(mcpIssuedPermit(request));
    expect(permit).not.toHaveProperty("selection");
    expect(permit).not.toHaveProperty("approval");
    expect(mcpExchangeTools(grant, permit)).toBeUndefined();
    expect(await mcpExchangeInputs(grant, permit)).toBe(false);
    expect(await mcpExchangeInputs({ ...grant, inputLimits: undefined }, request)).toBe(false);
    expect(McpExchangePermit.safeParse(permit).success).toBe(false);
    expect(McpExchangePermit.safeParse({ ...request, inputs: undefined }).success).toBe(false);
    expect(McpPermit.safeParse({ ...permit, definition: undefined }).success).toBe(false);
    expect(McpPermit.safeParse({ ...permit, effect: "read", definition: undefined }).success).toBe(false);
    expect(McpInputGuard.safeParse({ ...request.inputs, fields: fields.concat(fields[0]!) }).success).toBe(false);
    for (const patch of [
      { request: hash }, { inputs: { ...request.inputs, digest: hash } }, { inputs: { ...request.inputs, fields: [...fields].reverse() } },
      ...[[0], [1000, 0, 1, 0, 1], [1001, 0, 1, 0], [1000, 0, 2, 0], [1000, 0, 0, 0], [999, 0, 1, 0]].map(selection => ({ selection })),
    ]) expect(await mcpExchangeInputs(grant, { ...request, ...patch })).toBe(false);
    expect(await matchesMcpInputGuard(request.inputs, request.request, args)).toBe(true);
    for (const changed of [{}, Object.create(args), { ...args, visibility: "b" }, { ...args, count: "0" }]) {
      expect(await matchesMcpInputGuard(request.inputs, request.request, changed)).toBe(false);
    }
    const fresh = { ...grant, inputLimits: [bill, items, { ...domains, allow: ["b.example"] }, tier] };
    expect(await mcpExchangeInputs(fresh, request)).toBe(false);
    const read = await mcpPermit(grant, { params: { name: "filter" } });
    expect(await mcpExchangeInputs(grant, read)).toBe(true);
    expect(mcpExchangeTools(grant, read)).toEqual(product.tools.slice(2));
  }
});

// Four independent coordinates per grant. 0 omits a rule. 1..3 means a
// ceiling of 0..2 or a mask over the first two choices. Include an outsider
// in every domain. That distinguishes an absent rule from the widest one.
it.runIf(optional)("agrees with direct conjunction, inclusion and both groupings over every level triple", async () => {
  const all = Array.from({ length: 256 }, (_, code) => {
    const [a, b, c, d] = [1, 4, 16, 64].map(div => Math.floor(code / div) % 4) as [number, number, number, number];
    const subset = (xs: string[], mask: number) => xs.filter((_, i) => mask & (1 << i));
    const layer = level([
      ...(a ? [{ ...bill, max: a - 1 }] : []), ...(b ? [{ ...items, max: b - 1 }] : []),
      ...(c ? [{ ...domains, allow: subset(domains.allow, c) }] : []), ...(d ? [{ ...tier, allow: subset(tier.allow, d) }] : []),
    ]);
    return { layer, key: JSON.stringify(layer.inputLimits?.[0]?.rules ?? []),
      admits: (x: number, y: number, z: number, t: number) =>
        (!a || x < a) && (!b || y < b) && (!c || !!(c & (1 << z))) && (!d || !!(d & (1 << t))) };
  });
  const requests = [];
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) for (let z = 0; z < 3; z++) for (let t = 0; t < 3; t++) {
    requests.push({ args: { micros: x, count: y, domain: ["a.example", "b.example", "c.example"][z], visibility: "abc"[t] },
      accepts: all.map(l => l.admits(x, y, z, t)) });
  }
  const deny = all.length, join = new Uint16Array((deny + 1) ** 2).fill(deny);
  const byRules = new Map(all.map((row, i) => [row.key, i]));
  let cases = 0, allowed = 0, dropped = 0, relaxed = 0, triples = 0, table = "";
  for (const [i, x] of all.entries()) for (const [j, y] of all.entries()) {
    const grant = await mcpAccess([x.layer], y.layer).apply(product, product.scopes, "person", "owner");
    if (!grant || grant.tools.length < 2 || !!grant.requireChangeReview !== !!(i || j)) throw Error("Unexpected product");
    const visible = grant.tools.some(t => t.name === tool.name);
    const result = visible ? byRules.get(JSON.stringify(grant.inputLimits ?? [])) : deny;
    if (result === undefined || (!visible && grant.inputLimits)) throw Error("Unknown or leaked policy");
    let easier = false;
    for (const { args, accepts } of requests) {
      const accepted = visible && !!mcpInputSelection(tool, grant.inputLimits ?? [], args);
      if (accepted !== (accepts[i] && accepts[j]) || !!accepts[result] !== accepted) throw Error("Different conjunction");
      if (!accepts[i] && accepts[j]) easier = true;
      allowed += Number(accepted);
      cases++;
    }
    const diff = compareMcpBoundaries("workspace", x.layer, y.layer);
    if (diff.mayExpand.includes("changeInputs") !== easier || !!diff.underlying?.relaxesSafety !== easier ||
        relaxesMcpInputLimits(x.layer.inputLimits, y.layer.inputLimits) !== easier) throw Error("Different expansion");
    relaxed += Number(easier);
    dropped += Number(!visible);
    table += result.toString(16).padStart(3, "0");
    join[i * (deny + 1) + j] = result;
  }
  const meet = (x: number, y: number) => join[x * (deny + 1) + y]!;
  for (let i = 0; i < deny; i++) for (let j = 0; j < deny; j++) {
    if (meet(i, i) !== i || meet(i, j) !== meet(j, i)) throw Error("Order or duplicate mattered");
    for (let k = 0; k < deny; k++) {
      if (meet(meet(i, j), k) !== meet(i, meet(j, k))) throw Error("Grouping mattered");
      triples++;
    }
  }
  console.log("MCP_INPUT_LIMITS " + JSON.stringify({ policies: all.length, cases, allowed, dropped, relaxed, triples, digest: await mcpDigest(table) }));
  expect(cases).toBe(256 ** 2 * 144);
  expect(triples).toBe(256 ** 3);
}, 180_000);
