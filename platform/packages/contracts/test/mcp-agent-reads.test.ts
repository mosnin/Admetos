import { expect, it } from "vitest";
import {
  AGENT_AUTHORITY_APP, MCP_AGENT_READ_AUDIENCE, MCP_INHERIT, MCP_STATELESS_VERSION, McpAgentReadGrant,
  bindMcpAgentReads, formatMcpReadList, mcpAccess, mcpAgentReadClaims, mcpAgentReadDigest, mcpAgentReadIndex,
  mcpAgentReadPlan, mcpBinding, mcpDigest, mcpFixedReadInputs, mcpFixedReadProof, type McpBoundary,
  type McpProduct, type Scope, type ToolPolicyDeclaration, packMcpAgentReads, unpackMcpAgentReads,
  McpClientRules, compareMcpBoundaries, mcpClientAllowed, mcpBoundaryApplies, mcpAgentRequirement,
  AGENT_TOKEN_GRANT, MCP_PILOT_READ_SCOPES, MCP_MIXED_READ_SCOPES, isMcpReadScope,
} from "../src/index.js";

const read: Scope = "context:read";
const mix: Scope = "drive:app";
const agent = { kind: "agent" as const };
const tool = (name: string, scopes: Scope[] = [read]): ToolPolicyDeclaration => ({
  name, access: { principals: ["person", "agent"], scopes }, effect: "read",
});
const app = (id: string, tools: ToolPolicyDeclaration[]): McpProduct => ({
  id, mcp: "https://" + id + ".example.org/mcp", protocolVersion: MCP_STATELESS_VERSION,
  tools, scopes: [mix, read, "drive:read"], agentScopes: [mix, read],
});
const report = app("notes", [tool("z"), tool("b"), { ...tool("add"), effect: "write" }, tool("c", [mix]), tool("b2")]);
const other = app("notes-b", [tool("x", [read, mix]), tool("y")]);
const apps = [other, report];
const text = formatMcpReadList({ principal: "agent", rows: [
  { name: "notes_z", scopes: [read] }, { name: "notes-b_x", scopes: [read, mix] }, { name: "notes_b", scopes: [read] },
] });
const args = '{"notes_z":{},"notes_b":{"file":"x"},"notes-b_x":{"file":"y"}}';
const inputs = (await mcpFixedReadInputs(args, mcpAgentReadPlan(text)!.rows.map(r => r.name), crypto.randomUUID()))!;
const grant = (await bindMcpAgentReads(text, apps, inputs))!;
const bind = await mcpBinding(report);
const custom = (tools: string[], binding = bind): McpBoundary => ({
  version: 1, mode: "custom", apps: [{ app: "notes", binding, scopes: [read], tools }], graph: true,
});
const access = (connection: McpBoundary = MCP_INHERIT, parent: McpBoundary = MCP_INHERIT) =>
  mcpAccess([parent], connection, agent, mcpAgentReadIndex(grant));

it("pins lexical tool positions and maps exact argument approvals by full federated name", async () => {
  expect(grant.apps).toEqual([
    { app: "notes", binding: bind, slots: [1, 4] }, { app: "notes-b", binding: await mcpBinding(other), slots: [0] },
  ]);
  expect(grant.digest).toEqual(await mcpAgentReadDigest(text, grant));
  expect(grant.digest).not.toEqual(await mcpAgentReadDigest(text, { ...grant, inputs: undefined }));
  expect(JSON.stringify(grant)).not.toMatch(/file|notes_z|notes-b_x/);
  const tokens = access();
  expect(tokens.candidates).toEqual(["notes", "notes-b"]);
  expect(tokens.graph).toBe(false);
  expect(tokens.graphTools).toEqual([]);
  for (const p of [report, other]) {
    const out = await tokens.apply({ ...p, tools: [...p.tools].reverse() }, p.scopes, "agent");
    expect(out?.restricted).toBe(true);
    expect(out?.tools.map(t => t.name).sort()).toEqual(p === report ? ["b", "z"] : ["x"]);
    expect(out?.scopes.sort()).toEqual(p === report ? [read] : [read, mix]);
  }
  for (const [name, value] of Object.entries(JSON.parse(args))) {
    const [a, t] = name.split("_") as [string, string];
    const proof = await mcpFixedReadProof(inputs.nonce, a, t, value);
    expect(tokens.matchesInput(a, t, proof)).toBe(true);
    expect(tokens.matchesInput(a, t, undefined)).toBe(false);
    expect(tokens.matchesInput(a, "b2", proof)).toBe(false);
    expect(tokens.matchesInput(a, t, { ...proof!, digest: inputs.hashes.find(h => h !== proof?.digest)! })).toBe(false);
  }
});

