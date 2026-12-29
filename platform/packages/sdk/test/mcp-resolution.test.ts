import { expect, it } from "vitest";
import { base64url } from "jose";
import {
  MCP_ACCESS_VERSION, MCP_READ_RESOLUTION_BYTES, MCP_STATELESS_VERSION, type McpReadResolutionEnvelope, type ToolPolicyDeclaration,
} from "@admetos/contracts";
import {
  decodeMcpReadResolution, encodeMcpReadResolution, decodeMcpTicketResolution, encodeMcpTicketResolution, MAX_RESOLUTION_WIRE,
} from "../src/mcp-wire.js";

// Syntactic JWT stand-ins. Signature and binding tests use real issuances
// in the Accounts, gateway and private Worker suites.
const utf8 = (s: string) => new TextEncoder().encode(s).length;
const tool = (i: number): ToolPolicyDeclaration => ({
  name: "read_" + i, effect: "read", access: { principals: ["person"], personRoles: ["owner"], scopes: ["drive:read"] },
  environment: { argument: "環境" },
});
function make(tools: ToolPolicyDeclaration[], width = 1): McpReadResolutionEnvelope {
  return {
    v: 1, accessVersion: MCP_ACCESS_VERSION, org: { id: "org_one", slug: "one" }, request: "sha256:" + "a".repeat(64),
    entries: Array.from({ length: width }, (_, i) => ({
      product: { id: "service" + i, name: "Café " + i, mcp: "https://service" + i + ".example.org/mcp",
        protocolVersion: MCP_STATELESS_VERSION, scopes: ["drive:read"], restricted: true, tools },
      scope: "drive:read", access_token: "AA.BB.CC" + i,
    })),
  };
}
type Header = { entries: Array<{ product: { tools: Array<[string, unknown]> } }> };
function header(wire: string) {
  return JSON.parse(new TextDecoder().decode(base64url.decode(wire.split("~")[0]!))) as Header;
}
function replace(wire: string, edit: (body: Header) => void) {
  const body = header(wire);
  edit(body);
  return [base64url.encode(JSON.stringify(body)), ...wire.split("~").slice(1)].join("~");
}

it("round trips empty, full and heterogeneous grants without sharing mutable scopes or policy objects", () => {
  for (const width of [0, 1, 6]) {
    const grant = make(Array.from({ length: 500 }, (_, i) => {
      const t = tool(i);
      return i % 3 === 1 ? { ...t, output: "trusted" as const } : i % 3 === 2 ? { ...t, effect: "write" as const } : t;
    }), width);
    const wire = encodeMcpReadResolution(grant);
    const recovered = decodeMcpReadResolution(wire);
    expect(recovered).toEqual(grant);
    expect(encodeMcpReadResolution(recovered)).toBe(wire);
    if (!width) continue;
    expect(wire.length).toBeLessThan(utf8(JSON.stringify(grant)) / 5);
    expect(JSON.stringify(header(wire))).not.toContain("AA.BB.CC");
    for (const entry of header(wire).entries) {
      expect(entry.product.tools.slice(3).every(([, ref], i) => ref === i % 3)).toBe(true);
    }
    const tools = recovered.entries[0]!.product.tools;
    tools[0]!.access!.principals.length = 0;
    expect(tools[3]!.access!.principals).toEqual(["person"]);
  }
}, 15_000);

