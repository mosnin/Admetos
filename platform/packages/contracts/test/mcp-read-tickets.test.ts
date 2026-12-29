import { expect, it } from "vitest";
import {
  MCP_INHERIT, MCP_STATELESS_VERSION, McpBoundary, ToolPolicyDeclaration, admitsReadTicket, admitsTool,
  bindMcpAgentReads, AppManifest, manifestProblems, declarationTightens, effectiveDeclaration, formatMcpReadList, mcpAccess,
  mcpAgentReadIndex, mcpBinding, mcpDigest, mcpFixedReadInputs, mcpListCatalog, toolChanges,
  type McpConnection, type McpProduct, type Scope,
} from "../src/index.js";

const tickets = [undefined, "single-use", "fixed-single-use"] as const;
const scopes: Scope[] = ["context:read"];
const tool = (level: number, name = "first"): ToolPolicyDeclaration => ({
  name, effect: "read", output: "untrusted", access: { principals: ["person", "agent"], scopes, personRoles: ["member"] },
  ...(level ? { readTicket: tickets[level] } : {}),
});
const product = (first: ToolPolicyDeclaration): McpProduct => ({
  id: "notes", mcp: "https://notes.example.org/mcp", scopes, agentScopes: scopes,
  protocolVersion: MCP_STATELESS_VERSION, tools: [first, tool(0, "second")],
});

it("accepts only stateless ticketed reads eligible for a bounded key or agent run", () => {
  const { mcp: url, tools } = product(tool(2));
  const valid = (protocolVersion: unknown, declarations: unknown[]) => {
    const result = AppManifest.safeParse({
      manifestVersion: 1, id: "notes", name: "Notes", description: "Workspace notes.",
      homepage: new URL(url).origin, publisher: { name: "Example", url: "https://example.org" },
      auth: { scopes: [...scopes, "openid", "research:read"], agents: { scopes: [...scopes, "research:read"] },
        redirectUris: [url + "/callback"], backchannelLogoutUri: url + "/logout" },
      mcp: { url, protocolVersion, tools: declarations },
    });
    return result.success && !manifestProblems(result.data).length;
  };
  for (const level of [1, 2]) {
    const first = tool(level);
    expect(valid(MCP_STATELESS_VERSION, [first])).toBe(true);
    expect(valid(undefined, [first])).toBe(false);
    expect(valid(MCP_STATELESS_VERSION, [first, { ...tools[1], access: undefined }])).toBe(false);
    for (const change of [{ effect: "write" }, { credential: true }, { irreversible: true }, { areas: ["secrets"] },
      { readTicket: true }, { readTicket: "once" }, { access: undefined }, { access: { ...first.access, scopes: ["research:read"] } }]) {
      expect(valid(MCP_STATELESS_VERSION, [{ ...first, ...change }])).toBe(false);
    }
    const write: ToolPolicyDeclaration = { ...tool(0), effect: "write" };
    for (const [a, b] of [[write, first], [first, write], [first]] as const) {
      expect(admitsTool(effectiveDeclaration(a, b), scopes, "person", "member")).toBe(false);
    }
  }
  expect(admitsReadTicket("invalid" as never, true, true)).toBe(false);
});

it("binds the entire product ticket policy to all listing subsets across a rolling release", async () => {
  const names = ["first", "second", "third", "fourth"];
  const ordinary = mcpListCatalog("notes", names);
  const digests = new Set<string>();
  for (let mask = 0; mask < 81; mask++) {
    const tools = names.map((name, i) => tool(Math.floor(mask / 3 ** i) % 3, name));
    const issuer = mcpListCatalog("notes", tools);
    const target = mcpListCatalog("notes", tools.slice().reverse());
    const selection = await issuer.issue([names[0]!]);
    expect([...await target.open(selection)]).toEqual(["first"]);
    expect(digests.has(selection.catalog)).toBe(false);
    digests.add(selection.catalog);
    if (mask) {
      await expect(ordinary.open(selection)).rejects.toThrow(/catalog/);
      await expect(target.open(await ordinary.issue(names))).rejects.toThrow(/catalog/);
    } else {
      expect(await ordinary.issue(["first"])).toEqual(selection);
      expect(selection.catalog).toBe(await mcpDigest(["admetos.mcp-list/v1", "notes", names.slice().sort()]));
    }
  }
  expect(digests.size).toBe(81);
});

const names = ["first", "second"];
const agentList = formatMcpReadList({ principal: "agent", rows: names.map(n => ({ name: "notes_" + n, scopes })) });
const args = (await mcpFixedReadInputs('{"notes_first":{},"notes_second":{}}',
  names.map(n => "notes_" + n), crypto.randomUUID()))!;
const stale = await mcpDigest("different");
const clients = ["oauth", "selected-oauth", "key", "list", "exact", "limited", "both",
  "agent", "agent-list", "agent-exact", "agent-once"] as const;

