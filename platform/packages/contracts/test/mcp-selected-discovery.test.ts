import { expect, it } from "vitest";
import {
  MCP_STATELESS_VERSION, McpDiscoveryRequest, McpExchangePermit, McpPermit,
  mcpAuthority, mcpExchangeTools, mcpIssuedPermit, mcpListRequest, mcpListSelectionSize, mcpPermit,
  type McpDestinationGrant, type ToolPolicyDeclaration,
} from "../src/index.js";

const names = ["a", "b", "c", "d", "e", "f"];
const granted = (tools = names): McpDestinationGrant => ({
  id: "notes", mcp: "https://notes.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION,
  scopes: ["context:read", "context:write", "drive:read"],
  tools: tools.map((name, i) => ({ name, effect: "read", access: {
    scopes: [i % 2 ? "context:read" : "drive:read"], principals: ["person"],
  } })),
});

it("binds each subset of six names, including a full selection, to a different discovery permit", async () => {
  const app = granted();
  const full = await mcpListRequest(app);
  expect(full).toEqual(await mcpPermit(app));
  expect(full).toEqual({ ...await mcpAuthority(app), purpose: "list" });
  const authorities = new Set([full.authority]);
  for (let i = 1; i < 64; i++) {
    const selected = names.filter((_, j) => i & (1 << j));
    const permit = McpExchangePermit.parse(await mcpListRequest(app, selected));
    expect(McpPermit.safeParse(permit).success).toBe(false);
    const issued = mcpIssuedPermit(permit);
    expect(McpPermit.parse(issued)).toEqual({ ...full, authority: permit.authority });
    expect(mcpExchangeTools(app, permit)?.map(t => t.name)).toEqual(selected);
    const reversed = { ...app, scopes: [...app.scopes].reverse(), tools: [...app.tools!].reverse() };
    expect(await mcpListRequest(reversed, selected)).toEqual(permit);
    authorities.add(permit.authority);
  }
  expect(authorities.size).toBe(64);
  const [minimal, changed] = await Promise.all([mcpListRequest(app, ["a"]), mcpListRequest(granted(["a"]), ["a"])]);
  expect(minimal.authority).not.toBe(changed.authority);
});

it("accepts only exact explicit current reads for selection", async () => {
  const app = granted();
  const request = await mcpListRequest(app, ["a", "b"]);
  for (const delta of [
    { effect: "write" }, { effect: "external" }, { effect: "destructive" }, { irreversible: true },
    { access: undefined }, { credential: true }, { areas: ["secrets"] }, { name: "b" },
    { access: { principals: [], scopes: ["context:read"] } },
  ] satisfies Partial<ToolPolicyDeclaration>[]) {
    const tools = [...app.tools!];
    tools[0] = { ...tools[0]!, ...delta } as ToolPolicyDeclaration;
    expect(mcpExchangeTools({ ...app, tools }, request)).toBeUndefined();
  }
  expect(mcpExchangeTools({ ...app, protocolVersion: undefined }, request)).toBeUndefined();
  expect(mcpExchangeTools(granted(["b"]), request)).toBeUndefined();
  for (const onlyReads of [[], ["a", "a"], ["b", "a"], names.concat("g"), ["a".repeat(129)]]) {
    await expect(mcpListRequest(app, onlyReads)).rejects.toThrow();
    expect(McpExchangePermit.safeParse({ ...request, onlyReads }).success).toBe(false);
    expect(mcpExchangeTools(app, { ...request, onlyReads })).toBeUndefined();
  }
  for (const purpose of ["call", "status"]) expect(McpExchangePermit.safeParse({
    ...request, purpose, tool: "a", effect: "write", request: request.authority,
  }).success).toBe(false);
});

it("fits maximally sized legal selection requests in the existing private form budgets", async () => {
  const longest = names.map(n => n.repeat(128));
  const app = granted(longest);
  expect(JSON.stringify(await mcpListRequest(app, longest)).length).toBeLessThanOrEqual(1024);
  const items = await Promise.all(longest.map(async (name, i) => ({
    app: "a".repeat(39) + i, permit: await mcpListRequest(app, [name]),
  })));
  expect(JSON.stringify(McpDiscoveryRequest.parse(items)).length).toBeLessThanOrEqual(4096);
  const row = (permit: unknown) => ({ app: "notes", permit });
  expect(McpDiscoveryRequest.safeParse([row(await mcpListRequest(app, longest)), items[1]]).success).toBe(false);
  expect(McpDiscoveryRequest.safeParse([row(await mcpListRequest(app)), items[1]]).success).toBe(false);
  expect(McpDiscoveryRequest.safeParse([row(await mcpListRequest(app, longest.slice(1))), items[1]]).success).toBe(true);
});

it("refuses inconsistent list selection sizes without assuming a product name order", () => {
  const view = { v: 1, count: 4, catalog: "sha256:" + "0".repeat(64) };
  expect(mcpListSelectionSize({ ...view, bits: "Dw" })).toBe(4);
  for (const bits of ["", "AA", "DgA", "Dw==", "Dx", "gA", "++", null]) {
    expect(() => mcpListSelectionSize({ ...view, bits })).toThrow();
  }
});
