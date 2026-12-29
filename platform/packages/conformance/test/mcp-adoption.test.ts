import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_STATELESS_VERSION, mcpDigest } from "@admetos/contracts";
import { planMcpAdoption, resumeMcpAdoption, prepareMcpAdoption, prepareMcpPilot } from "../src/mcp-adoption.js";
import { runCli } from "../src/run.js";

const fixture = async (name: string) => JSON.parse(await readFile(new URL("./fixtures/" + name, import.meta.url), "utf8"));
const current = await fixture("mcp-app.json");
const listing = await fixture("mcp-listing.json");
const access = { scopes: ["context:read"], principals: ["person"] };
const old = {
  ...current, extension: { review: "private note" },
  auth: { ...current.auth, agents: undefined },
  mcp: { url: current.mcp.url, extension: 1, tools: [{ name: "get.note", effect: "read", extension: 2 }] },
};
const served = [{ ...listing.tools[0], name: "get.note" }];

async function worksheet(source: unknown = old) {
  const result = await planMcpAdoption(source);
  if (!result.ok) throw new Error("Expected a worksheet");
  return result.plan;
}

describe("adopting an existing product", () => {
  it("never infers grants and exposes only the intended review fields", async () => {
    const plan = await worksheet();
    expect(plan).toMatchObject({
      app: "notes", currentProtocol: null, targetProtocol: MCP_STATELESS_VERSION, agentScopes: [],
      installationScopes: ["context:read"], tools: [{
        tool: "get.note", nativeName: "D_notes_get_note", name: "notes_get.note",
        effect: "read", needsOperationKey: false, issuesCredential: false, access: null,
      }],
    });
    expect(JSON.stringify(plan)).not.toMatch(/example.org|private note/);
    expect((await prepareMcpAdoption(old, plan, served)).ok).toBe(false);
    expect((await planMcpAdoption({})).ok).toBe(false);
    expect((await planMcpAdoption({ ...old, mcp: undefined })).ok).toBe(false);
  });

  it("resumes only matching drafts and keeps the original decisions immutable", async () => {
    const source = { ...current, auth: { ...current.auth, scopes: ["openid", "context:read", "context:read"] },
      mcp: { ...current.mcp, tools: [...current.mcp.tools, { name: "other", effect: "external" }, ...old.mcp.tools] } };
    const plan = await worksheet(source);
    expect(plan.installationScopes).toEqual(["context:read"]);
    const reviewed = await worksheet(old);
    expect(await resumeMcpAdoption(plan)).toMatchObject({ ok: true, verified: false, locked: [true, false, false] });
    const draft = structuredClone(plan);
    draft.tools[2]!.access = { scopes: ["context:read"], principals: ["person"] };
    expect(await resumeMcpAdoption(draft)).toMatchObject({ ok: true, verified: false, locked: [true, false, true] });
    expect(await resumeMcpAdoption(draft, source)).toEqual({ ok: true, verified: true, locked: [true, false, false], plan: draft });
    expect((await prepareMcpAdoption(undefined, draft, listing)).ok).toBe(false);
    expect((await resumeMcpAdoption(draft, old)).ok).toBe(false);
    expect((await resumeMcpAdoption(draft, { ...source, extra: true })).ok).toBe(false);
    draft.tools[0]!.access = null;
    expect((await resumeMcpAdoption(draft, source)).ok).toBe(false);
    const row = reviewed.tools[0]!;
    for (const input of [
      null, [], { ...reviewed, id: "extra" }, { ...reviewed, source: "wrong" }, { ...reviewed, tools: [] },
      { ...reviewed, agentScopes: ["drive:write"] }, { ...reviewed, installationScopes: ["context:read", "context:read"] },
      { ...reviewed, installationScopes: ["email"] }, { ...reviewed, tools: [row, row] },
      ...[ { tool: "different" }, { name: "different" }, { nativeName: null }, { needsOperationKey: true },
        { access: { ...access, principals: [] } }, { access: { ...access, scopes: ["context:write"] } },
        { access: { ...access, principals: ["agent"] } }, { url: "https://example.org" },
      ].map(change => ({ ...reviewed, tools: [{ ...row, ...change }] })),
    ]) expect((await resumeMcpAdoption(input)).ok).toBe(false);
  });

  it("binds all source fields, immutable decisions and the combined listing", async () => {
    const plan = await worksheet();
    const fill = (grant: unknown) => ({ ...plan, tools: [{ ...plan.tools[0], access: grant }] });
    const valid = fill(access);
    const result = await prepareMcpAdoption(old, valid, served);
    expect(result).toMatchObject({ ok: true, report: { runtimeChecked: false, approved: false }, candidate: {
      extension: old.extension, mcp: { protocolVersion: MCP_STATELESS_VERSION, extension: 1, tools: [{ ...old.mcp.tools[0], access }] },
    } });
    expect(old.mcp.tools[0]).not.toHaveProperty("access");
    for (const decision of [
      null, { ...valid, tools: [] }, { ...valid, tools: [...valid.tools, ...valid.tools] },
      { ...valid, tools: [{ ...valid.tools[0], effect: "write" }] }, { ...valid, automatic: true },
      fill({ ...access, principals: ["agent"] }), fill({ ...access, principals: [] }),
      fill({ ...access, scopes: ["context:write"] }), fill({ ...access, scopes: ["openid"] }),
      fill({ ...access, other: true }),
    ]) expect((await prepareMcpAdoption(old, decision, served)).ok).toBe(false);
    for (const changed of [undefined, [], listing, [{ ...served[0], _meta: {} }]]) {
      expect((await prepareMcpAdoption(old, valid, changed)).ok).toBe(false);
    }
    expect((await prepareMcpAdoption({ ...old, extension: { review: "new" } }, valid, served)).ok).toBe(false);
    const pinned = await worksheet(current);
    pinned.tools[0]!.access!.principals = ["agent"];
    expect((await prepareMcpAdoption(current, pinned, listing)).ok).toBe(false);
  });

  it("reads local files, writes a candidate exclusively, and never contacts the product", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-adoption-"));
    const source = join(dir, "source.json"), list = join(dir, "listing.json"), draft = join(dir, "plan.json"), output = join(dir, "new.json");
    const messages: string[] = [];
    let calls = 0;
    const io = { out: (s: string) => messages.push(s), err: (s: string) => messages.push(s), fetch: async () => { calls++; throw Error(); } };
    const cmd = ["--prepare-mcp", source, "--plan", draft, "--listing", list, "--out", output];
    try {
      await writeFile(source, JSON.stringify(old));
      await writeFile(list, JSON.stringify(served));
      expect(await runCli(["--plan-mcp", source], io)).toBe(0);
      const plan = JSON.parse(messages[0]!);
      await writeFile(draft, JSON.stringify(plan));
      expect(await runCli(cmd, io)).toBe(1);
      expect(await readdir(dir)).not.toContain("new.json");
      plan.tools[0].access = access;
      await writeFile(draft, JSON.stringify(plan));
      expect(await runCli(cmd, io)).toBe(0);
      expect(JSON.parse(messages.at(-1)!)).toMatchObject({ listingChecked: true, runtimeChecked: false, approved: false });
      const data = await readFile(output, "utf8");
      expect(JSON.parse(data).mcp.tools[0]).toEqual({ ...old.mcp.tools[0], access });
      expect(await runCli(cmd, io)).toBe(2);
      expect(await readFile(output, "utf8")).toEqual(data);
      expect(await runCli(cmd.slice(0,-2), io)).toBe(2);
      expect(await runCli(["--plan-mcp", "https://notes.example.org"], io)).toBe(2);
      expect(calls).toBe(0);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
describe("a separate first read-only pilot", () => {
  const source = {
    ...old,
    auth: { ...old.auth, scopes: ["openid", "context:read", "context:write", "research:read"] },
    mcp: { ...old.mcp, tools: [
      ...old.mcp.tools, { name: "find", effect: "read" }, { name: "change", effect: "write" },
      { name: "publish", effect: "external" }, { name: "delete", effect: "destructive" },
      { name: "new_key", effect: "write", credential: true },
    ] },
  };
  const both = [served[0], { ...served[0], name: "find" }];
  const chosen = ["find", "get.note"];
  async function answered(legacy: unknown = source) {
    const plan = await worksheet(legacy);
    plan.tools[0]!.access = { scopes: ["context:read"], principals: ["person"] };
    plan.tools[1]!.access = { scopes: ["context:read"], principals: ["person"] };
    return plan;
  }

  it("emits only the agreed subset, reports every deferral and leaves the full worksheet intact", async () => {
    const plan = await answered();
    const original = JSON.stringify({ plan, source });
    const full = await prepareMcpAdoption(source, plan, both);
    expect(full.ok).toBe(false);
    const pilot = await prepareMcpPilot(source, plan, { tools: both }, chosen);
    if (!pilot.ok) throw Error(pilot.problems.join());
    const candidate = { ...source, mcp: { ...source.mcp, protocolVersion: MCP_STATELESS_VERSION,
      tools: source.mcp.tools.slice(0, 2).map((t: Record<string, unknown>) => ({ ...t, access })) } };
    expect(pilot.candidate).toEqual(candidate);
    expect(pilot.report).toMatchObject({
      mode: "read-pilot", app: "notes", source: plan.source, candidateDigest: await mcpDigest(candidate),
      selected: ["get.note", "find"], deferred: ["change", "publish", "delete", "new_key"],
      toolCount: 2, runtimeChecked: false, approved: false,
    });
    expect(pilot.report.definitionDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(JSON.stringify(pilot.report)).not.toMatch(/private note|example\.org|description/);
    expect(JSON.stringify({ plan, source })).toBe(original);
    const single = await prepareMcpPilot(source, plan, served, ["get.note"]);
    expect(single).toMatchObject({ ok: true, report: { selected: ["get.note"], deferred: ["find", "change", "publish", "delete", "new_key"] } });
    const changed = await prepareMcpPilot(source, plan, [both[1], { ...both[0], description: "Changed" }], chosen);
    if (!changed.ok) throw Error(changed.problems.join());
    expect(changed.report.definitionDigest).not.toBe(pilot.report.definitionDigest);
    expect(changed.report.candidateDigest).toBe(pilot.report.candidateDigest);
  });

  it("cannot fall back to all, a changed source, an implicit name, a mutation or a paid read", async () => {
    const plan = await answered();
    for (const selection of [null, undefined, "get.note", {}, [], [1], ["get.note", "get.note"], ["GET.NOTE"],
      ["notes_get.note"], ["D_notes_get_note"], ["*"], ["missing"], plan.tools.map(t => t.tool)]) {
      expect((await prepareMcpPilot(source, plan, served, selection as string[])).ok).toBe(false);
    }
    for (const scopes of [["context:write"], ["context:read", "context:write"], ["research:read"]]) {
      const edited = structuredClone(plan);
      edited.tools[0]!.access = { scopes, principals: ["person"] } as typeof edited.tools[number]["access"];
      const paid = [{ ...served[0], _meta: { "com.admetos/scopes": scopes } }];
      expect((await prepareMcpPilot(source, edited, paid, ["get.note"])).ok).toBe(false);
    }
    for (const t of plan.tools.slice(2)) {
      t.access = { scopes: ["context:read"], principals: ["person"] };
      expect((await prepareMcpPilot(source, plan, [{ ...served[0], name: t.tool }], [t.tool])).ok).toBe(false);
    }
    const changed = { ...source, extension: {} };
    expect((await prepareMcpPilot(changed, plan, served, ["get.note"])).ok).toBe(false);
    const fake = await answered();
    fake.tools[1]!.effect = "external";
    expect((await prepareMcpPilot(source, fake, served, ["get.note"])).ok).toBe(false);
    expect((await prepareMcpPilot(source, await worksheet(source), served, ["get.note"])).ok).toBe(false);
    for (const manifest of [
      { ...source, mcp: { ...source.mcp, protocolVersion: MCP_STATELESS_VERSION } },
      { ...source, mcp: { ...source.mcp, tools: [...source.mcp.tools, { name: "already", effect: "read", access }] } },
      { ...source, mcp: { ...source.mcp, tools: [{ ...old.mcp.tools[0], areas: ["secrets"] }, ...source.mcp.tools.slice(1)] } },
      { ...source, mcp: { ...source.mcp, tools: [{ ...old.mcp.tools[0], output: "trusted" }, ...source.mcp.tools.slice(1)] } },
    ]) expect((await prepareMcpPilot(manifest, await answered(manifest), served, ["get.note"])).ok).toBe(false);
  });

  it("requires an independent exact listing with consistent annotations and scopes", async () => {
    const plan = await answered();
    for (const wire of [null, undefined, [], [served[0], served[0]], [both[1]], both, [{ ...served[0], _meta: {} }],
      [{ ...served[0], inputSchema: { type: "object" } }],
      ...[null, {}, { readOnlyHint: false }, { readOnlyHint: true, openWorldHint: true },
        { readOnlyHint: true, destructiveHint: "false" }].map(annotations => [{ ...served[0], annotations }])]) {
      expect((await prepareMcpPilot(source, plan, wire, ["get.note"])).ok).toBe(false);
    }
  });

  it("requires an explicit CLI mode and exact selection with exclusive local output", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-pilot-"));
    const log: string[] = [];
    let calls = 0;
    const io = { out: (s: string) => log.push(s), err: (s: string) => log.push(s), fetch: async () => { calls++; throw Error(); } };
    const input = join(dir, "source"), plan = join(dir, "plan"), list = join(dir, "list"), out = join(dir, "proposed");
    const cli = (names: string) => runCli(["--pilot-mcp", input, "--plan", plan, "--only", names, "--listing", list, "--out", out], io);
    try {
      await writeFile(input, JSON.stringify(source));
      await writeFile(plan, JSON.stringify(await answered()));
      await writeFile(list, JSON.stringify(both));
      expect(await cli("get.note")).toBe(1);
      expect(await cli("find,*")).toBe(1);
      const guarded = (name: string) => runCli(["--pilot-mcp", input, "--plan", plan, "--only", "find,get.note",
        "--read-ticket", name, "--listing", list, "--out", join(dir, "guarded")], io);
      expect(await guarded("all")).toBe(2);
      expect(await guarded("fixed-single-use")).toBe(0);
      expect(JSON.parse(log.at(-1)!)).toMatchObject({
        readTicket: "fixed-single-use", explicitUntrusted: ["get.note", "find"], approved: false,
      });
      expect(JSON.parse(await readFile(join(dir, "guarded"), "utf8")).mcp.tools)
        .toMatchObject(Array(2).fill({ readTicket: "fixed-single-use", output: "untrusted" }));
      expect(await cli("")).toBe(2);
      expect(await readdir(dir)).not.toContain("proposed");
      expect(await cli("find,get.note")).toBe(0);
      expect(JSON.parse(log.at(-1)!)).toMatchObject({ mode: "read-pilot", approved: false, selected: ["get.note", "find"] });
      const text = await readFile(out, "utf8");
      expect(JSON.parse(text).mcp.tools).toHaveLength(2);
      expect(await cli("get.note,find")).toBe(2);
      expect(await readFile(out, "utf8")).toBe(text);
      expect(calls).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