it("commits the group requirement to the signed agent run without changing a product slot", async () => {
  const required = { ...inputs, issueTogether: true as const };
  expect(await bindMcpAgentReads(text, apps, required)).toBeUndefined();
  const before = (await bindMcpAgentReads(text, apps, inputs, true))!;
  const after = (await bindMcpAgentReads(text, apps, required, true))!;
  expect(after.apps).toEqual(before.apps);
  expect(after.inputs).toEqual(required);
  expect(after.digest).toEqual(await mcpAgentReadDigest(text, after));
  expect(after.digest).not.toEqual(before.digest);
  expect(McpAgentReadGrant.safeParse({ ...after, oncePerTool: undefined }).success).toBe(false);
});

it("never supplies missing enrollment, changes caller type or grants a sibling read", async () => {
  const required: McpBoundary = { version: 1, mode: "inherit", requireSelection: true };
  const one = access(custom(["b", "b2"]), required);
  expect(one.candidates).toEqual(["notes"]);
  expect((await one.apply(report, [read], "agent"))?.tools.map(t => t.name)).toEqual(["b"]);
  for (const narrowed of [
    access(MCP_INHERIT, required), access(custom(["b"]), custom(["z"])),
    access({ ...MCP_INHERIT, safety: "paused" }), access(custom(["b"], grant.digest)),
    access(MCP_INHERIT, { version: 1, mode: "off" }), access({ version: 1, mode: "inherit", expiresAt: 1 }),
    mcpAccess([], MCP_INHERIT, { kind: "key" }, mcpAgentReadIndex(grant)),
    mcpAccess([], undefined, agent, mcpAgentReadIndex(grant)),
  ]) expect(await narrowed.apply(report, [read], "agent")).toBeNull();
  expect(await one.apply(report, [read], "person")).toBeNull();
  expect(await one.apply(report, [mix], "agent")).toBeNull();
  expect(await one.apply(other, [read, mix], "agent")).toBeNull();
  expect(await access().apply(app("else", report.tools), [read], "agent")).toBeNull();
  expect(await access({ ...MCP_INHERIT, safety: "basic" }).apply(other, [read, mix], "agent")).toBeNull();
});

it("refuses incomplete or changed installations, mixed principals and implicit tools", async () => {
  const alternate = text.replace("notes_b ", "notes_c ");
  for (const value of [alternate, text.replace("agent", "person"), text.replace("notes_z", "notes_add"),
    text.replace("context:read drive:app", "context:read"), text.replace("notes_b", "notes_absent"),
    text.trim(), text.replaceAll("\n", "\r\n"), text.replace("drive:app", "catalog:call")]) {
    expect(await bindMcpAgentReads(value, apps)).toBeUndefined();
  }
  expect(await bindMcpAgentReads(text, [report, report])).toBeUndefined();
  expect(await bindMcpAgentReads(text, [...apps, other])).toBeUndefined();
  expect(await bindMcpAgentReads(text, [report])).toBeUndefined();
  expect(await bindMcpAgentReads(text, apps, { ...inputs, hashes: inputs.hashes.slice(1) })).toBeUndefined();
  for (const patch of [
    { agentScopes: [] }, { scopes: [mix] }, { protocolVersion: undefined },
    { tools: report.tools.slice(1) }, { tools: [...report.tools, tool("z")] },
    { tools: [...report.tools, { name: "legacy", effect: "read" as const }] },
    { tools: [{ ...tool("z"), credential: true as const }, ...report.tools.slice(1)] },
    { tools: [{ ...tool("z"), access: { principals: ["person" as const], scopes: [read] } }, ...report.tools.slice(1)] },
  ]) {
    const p: McpProduct = { ...report, ...patch };
    expect(await bindMcpAgentReads(text, [p, other])).toBeUndefined();
    expect(await access().apply(p, p.scopes, "agent")).toBeNull();
  }
  for (const change of [
    { ...report, mcp: "https://other.example/mcp" },
    { ...report, tools: [...report.tools, tool("a")] },
    { ...report, tools: [{ ...tool("z"), output: "trusted" as const }, ...report.tools.slice(1)] },
  ]) expect(await access().apply(change, [read], "agent")).toBeNull();
});

