import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  bindMcpReadCatalog, defineMcpRead,
  type McpAuthorization, type McpPrincipal, type McpContext,
} from "@admetos/sdk/mcp";
import { type McpPilotReadFixture, type McpPilotReadCase, verifyMcpPilotReads, TEST_AGENT, TEST_ORG } from "../src/index.js";
import manifest from "./fixtures/mcp-app.json";

const read = { tool: "get_note", arguments: { id: "synthetic-allowed" }, expected: { title: "synthetic-private" },
  deniedArguments: { id: "synthetic-refused" }, etag: '"fixture-v1"' };
const person: McpPilotReadCase = { ...read, principal: "person", role: "member" };
const agent: McpPilotReadCase = { ...read, principal: "agent" };

function local(mode: "normal" | "ignored" | "all" | "throw" | "initial-refusal" = "normal", readTicket?: "single-use" | "fixed-single-use") {
  const sample = readTicket ? { ...manifest, mcp: { ...manifest.mcp,
    tools: manifest.mcp.tools.map(t => ({ ...t, readTicket })) } } : manifest;
  const authorizations: McpPrincipal[] = [];
  const signals: AbortSignal[] = [];
  const execute = vi.fn(async (ctx: McpContext, args: { id: string }) => {
    expect(ctx.principal.org.id).toBe(TEST_ORG.id);
    expect(ctx.operation).toBeUndefined();
    if (readTicket) expect(ctx.receipt).toBeTruthy();
    else expect(ctx.receipt).toBeUndefined();
    expect(ctx.principal.scopes).toEqual(["context:read"]);
    if (mode === "throw") throw Error("synthetic-error");
    return { title: args.id === "synthetic-allowed" ? "synthetic-private" : "synthetic-other" };
  });
  const catalog = bindMcpReadCatalog(sample, { get_note: defineMcpRead({
    description: "Fetch a visible note.", input: z.strictObject({ id: z.string().min(1) }),
    output: z.strictObject({ title: z.string() }), etag: () => '"fixture-v1"', execute,
  }) });
  const revoke = vi.fn();
  const create = vi.fn((index: number, signal: AbortSignal) => {
    signals.push(signal);
    let live = mode !== "initial-refusal";
    const ports = {
      catalog,
      revoke() { revoke(index); if (mode !== "ignored") live = false; },
    };
    const authorize = (principal: McpPrincipal, action: McpAuthorization) => {
      authorizations.push(principal);
      return action.purpose === "call" && live && (mode === "all" || action.args?.id === "synthetic-allowed");
    };
    return index === 0 ? { ...ports, authorize } : { ...ports,
      loadAuthorization: async (principal: McpPrincipal) => (action: McpAuthorization) => authorize(principal, action),
    };
  });
  const listing = { tools: catalog.tools.map(t => t.wire) };
  const fixture = { manifest: sample, listing, create, cases: [person, agent] } satisfies McpPilotReadFixture;
  return { fixture, catalog, create, execute, revoke, authorizations, signals };
}

