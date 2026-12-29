import { expect, it } from "vitest";
import {
  MCP_DEFINITION_META, MCP_INHERIT, MCP_STATELESS_VERSION, McpApprovalWitness, McpBoundary, McpChangeApproval, McpExchangePermit, McpPermit,
  combineMcpApprovals, compareMcpBoundaries, mcpAccess, mcpApprovalFor, mcpApprovedChangePermit, mcpAuthority, mcpDigest,
  mcpExchangeTools, mcpIssuedPermit, mcpPermit, mcpStatusPermit, relaxesMcpApproval, validReviewGrant,
  type McpApprovalMinimum, type McpProduct, type ToolPolicyDeclaration,
} from "../src/index.js";

type Four = [number, number, number, number];
const people: (readonly [number, number])[] = [];
for (let p = 0; p <= 5; p++) for (let a = 0; a <= p; a++) people.push([p, a] as const);
function encode([p, a, q, b]: Four) {
  if (!q) return MCP_INHERIT;
  return McpBoundary.parse({ ...MCP_INHERIT, changeApproval: {
    ...(p && { changes: { people: p, admins: a } }), irreversible: { people: q, admins: b },
  } });
}
const values: Four[] = [];
for (const [p, a] of people) for (const [q, b] of people) if (p <= q && a <= b) values.push([p, a, q, b]);
const layers = values.map(encode);
const count = (c?: McpApprovalMinimum) => (c?.people ?? 0) * 6 + (c?.admins ?? 0);
const index = (c?: McpChangeApproval) => count(c?.changes) * 36 + count(c?.irreversible);
const lookup = new Map(layers.map((l, i) => [index(l.changeApproval), i]));
const meets = (p: number, a: number, floor?: McpApprovalMinimum) => !floor || (p >= floor.people && a >= floor.admins);
const optional = process.env.MCP_APPROVAL_LEVELS === "1";

it("rejects zero minima, extra fields, impossible counts, strings and weaker irreversible rules", () => {
  const changes = { people: 2, admins: 1 };
  expect(values).toHaveLength(196);
  expect(lookup.size).toBe(196);
  for (const limit of [{}, null, 0, [], { changes }, ...[
    {}, false, 1, { ...changes, admins: -1 }, { ...changes, people: 1 }, { ...changes, admins: 0 },
    { ...changes, people: 6 }, { ...changes, admins: 3 }, { ...changes, admins: "2" }, { ...changes, people: 2.2 },
    { ...changes, agents: 1 }, { people: 0, admins: 0 },
  ].map(irreversible => ({ changes, irreversible }))]) {
    expect(McpBoundary.safeParse({ ...MCP_INHERIT, changeApproval: limit }).success).toBe(false);
  }
  expect(McpChangeApproval.safeParse({ irreversible: { people: 0, admins: 0 } }).success).toBe(false);
  for (const mode of ["inherit", "off"] as const) {
    const a = { version: 1, mode, safety: "paused", changeApproval: { changes, irreversible: changes } } as const;
    const b = { ...a, changeApproval: { irreversible: { people: 3, admins: 2 } } };
    expect(compareMcpBoundaries("team", a, b).underlying).toMatchObject({ identical: true, relaxesSafety: true });
    expect(compareMcpBoundaries("team", b, a).underlying).toMatchObject({ identical: true, relaxesSafety: true });
  }
});

it("equals conjunction for both effects at every pair of limits and every vote count", async () => {
  let table = "", cases = 0, allowed = 0, relaxed = 0;
  for (const [i, x] of layers.entries()) for (const [j, y] of layers.entries()) {
    const merged = mcpAccess([x], y);
    const policy = merged.changeApproval;
    const n = lookup.get(index(policy));
    if (n === undefined || merged.requireChangeReview !== (n > 0) || !merged.graph ||
        index(combineMcpApprovals([y, x, y])) !== index(policy)) throw Error("Missing or asymmetric policy");
    let easier = false;
    for (const offset of [0, 2] as const) {
      const required = mcpApprovalFor(policy, { effect: offset ? "destructive" : "write" });
      const xLimit = values[i]!, yLimit = values[j]!;
      if (offset && (required !== mcpApprovalFor(policy, { effect: "external" }) ||
          required !== mcpApprovalFor(policy, { effect: "write", irreversible: true }))) throw Error("Different risk classification");
      for (const [p, a] of people) {
        const xYes = p >= xLimit[offset] && a >= xLimit[offset + 1]!;
        const yYes = p >= yLimit[offset] && a >= yLimit[offset + 1]!;
        if (meets(p, a, required) !== (xYes && yYes)) throw Error("Different coverage");
        if (yYes && !xYes) easier = true;
        allowed += Number(xYes && yYes);
        cases++;
      }
    }
    const comparison = compareMcpBoundaries("workspace", x, y);
    if (mcpApprovalFor(policy, { effect: "read" }) || relaxesMcpApproval(x.changeApproval, y.changeApproval) !== easier ||
        !!comparison.underlying?.relaxesSafety !== easier || comparison.mayExpand.includes("fewerApprovers") !== easier) {
      throw Error("Different permission comparison");
    }
    relaxed += Number(easier);
    table += n.toString(16).padStart(2, "0");
  }
  expect(cases).toBe(196 ** 2 * 42);
  if (optional) console.log("MCP_APPROVAL_LEVELS " + JSON.stringify({ policies: layers.length, cases, allowed, relaxed, digest: await mcpDigest(table) }));
}, 60_000);