it("rejects invalid slot sets, ambiguous token types and expired or overlong assertions", () => {
  const claims = { sub: "agent:agt_example_1", iss: "https://accounts.example", app: AGENT_AUTHORITY_APP,
    client_id: "gov", aud: MCP_AGENT_READ_AUDIENCE, iat: 100, exp: 400, jti: "run-0001",
    scope: [read, mix].join(" "), agent: { id: "agt_example_1", name: "Review" },
    org: { id: "org_abc", slug: "acme", name: "Acme", role: "agent" }, admetos_agent_reads: grant };
  expect(mcpAgentReadClaims(claims, 100)?.admetos_agent_reads).toEqual(grant);
  expect(mcpAgentReadClaims(claims, 99)).toBeUndefined();
  expect(mcpAgentReadClaims(claims, 400)).toBeUndefined();
  for (const edit of [
    { exp: 401 }, { exp: 100 }, { exp: 0 }, { iat: 101 }, { aud: [claims.aud] }, { app: "else" }, { org: { ...claims.org, role: "owner" } },
    { org: { ...claims.org, teams: ["team_a"] } }, { org: { ...claims.org, membershipVersion: 1 } },
    { agent: { ...claims.agent, role: "operator" } },
    { key: "any" }, { sid: "id" }, { admetos_mcp: {} }, { cnf: {} }, { act: {} }, { admetos_agent_reads: undefined },
    { sub: "agent:agt_example_2" }, { scope: "" }, { scope: mix + " " + read }, { scope: read + " " + read }, { scope: "wallet:charge" },
  ]) expect(mcpAgentReadClaims({ ...claims, ...edit }, 100)).toBeUndefined();
  const [a, b] = grant.apps;
  for (const patch of [
    { apps: [] }, { apps: [a, a] }, { apps: [b, a] }, { apps: [b] }, { digest: "abc" }, { scope: read }, { v: 2 },
    ...[[], [0, 0], [1, 0], [0, -1], [1, 1.2], [0, 500]].map(slots => ({ apps: [{ ...a, slots }, b] })),
  ]) expect(McpAgentReadGrant.safeParse({ ...grant, ...patch }).success).toBe(false);
});

it("keeps 64 maximum names on twelve 500-tool products compact, without aliasing the last positions", async () => {
  const products = Array.from({ length: 12 }, (_, i) => app("a".repeat(38) + String(i).padStart(2, "0"),
    Array.from({ length: 500 }, (_, j) => tool("t".repeat(125) + String(j).padStart(3, "0")))));
  const rows = products.flatMap((p, i) => p.tools.slice(i < 4 ? -6 : -5).map(t => ({
    name: p.id + "_" + t.name, scopes: [read],
  })));
  const long = formatMcpReadList({ principal: "agent", rows });
  const wide = (await bindMcpAgentReads(long, products))!;
  expect(rows).toHaveLength(64);
  expect(wide.apps).toHaveLength(12);
  expect(JSON.stringify(wide).length).toBeLessThanOrEqual(2304);
  const live = mcpAccess([], MCP_INHERIT, agent, mcpAgentReadIndex(wide));
  for (const [i, p] of products.entries()) {
    const out = await live.apply(p, [read], "agent");
    expect(out?.tools).toEqual(p.tools.slice(i < 4 ? -6 : -5));
    expect(out?.restricted).toBe(true);
  }
  const onePerApp = rows.filter(row => row.name.endsWith("499"));
  const narrow = formatMcpReadList({ principal: "agent", rows: onePerApp });
  const blank = JSON.stringify(Object.fromEntries(onePerApp.map(({ name }) => [name, {}])));
  const proofs = await mcpFixedReadInputs(blank, onePerApp.map(r => r.name), crypto.randomUUID());
  const fixed = (await bindMcpAgentReads(narrow, products, proofs))!;
  expect(fixed.inputs?.hashes).toHaveLength(12);
  expect(JSON.stringify(fixed).length).toBeLessThanOrEqual(3072);
}, 15_000);