it("keeps the stronger minimum through installation, issuer approval and ticket verification", async () => {
  const bindings = new Set<string>();
  for (let pinned = 0; pinned < 3; pinned++) for (let current = 0; current < 3; current++) {
    const [a, b] = [tool(pinned), tool(current)];
    const declaration = effectiveDeclaration(a, b);
    const level = Math.max(pinned, current);
    expect(declaration.readTicket).toBe(tickets[level]);
    expect(declarationTightens(a, b)).toBe(current >= pinned);
    expect(toolChanges([a], [b])[0]?.kind).toEqual(pinned === current ? undefined : current < pinned ? "loosened" : "tightened");
    const app = product(declaration);
    bindings.add(await mcpBinding(app));
    for (let mode = 0; mode <= 2; mode++) {
      const approved = await bindMcpAgentReads(agentList, [app], mode ? args : undefined, mode === 2 ? true : undefined);
      expect(!!approved).toBe(!level || mode === 2);
    }
    for (const limited of [false, true]) for (const fixed of [false, true]) {
      expect(admitsReadTicket(declaration.readTicket, limited, fixed)).toBe(!level || (limited && (fixed || level === 1)));
    }
  }
  expect(bindings.size).toBe(3);
});

it.runIf(process.env.MCP_READ_TICKETS === "1")("checks each credential against all saved and registered minima", async () => {
  let observed = "", changed = "", cases = 0;
  for (let pinned = 0; pinned < 3; pinned++) for (let current = 0; current < 3; current++) {
    const first = effectiveDeclaration(tool(pinned), tool(current));
    const level = Math.max(pinned, current);
    const app = product(first);
    const binding = await mcpBinding(app);
    const entry = { app: app.id, tools: names, scopes, binding };
    const custom = { version: 1 as const, mode: "custom" as const, graph: false, apps: [entry] };
    changed += String(tickets.indexOf(first.readTicket));
    for (const [i, client] of clients.entries()) {
      const agent = i >= 7, key = i >= 3 && !agent;
      const strong = i === 6 || i === 10;
      const via: McpConnection = agent ? { kind: "agent" } : i < 2 ? { kind: "oauth" } : { kind: "key", requiresSelection: key };
      const connection = key ? McpBoundary.parse({ ...custom, expiresAt: Math.floor(Date.now() / 1000) + 300,
        fixedReadListDigest: stale, ...(i >= 5 && { readGrantLimit: 1 }), ...((i === 4 || i === 6) && { fixedReadInputs: args }),
      }) : i === 1 ? custom : MCP_INHERIT;
      // Present a structurally valid index even for credentials that a
      // current issuer refuses. The live evaluator must enforce the floor.
      const run = i >= 8 ? mcpAgentReadIndex({
        v: 1, digest: stale, apps: [{ app: app.id, binding, slots: [0, 1] }],
        ...(i >= 9 && { inputs: args }), ...(i === 10 && { oncePerTool: true as const }),
      }) : undefined;
      for (let mask = 0; mask < 128; mask++) {
        const select = mask & 3;
        const parent: McpBoundary = McpBoundary.parse({
          ...(select ? { ...custom, apps: [{ ...entry, tools: select === 2 ? ["second"] : ["first"],
            binding: select === 3 ? stale : binding }] } : MCP_INHERIT),
          ...(mask & 4 && { requireSelection: true }), ...(mask & 8 && { safety: "paused" }),
        });
        const peer: McpBoundary = mask & 64 ? { ...custom, apps: [{ ...entry, tools: ["first"] }] } : MCP_INHERIT;
        const access = mcpAccess([parent, peer], connection, via, run);
        const principal = agent ? "agent" : "person";
        const role = mask & 16 ? "owner" : "member";
        const available = mask & 32 ? [] : scopes;
        const bits = (grant: Awaited<ReturnType<typeof access.apply>>) => grant?.tools.reduce((n, t) =>
          n | (t.name === "first" ? 1 : 2), 0) ?? 0;
        const issued = bits(await access.apply(app, available, principal, role));
        const offered = bits(await access.choices(app, available, principal, role));
        const active = select !== 3 && !(mask & 40) && (agent || role === "member") &&
          (!(mask & 4) || i === 1 || key);
        const visible = active ? Number(select !== 2) + 2 * Number(select !== 1 && !(mask & 64)) : 0;
        const permitted = !level || strong || (level === 1 && i === 5) ? visible : visible & 2;
        if (issued !== permitted || offered !== visible) throw Error([pinned, current, client, mask, issued, offered].join("/"));
        observed += (issued + 4 * offered).toString(16);
        cases++;
      }
    }
  }
  expect(cases).toBe(12672);
  console.log("MCP_READ_TICKET_RULES " + JSON.stringify({ cases, changed, digest: await mcpDigest(observed) }));
}, 90_000);