describe("signed read-only pilot execution", () => {
  it("runs both SDK authorization modes with distinct grants, exact content, an object denial and live revocation", async () => {
    const { fixture, create, execute, revoke, authorizations, signals } = local();
    const network = vi.spyOn(globalThis, "fetch");
    try {
      const report = await verifyMcpPilotReads(fixture);
      expect(report).toMatchObject({
        ok: true, app: "notes", approved: false, version: 1, executions: 2, denials: 4, tools: 1, pairs: 2,
        observations: [{ principal: "person", role: "member", objectDenial: true, revoked: true },
          { principal: "agent", objectDenial: true, revoked: true }],
      });
      expect(network).not.toHaveBeenCalled();
      expect(JSON.stringify(report)).not.toMatch(/synthetic-|fixture-v1|test0001|Bearer|title|arguments|expected|tokenId/);
      expect(create).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(revoke.mock.calls).toEqual([[0], [1]]);
      expect(signals.every(s => s.aborted)).toBe(true);
      expect(authorizations).toHaveLength(6);
      expect(new Set(authorizations.map(p => p.tokenId)).size).toBe(6);
      expect(authorizations.map(p => [p.id, p.org.role])).toEqual([
        ...Array(3).fill(["usr_test0001", "member"]), ...Array(3).fill([TEST_AGENT.id, "agent"]),
      ]);
    } finally { network.mockRestore(); }
  });

  it("reports explicitly when no second object was tested", async () => {
    const { fixture } = local();
    const cases = fixture.cases.map(({ deniedArguments, ...c }) => c);
    expect(await verifyMcpPilotReads({ ...fixture, cases })).toMatchObject({
      ok: true, pairs: 2, denials: 2, observations: [{ objectDenial: false }, { objectDenial: false }],
    });
  });

  it.each([
    ["ignored", "revocation", 2], ["all", "object", 2], ["throw", "result", 1], ["initial-refusal", "result", 0],
  ] as const)("fails privately on %s", async (mode, reason, n) => {
    const { fixture, execute } = local(mode);
    expect(await verifyMcpPilotReads(fixture)).toEqual({ ok: false, index: 0, reason });
    expect(execute).toHaveBeenCalledTimes(n);
  });

  it("rejects incorrect records and version tags and a malformed second object cannot count as a denial", async () => {
    for (const patch of [{ expected: { title: "other" } }, { etag: '"unrelated"' }, { deniedArguments: { id: "" } }]) {
      const { fixture, execute, revoke } = local();
      expect(await verifyMcpPilotReads({ ...fixture, cases: [{ ...person, ...patch }, agent] })).toEqual({
        ok: false, reason: "deniedArguments" in patch ? "object" : "result", index: 0,
      });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(revoke).not.toHaveBeenCalled();
    }
  });

  it("prevalidates the complete matrix and every argument key before running a factory", async () => {
    const { fixture, create } = local();
    for (const cases of [[], [agent], [person, { ...agent, tool: "other" }], [agent, agent],
      [agent, { ...person, arguments: {} }], [agent, { ...person, deniedArguments: person.arguments }],
      [agent, { ...person, extra: true }], [agent, { ...person, arguments: { id: "x".repeat(131072) } }],
      Array(1001).fill(person), Array(48).fill({ ...person, arguments: { id: "y".repeat(100000) } }),
    ]) expect(await verifyMcpPilotReads({ ...fixture, cases })).toMatchObject({ ok: false });
    for (const timeoutMs of [0, 8001, 1.5]) expect(await verifyMcpPilotReads({ ...fixture, timeoutMs })).toEqual({ ok: false, reason: "cases" });
    expect(create).not.toHaveBeenCalled();
  });

  it("will not run unreviewed, trusted, mixed-authority, external, secret or write declarations", async () => {
    const { fixture, create } = local();
    expect(await verifyMcpPilotReads({ ...fixture, listing: undefined })).toEqual({ ok: false, reason: "review" });
    const d = manifest.mcp.tools[0]!;
    for (const patch of [
      { output: "trusted" }, { effect: "write" }, { effect: "destructive" }, { effect: "external" },
      { areas: ["secrets"] }, { credential: true }, { irreversible: true }, { access: undefined },
      { access: { ...d.access, scopes: ["drive:app"] } }, { access: { ...d.access, scopes: ["wallet:charge"] } },
    ]) {
      const candidate = { ...manifest, mcp: { ...manifest.mcp, tools: [{ ...d, ...patch }] } };
      const result = await verifyMcpPilotReads({ ...fixture, manifest: candidate });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(["review", "ineligible"]).toContain(result.reason);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("will not run a catalog that disagrees with a reviewed definition or installed policy", async () => {
    const { fixture, execute } = local();
    const listing = { tools: [{ ...fixture.listing.tools[0], description: "Different reviewed text." }] };
    const mcp = { ...manifest.mcp, tools: [{ ...manifest.mcp.tools[0], target: { argument: "id" } }] };
    for (const change of [{ listing }, { manifest: { ...manifest, mcp } }]) {
      expect(await verifyMcpPilotReads({ ...fixture, ...change })).toEqual({ ok: false, index: 0, reason: "catalog" });
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("stops after a factory failure or a stalled revocation without exposing an exception", async () => {
    const { fixture, signals, create, authorizations } = local();
    expect(await verifyMcpPilotReads({ ...fixture, create: () => { throw Error("synthetic-failure"); } }))
      .toEqual({ ok: false, index: 0, reason: "fixture" });
    // Keep signing, verification and the product real. Advance only the
    // timeout clock once the handler has actually stalled at revocation.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let entered!: () => void;
      const stalled = new Promise<void>(resolve => { entered = resolve; });
      const pending = verifyMcpPilotReads({ ...fixture, timeoutMs: 250, create(i, s) {
        return { ...create(i, s), revoke: () => new Promise<void>(resolve => {
          s.addEventListener("abort", () => resolve(), { once: true });
          entered();
        }) };
      } });
      expect(await Promise.race([stalled.then(() => "revoking"), pending])).toBe("revoking");
      expect(authorizations).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(249);
      expect(signals[0]?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toEqual({ ok: false, reason: "deadline", index: 0 });
      expect(signals[0]?.aborted).toBe(true);
      expect(authorizations).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });
});

it.each(["single-use", "fixed-single-use"] as const)("verifies %s read tickets for both principals without re-execution", async readTicket => {
  const { fixture, execute, authorizations } = local("normal", readTicket);
  const exact = readTicket === "fixed-single-use";
  const report = await verifyMcpPilotReads(fixture);
  expect(report).toMatchObject({
    ok: true, executions: 2, denials: exact ? 11 : 9, approved: false,
    observations: [
      { principal: "person", readTicket, replayRejected: true, weakerRejected: exact ? 3 : 1 },
      { principal: "agent", readTicket, replayRejected: true, weakerRejected: 2 },
    ],
  });
  expect(execute).toHaveBeenCalledTimes(2);
  // The replay reaches the ACL. No weaker grant reaches it.
  expect(authorizations).toHaveLength(8);
  expect(JSON.stringify(report)).not.toMatch(/synthetic|Bearer|arguments|tokenId|receipt/);
});

it.each([undefined, "single-use", "fixed-single-use"] as const)(
  "retains the selected person connection and membership through %s reads, object denials and revocation", async ticket => {
    for (const connection of ["oauth", "access-key"] as const) {
      const { fixture, authorizations, execute } = local("normal", ticket);
      const member = { ...person, connection, membershipVersion: 91 };
      const report = await verifyMcpPilotReads({ ...fixture, cases: [member, agent] });
      expect(report).toMatchObject({ ok: true, approved: false, executions: 2, observations: [
        { principal: "person", connection, membershipVersion: 91 }, { principal: "agent" },
      ] });
      expect(execute).toHaveBeenCalledTimes(2);
      const expected = connection === "oauth" ? "local-conformance" : "admetos-access-key";
      for (const p of authorizations) {
        expect(p.clientId).toBe(p.kind === "person" ? expected : "govern");
        expect(p.org.membershipVersion).toBe(p.kind === "person" ? 91 : undefined);
      }
      expect(authorizations).toHaveLength(ticket ? 8 : 6);
    }
  },
);

it("refuses unknown identities, invalid membership revisions and person options on an agent before setup", async () => {
  const { fixture, create } = local();
  for (const bad of [
    { ...person, membershipVersion: 0 }, { ...person, otherMembershipVersion: 1 }, { ...person, connection: "customer" },
    { ...agent, membershipVersion: 9 }, { ...agent, connection: "oauth" },
  ]) {
    const cases = [person, agent, bad] as McpPilotReadCase[];
    expect(await verifyMcpPilotReads({ ...fixture, cases })).toEqual({ ok: false, reason: "cases", index: 2 });
  }
  expect(create).not.toHaveBeenCalled();
});