it.runIf(process.env.MCP_AGENT_READ_GRID === "1")("intersects every run, live grant, scope and registration order on five reads", async () => {
  const names = ["a", "a.b", "a_b", "ab", "b"];
  const requirements = [1, 2, 3, 1, 2];
  const scopes = (i: number) => [read, mix].filter((_, j) => i & (1 << j));
  const catalog = names.map((name, i) => tool(name, scopes(requirements[i]!)));
  const subset = (mask: number) => names.filter((_, j) => mask & (1 << j));
  const product = app("readers", catalog);
  const pin = await mcpBinding(product);
  function orders(rows: ToolPolicyDeclaration[]): ToolPolicyDeclaration[][] {
    if (!rows.length) return [[]];
    return rows.flatMap((x, i) => orders(rows.filter((_, j) => i !== j)).map(xs => [x, ...xs]));
  }
  const variants = orders(catalog).map(rows => app(product.id, rows));
  const ceilings: McpBoundary[] = Array.from({ length: 32 }, (_, mask) => ({
    version: 1, mode: "custom", graph: true,
    apps: mask ? [{ app: product.id, binding: pin, scopes: [read, mix], tools: subset(mask) }] : [],
  }));
  let table = "", cases = 0, allowed = 0, empty = 0;
  for (let request = 1; request < 32; request++) {
    const list = formatMcpReadList({ principal: "agent", rows: subset(request).map(t => ({
      name: product.id + "_" + t, scopes: scopes(requirements[names.indexOf(t)]!),
    })) });
    const plan = (await bindMcpAgentReads(list, [product]))!;
    for (let live = 0; live < 32; live++) {
      const selected = mcpAccess([MCP_INHERIT], ceilings[live], agent, mcpAgentReadIndex(plan));
      if (selected.graph || !selected.restricted) throw Error("Unexpected ambient permission");
      for (let scope = 0; scope < 4; scope++) {
        const available = scopes(scope);
        const permitted = requirements.reduce((mask, required, i) =>
          mask | ((scope & required) === required ? 1 << i : 0), 0) & request & live;
        const necessary = requirements.reduce((mask, required, i) => mask | (permitted & (1 << i) ? required : 0), 0);
        for (const p of variants) {
          const outcome = await selected.apply(p, available, "agent");
          const actual = outcome?.tools.reduce((mask, t) => mask | (1 << names.indexOf(t.name)), 0) ?? 0;
          if (actual !== permitted || !!permitted !== !!outcome || (outcome && (!outcome.restricted ||
              outcome.scopes.join(" ") !== scopes(necessary).join(" ")))) throw Error("Wrong effective selection");
          table += actual.toString(16).padStart(2, "0");
          allowed += outcome?.tools.length ?? 0;
          empty += Number(!outcome);
          cases++;
        }
      }
    }
  }
  expect(cases).toBe(31 * 32 * 4 * 120);
  console.log("MCP_AGENT_READ_GRID " + JSON.stringify({ cases, allowed, empty, digest: await mcpDigest(table) }));
}, 300_000);

it("fits every reviewed scope, maximum names and a 200-character identity in the existing OAuth form", () => {
  const scopes = [...MCP_PILOT_READ_SCOPES, ...MCP_MIXED_READ_SCOPES].filter(isMcpReadScope);
  expect(scopes).toHaveLength(13);
  const dense = formatMcpReadList({ principal: "agent", rows: Array.from({ length: 64 }, (_, i) => ({
    name: "a".repeat(38) + String(i % 12).padStart(2, "0") + "_" + "s".repeat(126) + String(i).padStart(2, "0"),
    scopes,
  })) });
  const form = (wire: string) => new URLSearchParams({
    grant_type: AGENT_TOKEN_GRANT, org: "o".repeat(200), agent_id: "agt_" + "a".repeat(64),
    agent_name: "文".repeat(200), resource: MCP_AGENT_READ_AUDIENCE, admetos_reads: wire, admetos_ttl: "300",
  }).toString();
  const wire = packMcpAgentReads(dense);
  expect(unpackMcpAgentReads(wire)).toBe(dense);
  expect(wire.length).toBeLessThanOrEqual(12 * 1024);
  expect(form(dense).length).toBeGreaterThan(16 * 1024);
  expect(form(wire).length).toBeLessThanOrEqual(16 * 1024);
  const doc = "admetos.read-list/v1 agent\nnotes_first context:read drive:app\nnotes_last drive:app\n";
  const valid = "admetos.agent-reads/v1 context:read drive:app\nnotes_first ab\nnotes_last b\n";
  expect(packMcpAgentReads(doc)).toBe(valid);
  expect(unpackMcpAgentReads(valid)).toBe(doc);
  for (const bad of [doc, "", valid.trim(), valid + "\n", valid.replace("v1", "v2"), valid.replace("ab", "ba"),
    valid.replace("ab", "aa"), valid.replace("ab", "ac"), valid.replace("ab", "ab a"), valid.replace("ab", ""),
    valid.replace("_last", "_first"), valid.replace("drive:app", "drive:app org:read"), valid.replaceAll("\n", "\r\n"),
    valid.replace("context:read", "drive:app"), valid.replace("context:read", "cards:pay"), "x".repeat(12289),
  ]) expect(unpackMcpAgentReads(bad)).toBeUndefined();
});

