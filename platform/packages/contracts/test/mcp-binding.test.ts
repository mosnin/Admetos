import { describe, expect, it, vi } from "vitest";
import * as policy from "../src/policy.js";
import {
  MCP_STATELESS_VERSION, canonicalJson, mcpAccess, mcpBinding, prepareMcpBindingTools,
  type McpProduct, type ToolPolicyDeclaration,
} from "../src/index.js";

// Frozen encoder before D684. Keep it independent from the object branch
// in production, including omitting unrepresentable object properties.
function previous(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(previous).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && typeof v !== "function" && typeof v !== "symbol")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${previous(v)}`).join(",")}}`;
}

// Freeze the previous binding format independently, including undefined
// protocol, absent agent scope, string collation and nested array order.
async function reference(p: McpProduct) {
  const original = previous({
    id: p.id, url: p.mcp, protocolVersion: p.protocolVersion, agentScopes: [...p.agentScopes ?? []].sort(),
    scopes: [...p.scopes].sort(), tools: [...p.tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  });
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(original));
  return "sha256:" + Buffer.from(bytes).toString("hex");
}

function sample(): McpProduct {
  const two: ToolPolicyDeclaration[] = [
    { name: "zeta", effect: "read", access: { principals: ["person", "agent"], scopes: ["context:read"] } },
    { name: "alpha", effect: "write", environment: { argument: "🚗\\\"\n" }, areas: ["billing"] },
  ];
  return { id: "notes", mcp: "https://notes.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION,
    scopes: ["context:write", "context:read"], agentScopes: ["context:read"], tools: two };
}

describe("compiled product binding", () => {
  it("preserves exact canonical bytes across property order, escaping and omitted fields", () => {
    const keys = ["10", "2", "0", "Z", "é", "e\u0301", "__proto__", "a", "\u0000", "😀", "\ud800", "q\"\\", "", "\uffff"];
    const values = [1, -0, undefined, null, true, Infinity, ["a", undefined, 2, false], NaN, Symbol(), () => null,
      { value: "é", "\u0001": "x\n" }, false, "\udfff", [{ empty: {} }, []]];
    const fields = keys.map((key, index) => [key, values[index]]);
    for (let mask = 0; mask < 2 ** keys.length; mask++) {
      const selected = fields.filter((_, i) => mask & (1 << i));
      const expected = previous(Object.fromEntries(selected));
      if (canonicalJson(Object.fromEntries(selected)) !== expected ||
        canonicalJson(Object.fromEntries(selected.reverse())) !== expected) throw Error("encoding changed at " + mask);
    }
  });

  it("only retains the canonical tools at or under the UTF-16 charge and still hashes every binding", async () => {
    const p = sample();
    const bytes = canonicalJson(p.tools).length * 2;
    const expected = await reference(p);
    for (const max of [-1, Infinity, NaN, 0.25, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => prepareMcpBindingTools(p.tools, max)).toThrow(RangeError);
    }
    for (const limit of [0, bytes - 1, bytes, bytes + 1]) {
      const current = { ...p, tools: prepareMcpBindingTools(p.tools, limit) };
      const encode = vi.spyOn(policy, "canonicalJson");
      const digest = vi.spyOn(crypto.subtle, "digest");
      try {
        for (let i = 0; i < 4; i++) expect(await mcpBinding(current)).toBe(expected);
        const encodings = encode.mock.calls.filter(([value]) => Array.isArray(value) && value[0]?.name === "alpha");
        expect(encodings).toHaveLength(limit >= bytes ? 1 : 4);
        expect(digest).toHaveBeenCalledTimes(4);
      } finally {
        encode.mockRestore();
        digest.mockRestore();
      }
    }
  });

  it("checks the complete live installation even on a warm hit", async () => {
    const p = sample();
    p.tools = prepareMcpBindingTools(p.tools, 4096);
    const binding = await reference(p);
    const policy = mcpAccess([{ version: 1, mode: "custom", graph: false, apps: [
      { app: p.id, binding, scopes: ["context:read"], tools: ["zeta"] },
    ] }]);
    for (let mask = 0; mask < 64; mask++) {
      const candidate = {
        ...p, id: mask & 1 ? "tasks" : p.id, mcp: mask & 2 ? p.mcp + "/v2" : p.mcp,
        protocolVersion: mask & 4 ? undefined : p.protocolVersion,
        scopes: mask & 8 ? ["context:read"] : p.scopes,
        agentScopes: mask & 16 ? undefined : p.agentScopes,
        tools: mask & 32 ? prepareMcpBindingTools(p.tools.slice(0, 1), 4096) : p.tools,
      };
      const value = await mcpBinding(candidate);
      expect(value).toBe(await reference(candidate));
      expect(value === binding).toBe(!mask);
      expect(!!await policy.apply(candidate, ["context:read"], "person")).toBe(!mask);
      expect(await mcpBinding(p)).toBe(binding);
    }
  });

  it("owns the entire tree and never changes pin order or trusts a caller's shallow freeze", async () => {
    const p = sample();
    const original = await reference(p);
    expect(original).toBe("sha256:dacf2ae3f6f5d2fa99b9934593d7ad7437ccf4ba8f14ac608986eb49ef381dff");
    Object.freeze(p.tools);
    const tools = prepareMcpBindingTools(p.tools, 4096);
    const stable = { ...p, tools };
    expect(tools).toStrictEqual(p.tools);
    expect(tools).not.toBe(p.tools);
    expect(await mcpBinding(stable)).toBe(original);
    expect(() => tools.reverse()).toThrow();
    expect(() => tools[0]!.access!.principals.pop()).toThrow();
    expect(() => tools[1]!.effect = "read").toThrow();
    expect(Object.isFrozen(tools[1]!.environment)).toBe(true);
    p.tools[0]!.access!.principals.reverse();
    expect(await mcpBinding(stable)).toBe(original);
    expect(await mcpBinding(p)).not.toBe(original);
    expect(await mcpBinding(p)).toBe(await reference(p));
    expect(await mcpBinding({ ...p, tools: [...tools].reverse() })).toBe(original);
    const different = structuredClone(tools);
    different[0]!.access!.principals.reverse();
    expect(await mcpBinding({ ...p, tools: different })).not.toBe(original);
  });
});
