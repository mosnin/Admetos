import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  bindMcpReadCatalog, defineMcpRead, type McpAuthorization, type McpPrincipal,
} from "@admetos/sdk/mcp";
import {
  verifyMcpPilotIsolation, verifyMcpPilotReads, TEST_MCP_OTHER_ORG_ID, TEST_ORG,
  type McpPilotIsolationCase, type McpPilotIsolationFixture,
} from "../src/index.js";
import manifest from "./fixtures/mcp-app.json";

const primary = { title: "synthetic-first" }, secondary = { title: "synthetic-second" };
const base = {
  tool: "get_note", arguments: { id: "visible" }, deniedArguments: { id: "inaccessible" },
  expected: primary, etag: '"first"', other: { access: "allow" as const, expected: secondary, etag: '"second"' },
};
const actors = ["member", "admin", "owner"] as const;
const cases: McpPilotIsolationCase[] = [
  ...actors.map(role => ({ ...base, principal: "person" as const, role })),
  { ...base, principal: "agent", other: { access: "deny" } },
];
const flag = (mask: number, bit: number) => !!(mask & 1 << bit);
type Deviation = "shared" | "wrong-tag" | "stale" | "reset" | "old" | "wrong-object" | "enter-then-throw";

function local(mode?: Deviation, mask = 15) {
  const people = actors.filter((_, i) => flag(mask, i));
  const tool = manifest.mcp.tools[0]!;
  const declaration = { ...tool, access: { ...tool.access,
    principals: [...(people.length ? ["person"] : []), ...(flag(mask, 3) ? ["agent"] : [])],
    ...(people.length && people.length !== 3 ? { personRoles: people } : {}),
  } };
  const candidate = { ...manifest, mcp: { ...manifest.mcp, tools: [declaration] } };
  const issued: McpPrincipal[] = [], entered: string[] = [];
  const shared = { otherSeen: false };
  const catalog = bindMcpReadCatalog(candidate, {
    get_note: defineMcpRead({
      description: "Read a note by id.", input: z.strictObject({ id: z.string().min(1) }),
      output: z.strictObject({ title: z.string() }),
      etag: value => value.title === primary.title || mode === "wrong-tag" ? '"first"' : '"second"',
      execute: async ({ principal }) => {
        entered.push(principal.org.id);
        if (principal.org.id === TEST_MCP_OTHER_ORG_ID) {
          if (mode === "enter-then-throw") throw Error("synthetic-exception");
          shared.otherSeen = true;
          return mode === "shared" ? primary : secondary;
        }
        return mode === "stale" && shared.otherSeen ? secondary : primary;
      },
    }),
  });
  const revoke = vi.fn();
  const create = vi.fn((i: number, signal: AbortSignal) => {
    expect(signal.aborted).toBe(false);
    let live = true;
    shared.otherSeen = false;
    const controls = { catalog, revoke() { revoke(i); live = mode === "old"; } };
    const authorize = (who: McpPrincipal, action: McpAuthorization) => {
      issued.push(who);
      if (action.purpose !== "call" || (mode !== "wrong-object" && action.args?.id !== "visible")) return false;
      if (who.org.id === TEST_MCP_OTHER_ORG_ID) return who.kind === "person" && (mode !== "reset" || live);
      return who.org.id === TEST_ORG.id && live;
    };
    return i % 2 === 0 ? { ...controls, authorize } :
      { ...controls, loadAuthorization: async (who: McpPrincipal) => (action: McpAuthorization) => authorize(who, action) };
  });
  const fixture = { manifest: candidate, listing: { tools: catalog.tools.map(t => t.wire) }, create, cases } satisfies McpPilotIsolationFixture;
  return { fixture, create, entered, issued, revoke };
}