it("reports and enforces the nested agent profiles while preserving each independent permission", async () => {
  const all = { keys: true, agents: true, specialists: true, oauth: "all" as const, approved: [] };
  const choices = [{ ...all, agents: false }, { ...all, agentReads: "fixed" }, { ...all, agentReads: "selected" }, all]
    .map(r => McpClientRules.parse(r));
  for (const patch of [{ agents: false, agentReads: "fixed" }, { agentReads: "unknown" }, { agentReads: false }]) {
    expect(McpClientRules.safeParse({ ...all, ...patch }).success).toBe(false);
  }
  const plain = (await bindMcpAgentReads(text, apps))!;
  const runs = [mcpAgentReadIndex(grant), mcpAgentReadIndex(plain), undefined];
  const results: number[] = [], changes = [];
  for (const [n, rule] of choices.entries()) {
    for (const [k, alternative] of choices.entries()) {
      const delta = compareMcpBoundaries("workspace", { ...MCP_INHERIT, clients: rule },
        { ...MCP_INHERIT, clients: alternative });
      expect(delta).toMatchObject({
        mayExpand: k > n ? ["agents"] : [], mayReduce: k < n ? ["agents"] : [],
      });
      changes.push(delta.relation);
    }
    for (const otherKind of ["key", "oauth", "specialist"] as const) {
      expect(mcpClientAllowed(rule, { kind: otherKind })).toBe(true);
    }
    for (const [j, run] of runs.entries()) {
      expect(mcpClientAllowed(rule, agent, run)).toBe(n > j);
      for (let flags = 0; flags < 256; flags++) {
        const bit = (i: number) => !!(flags & 2 ** i);
        const parent: McpBoundary = {
          version: 1, mode: "inherit", clients: rule, ...(bit(0) && { requireSelection: true }),
          ...(bit(1) && { expiresAt: 1 }), ...(bit(2) && { safety: "paused" }),
        };
        const saved = bit(3) ? custom(bit(4) ? ["z"] : ["b"], bit(5) ? grant.digest : bind) : MCP_INHERIT;
        const connection = bit(6) ? { version: 1, mode: "off" } as const : saved;
        const current = mcpAccess([parent], connection, agent, run);
        const effective = await current.apply(report, bit(7) ? [] : [read], "agent");
        const common = n > j && (!bit(0) || bit(3)) && !bit(1) && !bit(2) && !bit(6);
        const readOK = common && !bit(7) && (!bit(3) || (!bit(4) && !bit(5)));
        const graphOK = common && j === 2;
        const value = Number(effective?.tools.some(t => t.name === "b") ?? false) + Number(current.graph) * 2;
        if (value !== +readOK + Number(graphOK) * 2) throw Error("Incorrect profile at " + [n, j, flags].join("/"));
        results.push(value);
      }
    }
  }
  if (process.env.MCP_AGENT_READ_GRID === "1") {
    console.log("MCP_AGENT_MODES " + JSON.stringify({ results: results.join(""), changes }));
  }
}, 15_000);