it("accepts only direct previous references within this product and matching credential counts", () => {
  const wire = encodeMcpReadResolution(make([tool(0), tool(1), tool(2)], 2));
  for (const fail of [
    wire.slice(0, wire.indexOf("~")), wire + "~AA.BB.CC", wire + "~", "A".repeat(MAX_RESOLUTION_WIRE + 1),
    wire.replace("AA.BB.CC0", "no-token"), "!" + wire, "////", "", "~", "____", "A~".repeat(10),
    ...[-1, 0.5, 1, 2, 3, "0", false, null, [], {}, { name: "other", effect: "read" }].map(ref =>
      replace(wire, data => { data.entries[1]!.product.tools[2]![1] = ref; })),
    replace(wire, data => { data.entries[1]!.product.tools[0]![1] = 0; }),
    replace(wire, data => { data.entries[1]!.product.tools[0]![1] = 2; }),
    replace(wire, data => { data.entries[1]!.product.tools[1]![0] = "read_0"; }),
    replace(wire, data => { Object.assign(data.entries[1]!.product.tools[0]![1] as object, { futurePolicy: "restricted" }); }),
    replace(wire, data => { data.entries[1]!.product.tools.length = 0; }),
    replace(wire, data => { data.entries[1]!.product.tools = Array(501).fill(["x", 0]); }),
    replace(wire, data => Object.assign(data.entries[0]!, { access_token: "AA.BB.CC" })),
  ]) expect(() => decodeMcpReadResolution(fail)).toThrow();
});

it("charges exact expanded UTF-8 bytes including references and tokens before schema expansion", () => {
  const sample = tool(0);
  sample.facts = ["state", "stage"].map(name => ({
    name, argument: name, type: "enum", values: Array.from({ length: 50 }, (_, i) => String(i).padStart(64, "a")),
  }));
  const build = (n: number) => make(Array.from({ length: n }, (_, i) => ({ ...sample, name: "read_" + i })));
  const size = (n: number) => utf8(JSON.stringify(build(n)));
  let n = Math.floor((MCP_READ_RESOLUTION_BYTES - size(0)) / (size(2) - size(1)));
  while (size(n) > MCP_READ_RESOLUTION_BYTES) n--;
  while (size(n + 1) <= MCP_READ_RESOLUTION_BYTES) n++;
  const grant = build(n);
  grant.entries[0]!.access_token += "A".repeat(MCP_READ_RESOLUTION_BYTES - size(n));
  expect(utf8(JSON.stringify(grant))).toBe(MCP_READ_RESOLUTION_BYTES);
  const wire = encodeMcpReadResolution(grant);
  expect(wire.length).toBeLessThan(MCP_READ_RESOLUTION_BYTES / 50);
  expect(utf8(JSON.stringify(decodeMcpReadResolution(wire)))).toBe(MCP_READ_RESOLUTION_BYTES);
  expect(() => decodeMcpReadResolution(wire + "A")).toThrow();
  grant.entries[0]!.access_token += "A";
  expect(() => encodeMcpReadResolution(grant)).toThrow();
}, 15_000);

it("keeps the two signed resolution versions disjoint at both codec boundaries", () => {
  const prior = make([tool(0), tool(1), tool(2)], 6);
  const plan = { mode: "per_tool", fits: true };
  const joint = { ...prior, v: 2, plan };
  const wire = encodeMcpTicketResolution(joint);
  expect(decodeMcpTicketResolution(wire)).toEqual(joint);
  expect(() => decodeMcpReadResolution(wire)).toThrow();
  expect(() => encodeMcpReadResolution(joint)).toThrow();
  expect(() => decodeMcpTicketResolution(encodeMcpReadResolution(prior))).toThrow();
  for (const patch of [
    { budget: { mode: "shared", available: 6 } }, { v: 1 }, { plan: null }, { plan: { fits: false } },
    { plan: { ...plan, spent: [] } }, { plan: { ...plan, mode: "no_ticket_limit" } },
    { plan: { ...plan, count: 1 } }, { plan: { ...plan, fits: 1 } },
  ]) {
    expect(() => encodeMcpTicketResolution({ ...joint, ...patch })).toThrow();
    expect(() => decodeMcpTicketResolution(replace(wire, h => Object.assign(h, patch)))).toThrow();
  }
  expect(() => decodeMcpTicketResolution(wire + "~AA.BB.CC")).toThrow();
  expect(() => decodeMcpTicketResolution(replace(wire, h => {
    h.entries[5]!.product.tools[2]![1] = 1;
  }))).toThrow();
  const denied = { ...joint, entries: [], plan: { mode: "shared", fits: false } };
  expect(decodeMcpTicketResolution(encodeMcpTicketResolution(denied))).toEqual(denied);
});