it.skipIf(!optional)("preserves all four minima for every three-level order", () => {
  let triples = 0;
  for (const x of layers) for (const y of layers) {
    const left = { changeApproval: combineMcpApprovals([x, y]) };
    for (const z of layers) {
      const right = { changeApproval: combineMcpApprovals([y, z]) };
      const value = index(combineMcpApprovals([x, y, z]));
      if (value !== index(combineMcpApprovals([left, z])) || value !== index(combineMcpApprovals([x, right]))) {
        throw Error("Non-associative join");
      }
      triples++;
    }
  }
  console.log("MCP_APPROVAL_TRIPLES " + triples);
  expect(triples).toBe(196 ** 3);
}, 120_000);

const app: McpProduct = {
  id: "notes", mcp: "https://notes.example.org/mcp", protocolVersion: MCP_STATELESS_VERSION, scopes: ["context:read", "context:write"],
  tools: (["read", "write", "destructive", "external"] as const).map((effect): ToolPolicyDeclaration => ({
    name: "do_" + effect, effect, access: { principals: ["person"], scopes: [effect === "read" ? "context:read" : "context:write"] },
  })),
};
const hash = await mcpDigest("fixture");
const approval = { reference: hash, people: ["admin", "member"], admins: 1, expiresAt: 1900000000 };
const call = (name: string) => ({ params: { name, _meta: { [MCP_DEFINITION_META]: hash } }, definition: hash, receipt: "rcpt_123" });

it("binds one private witness into authority, never the signed product fields", async () => {
  const access = mcpAccess([encode([0, 0, 2, 1])]);
  const grant = { ...app, ...await access.apply(app, app.scopes, "person", "admin") };
  expect(grant).toMatchObject({ changeApproval: access.changeApproval, requireChangeReview: true, restricted: true });
  expect(validReviewGrant(grant)).toBe(true);
  expect(validReviewGrant({ ...grant, requireChangeReview: undefined })).toBe(false);
  expect(validReviewGrant({ ...grant, changeApproval: { irreversible: { people: 0, admins: 0 } } })).toBe(false);
  expect(await mcpAuthority(grant)).not.toEqual(await mcpAuthority({ ...grant, changeApproval: undefined }));
  expect(await mcpPermit(grant, { params: { name: "do_read" } })).toMatchObject({ effect: "read" });
  expect(await mcpPermit(grant, call("do_write"))).toMatchObject({ effect: "write" });
  await expect(mcpApprovedChangePermit(grant, call("do_write"), approval)).rejects.toThrow();
  const status = await mcpStatusPermit(grant, { name: "do_external", reference: hash, _meta: {} });
  expect(mcpExchangeTools(grant, status)?.length).toBe(1);
  for (const name of ["do_destructive", "do_external"]) {
    await expect(mcpPermit(grant, call(name))).rejects.toThrow();
    const request = McpExchangePermit.parse(await mcpApprovedChangePermit(grant, call(name), approval));
    expect(McpPermit.safeParse(request).success).toBe(false);
    const permit = McpPermit.parse(mcpIssuedPermit(request));
    expect(JSON.stringify(permit)).not.toContain("admin");
    expect(mcpExchangeTools(grant, request)?.length).toBe(1);
    expect(mcpExchangeTools(grant, permit)).toBeUndefined();
    expect(mcpExchangeTools(app, request)).toBeUndefined();
    expect((await mcpAuthority(grant, name, approval)).authority).toBe(permit.authority);
    for (const changed of [undefined, { ...approval, people: ["bob", "member"] }, { ...approval, admins: 0 },
      { ...approval, expiresAt: approval.expiresAt - 1 }, { ...approval, reference: await mcpDigest("other") }]) {
      expect((await mcpAuthority(grant, name, changed)).authority).not.toBe(permit.authority);
    }
    for (const changed of [{ ...approval, admins: 0 }, { ...approval, people: ["a", "b", "c"] }]) {
      await expect(mcpApprovedChangePermit(grant, call(name), changed)).rejects.toThrow();
    }
  }
  for (const bad of [{ people: ["a", "a"] }, { admins: 3 }, { admins: 0, people: ["z", "a"] },
    { people: ["a", "c", "b"] }, { people: [" "] }, { people: ["admin", ""] }, { handle: "private" }]) {
    expect(McpApprovalWitness.safeParse({ ...approval, ...bad }).success).toBe(false);
  }
});