it("takes the stricter workspace or named-agent rule across every credential and ceiling", async () => {
  const permits = ["once", "fixed", "selected", undefined] as const;
  const agents = permits.map(agentReads => ({ ...MCP_INHERIT, ...(agentReads && { agentReads }) }));
  const all = { keys: true, agents: true, specialists: true, oauth: "all" as const, approved: [] };
  const rules = [{ ...all, agents: false }, ...permits.map(agentReads => ({ ...all, ...(agentReads && { agentReads }) }))]
    .map(r => McpClientRules.parse(r));
  const workspaces = rules.map(clients => ({ ...MCP_INHERIT, clients }));
  const once = mcpAgentReadIndex((await bindMcpAgentReads(text, apps, inputs, true))!);
  const runs = [once, mcpAgentReadIndex(grant), mcpAgentReadIndex((await bindMcpAgentReads(text, apps))!), undefined];
  const transitions = [];
  for (const [kind, choices] of [["workspace", workspaces], ["agent", agents]] as const) {
    for (const [a, before] of choices.entries()) {
      for (const [b, after] of choices.entries()) {
        const c = compareMcpBoundaries(kind, before, after);
        transitions.push(c.relation);
        expect(c.mayExpand).toEqual(b > a ? ["agents"] : []);
        expect(c.mayReduce).toEqual(b < a ? ["agents"] : []);
        if (kind === "agent" && a !== b) {
          const paused = compareMcpBoundaries(kind, { ...before, safety: "paused" }, { ...after, safety: "paused" });
          expect(paused).toMatchObject({ underlying: { identical: true, relaxesSafety: b > a } });
        }
      }
    }
  }
  const misplaced = agents[0]!;
  for (const kind of ["workspace", "team", "person", "client", "key"] as const) {
    expect(mcpBoundaryApplies(kind, misplaced)).toBe(false);
    expect(() => compareMcpBoundaries(kind, MCP_INHERIT, misplaced)).toThrow();
  }
  for (const access of [mcpAccess([misplaced], MCP_INHERIT, agent, once), mcpAccess([], misplaced),
    mcpAccess([], misplaced, { kind: "oauth" }), mcpAccess([], misplaced, { kind: "key" }),
    mcpAccess([], misplaced, { kind: "specialist" })]) {
    expect(access.candidates).toEqual([]);
    expect(access.graph).toBe(false);
    expect(await access.apply(report, [read], "agent")).toBeNull();
  }
  expect(McpClientRules.safeParse({ ...all, agents: false, agentReads: "once" }).success).toBe(false);
  const observed: number[] = [];
  for (const [w, clients] of rules.entries()) {
    for (const [a, requirement] of permits.entries()) {
      if (w) expect(mcpAgentRequirement(clients.agentReads, requirement)).toBe(permits[Math.min(w - 1, a)]);
      for (const [k, run] of runs.entries()) {
        for (let bits = 0; bits < 256; bits++) {
          const bit = (i: number) => !!(bits & 2 ** i);
          const parent: McpBoundary = {
            version: 1, mode: "inherit", clients, ...(bit(0) && { requireSelection: true }),
            ...(bit(1) && { expiresAt: 1 }), ...(bit(2) && { safety: "paused" }),
          };
          const saved = bit(3) ? custom(bit(4) ? ["z"] : ["b"], bit(5) ? grant.digest : bind) : MCP_INHERIT;
          const chosen = bit(6) ? { version: 1, mode: "off" } as const : saved;
          const selection: McpBoundary = { ...chosen, ...(requirement && { agentReads: requirement }) };
          const access = mcpAccess([parent], selection, agent, run);
          const actual = await access.apply(report, bit(7) ? [] : [read], "agent");
          const active = w > k && a >= k && (!bit(0) || bit(3)) && !bit(1) && !bit(2) && !bit(6);
          const mayRead = active && !bit(7) && (!bit(3) || (!bit(4) && !bit(5)));
          const value = Number(actual?.tools.some(t => t.name === "b") ?? false) + Number(access.graph) * 2;
          if (value !== +mayRead + Number(active && !run) * 2) throw Error("Agent ceiling " + [w, a, k, bits].join("/"));
          observed.push(value);
        }
      }
    }
  }
  if (process.env.MCP_AGENT_READ_GRID === "1") {
    console.log("MCP_AGENT_REQUIREMENTS " + JSON.stringify({ observed: observed.join(""), transitions }));
  }
}, 35_000);