describe("isolated pilot reads", () => {
  it("alternates tenant-specific data, overlaps requests and revokes access in only one workspace", async () => {
    const network = vi.spyOn(globalThis, "fetch");
    try {
      const w = local();
      const report = await verifyMcpPilotIsolation(w.fixture);
      expect(report).toMatchObject({ ok: true, approved: false, version: 1, isolation: 1, app: "notes",
        tools: 1, rolePairs: 4, pairs: 2, parallelPairs: 8, executions: 17, denials: 11 });
      if (!report.ok) throw Error("Missing isolation evidence");
      expect(report.observations.map(r => r.otherAccess)).toEqual(["allow", "allow", "allow", "deny"]);
      expect(w.issued).toHaveLength(28);
      expect(new Set(w.issued.map(p => p.tokenId))).toHaveLength(28);
      expect(w.issued.filter(p => p.org.id === TEST_MCP_OTHER_ORG_ID)).toHaveLength(12);
      expect(w.entered.filter(id => id === TEST_ORG.id)).toHaveLength(8);
      expect(w.entered.filter(id => id === TEST_MCP_OTHER_ORG_ID)).toHaveLength(9);
      expect(w.revoke).toHaveBeenCalledTimes(4);
      expect(JSON.stringify(report)).not.toMatch(/synthetic-|test000|token|inaccessible|title|visible|expected|arguments|Bearer/i);
      expect(network).not.toHaveBeenCalled();
    } finally { network.mockRestore(); }
  });

  it.each([
    ["shared", "workspace"], ["wrong-tag", "workspace"], ["stale", "overlap"],
    ["reset", "neighbor"], ["old", "revocation"], ["wrong-object", "object"], ["enter-then-throw", "workspace"],
  ] as const)("stops and redacts the report on %s", async (mode, reason) => {
    const w = local(mode);
    expect(await verifyMcpPilotIsolation(w.fixture)).toEqual({ ok: false, reason, index: 0 });
    expect(w.create).toHaveBeenCalledTimes(1);
  });

  it("refuses an indistinguishable second record, an omitted decision, role drift or mixed modes before setup", async () => {
    const { fixture, create } = local();
    const first = cases[0]!;
    for (const patch of [
      { other: undefined }, { other: { access: "allow", expected: primary, etag: '"second"' } },
      { other: { access: "deny", expected: secondary } }, { other: { access: "allow", expected: secondary, org: "ignored" } },
      { other: { access: "allow", expected: secondary, etag: 'W/"weak"' } }, { principal: "person", role: "guest" },
    ]) {
      const invalid = { ...first, ...patch } as McpPilotIsolationCase;
      expect(await verifyMcpPilotIsolation({ ...fixture, cases: [...cases, invalid] })).toEqual({ ok: false, reason: "cases", index: 4 });
    }
    expect(await verifyMcpPilotReads(fixture)).toEqual({ ok: false, reason: "cases", index: 0 });
    expect(await verifyMcpPilotIsolation({ ...fixture, cases: [first, first, cases[3]!] })).toEqual({ ok: false, reason: "coverage" });
    expect(await verifyMcpPilotIsolation({ ...fixture, cases: Array(2001).fill(first) })).toEqual({ ok: false, reason: "cases" });
    expect(create).not.toHaveBeenCalled();
  });

  it("requires exact role coverage for all 15 nonempty audience choices and all 16 fixture subsets", async () => {
    let decisions = "";
    for (let allowed = 1; allowed < 16; allowed++) {
      const w = local(undefined, allowed);
      for (let supplied = 0; supplied < 16; supplied++) {
        const selected = cases.filter((_, j) => flag(supplied, j));
        const before = w.create.mock.calls.length;
        const result = await verifyMcpPilotIsolation({ ...w.fixture, cases: selected });
        expect(result.ok, JSON.stringify({ allowed, supplied, result })).toBe(allowed === supplied);
        expect(w.create.mock.calls.length - before).toBe(result.ok ? selected.length : 0);
        if (result.ok) expect(result.rolePairs).toBe(selected.length);
        decisions += result.ok ? "1" : "0";
      }
    }
    expect(decisions).toHaveLength(240);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_PILOT_ISOLATION " + JSON.stringify({ decisions }));
  }, 30_000);
});

it("keeps independent membership revisions on concurrent signed workspace probes", async () => {
  const { fixture, issued, create } = local();
  const changed = cases.map(c => c.principal === "person" ?
    { ...c, membershipVersion: 12, otherMembershipVersion: 1001, connection: "access-key" as const } : c);
  const result = await verifyMcpPilotIsolation({ ...fixture, cases: changed });
  if (!result.ok) throw Error(result.reason);
  expect(result.observations.slice(0, 3)).toMatchObject(actors.map(role => ({
    role, connection: "access-key", membershipVersion: 12, otherMembershipVersion: 1001,
  })));
  for (const p of issued) {
    expect(p.clientId).toBe(p.kind === "agent" ? "govern" : "admetos-access-key");
    expect(p.org.membershipVersion).toBe(p.kind === "agent" ? undefined : p.org.id === TEST_ORG.id ? 12 : 1001);
  }
  create.mockClear();
  for (const invalid of [{ ...changed[0]!, otherMembershipVersion: 0 }, { ...changed[3]!, otherMembershipVersion: 19 }]) {
    expect(await verifyMcpPilotIsolation({ ...fixture, cases: [...changed, invalid] as McpPilotIsolationCase[] }))
      .toMatchObject({ ok: false, reason: "cases" });
  }
  expect(create).not.toHaveBeenCalled();
});
