import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mcpDefinitionDigest, mcpDeploymentRoutes, mcpDigest } from "@admetos/contracts";
import { recordMcpRelease, upgradeMcpProduct } from "../src/mcp-release.js";
import { stageMcpProduct } from "../src/mcp-stage.js";
import { verifyMcpProposal } from "../src/mcp-proposal.js";
import { runCli } from "../src/run.js";

const fixture = async (name: string) => JSON.parse(await readFile(new URL("./fixtures/" + name, import.meta.url), "utf8"));
const manifest = await fixture("mcp-app.json");
const listing = await fixture("mcp-listing.json");
const registry = {
  format: "admetos.mcp-definitions/v2", products: ["alpha", "zulu"].map((app, i) => ({
    app, url: "https://" + app + ".example.org/mcp", transport: i ? "disabled" : "service",
    tools: [{ name: "get", digest: "sha256:" + "1".repeat(64), providerInput: true }],
  })),
};

describe("deployment proposal", () => {
  it("checks a complete listing and adds exactly one explicit path without modifying the baseline", async () => {
    const original = structuredClone(registry);
    for (const transport of ["service", "public", "disabled"]) {
      const result = await stageMcpProduct(manifest, { listing, registry, transport });
      if (!result.ok) throw Error(result.problems.join(", "));
      expect(registry).toEqual(original);
      const installed = {
        app: manifest.id, url: manifest.mcp.url, transport,
        tools: [{ name: "get_note", digest: await mcpDefinitionDigest(listing.tools[0]) }],
      };
      expect(result.candidate.products).toEqual([original.products[0], installed, original.products[1]]);
      expect(result.report).toMatchObject({ format: "admetos.mcp-stage/v1", app: manifest.id, transport,
        baseDigest: await mcpDigest(original), candidateDigest: await mcpDigest(result.candidate),
        entryDigest: await mcpDigest(installed), runtimeChecked: false, approved: false, applied: false });
      expect(result.report.binding).toBe(transport === "service" ? "MCP_PRODUCT_NOTES" : undefined);
      const route = mcpDeploymentRoutes(result.candidate).find(r => r.app === "notes");
      if (transport === "disabled") expect(route).toBeUndefined();
      else expect(route).toEqual({ app: "notes", url: installed.url,
        ...(transport === "public" ? { public: true } : { binding: "MCP_PRODUCT_NOTES" }) });
      expect(JSON.stringify(result)).not.toContain(listing.tools[0].description);
      expect((await stageMcpProduct(manifest, { listing, registry: result.candidate, transport })).ok).toBe(false);
    }
  });

  it("refuses reserved names, disabled destinations, old formats, errors in the listing and unspecified transport", async () => {
    const attempt = (override: object) => stageMcpProduct(manifest, { listing, registry, transport: "service", ...override });
    for (const override of [
      { listing: undefined }, { listing: [] }, { listing: { tools: [...listing.tools, ...listing.tools] } },
      { registry: { ...registry, format: "admetos.mcp-definitions/v1" } }, { registry: { ...registry, extra: true } },
      { transport: true }, { transport: "worker" }, { transport: undefined }, { transport: "PUBLIC" },
      ...[{ app: manifest.id }, { url: manifest.mcp.url }].map(change => ({
        registry: { ...registry, products: [{ ...registry.products[1], ...change }] },
      })),
    ]) expect((await attempt(override)).ok).toBe(false);
  });

  it("writes only a new local registry, never activates a deployment or overwrites a file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-stage-"));
    const paths = ["app.json", "listing.json", "base.json", "next.json"].map(p => join(dir, p));
    const cmd = ["--stage-mcp", paths[0]!, "--listing", paths[1]!, "--registry", paths[2]!, "--transport", "service", "--out", paths[3]!];
    const messages: string[] = [];
    let calls = 0;
    const io = { out: (v: string) => messages.push(v), err: (v: string) => messages.push(v),
      fetch: async () => { calls++; throw Error("Unexpected network"); } };
    try {
      await Promise.all([manifest, listing, registry].map((v, i) => writeFile(paths[i]!, JSON.stringify(v))));
      expect(await runCli(cmd.slice(0, -2), io)).toBe(2);
      expect(await runCli([...cmd, "--transport", "public"], io)).toBe(2);
      expect(await runCli(cmd.map(v => v === "service" ? "invalid" : v), io)).toBe(1);
      expect(await readdir(dir)).not.toContain("next.json");
      expect(await runCli(cmd, io)).toBe(0);
      const proposal = JSON.parse(messages.at(-1)!);
      const next = JSON.parse(await readFile(paths[3]!, "utf8"));
      const verify = [...cmd.slice(0, -2), "--check", paths[3]!, "--expect", proposal.proposalId];
      expect(await runCli(verify, io)).toBe(0);
      expect(JSON.parse(messages.at(-1)!)).toMatchObject({
        mode: "stage", reproduced: true, proposalId: proposal.proposalId, releaseId: proposal.release.releaseId,
        approved: false, applied: false, runtimeChecked: false,
      });
      expect(await runCli(verify.slice(0, -2), io)).toBe(2);
      expect(await runCli([...verify, "--out", paths[3]!], io)).toBe(2);
      expect(await runCli(verify.map(v => v === paths[3] ? paths[2]! : v), io)).toBe(1);
      expect(await runCli(verify.map(v => v === "service" ? "public" : v), io)).toBe(1);
      expect(await runCli([...verify.slice(0, -1), proposal.release.releaseId], io)).toBe(1);
      expect(await runCli([...verify.slice(0, -3), "https://example.org", ...verify.slice(-2)], io)).toBe(2);
      expect(proposal).toMatchObject({ baseDigest: await mcpDigest(registry), candidateDigest: await mcpDigest(next),
        binding: "MCP_PRODUCT_NOTES", listingChecked: true, runtimeChecked: false, applied: false });
      if (process.platform !== "win32") expect((await stat(paths[3]!)).mode & 0o077).toBe(0);
      expect(await runCli(cmd.map(v => v === "service" ? "public" : v), io)).toBe(2);
      expect(JSON.parse(await readFile(paths[3]!, "utf8"))).toEqual(next);
      expect(JSON.parse(await readFile(paths[2]!, "utf8"))).toEqual(registry);
      expect(calls).toBe(0);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
describe("in-place product upgrades", () => {
  async function current(transport = "service") {
    const base = await stageMcpProduct(manifest, { listing, registry, transport });
    if (!base.ok) throw Error(base.problems.join());
    return { from: base.report.release.releaseId, previous: manifest, previousListing: listing,
      registry: base.candidate, listing };
  }

  const changed = { ...manifest, extension: "private product extension" };
  const revision = { tools: [{ ...listing.tools[0], description: "Replacement description" }] };
  it("binds exact artifacts and replaces one row without selecting a route or exposing product text", async () => {
    for (const transport of ["service", "public", "disabled"]) {
      const state = await current(transport);
      const snapshot = structuredClone(state);
      const check = await recordMcpRelease(manifest, state);
      if (!check.ok) throw Error(check.problems.join());
      expect(check.report).toMatchObject({
        format: "admetos.mcp-release/v1", releaseId: state.from,
        manifestDigest: await mcpDigest(manifest), listingDigest: await mcpDigest(listing.tools),
        transport, approved: false, runtimeChecked: false, applied: false,
      });
      const result = await upgradeMcpProduct(changed, { ...state, listing: revision });
      if (!result.ok) throw Error(result.problems.join());
      expect(state).toEqual(snapshot);
      const before = state.registry.products;
      expect(result.candidate.products).toEqual([before[0], {
        app: "notes", url: manifest.mcp.url, transport,
        tools: [{ name: "get_note", digest: await mcpDefinitionDigest(revision.tools[0]) }],
      }, before[2]]);
      expect(result.report).toMatchObject({
        from: state.from, transport, registrationChanged: false, registryChanged: true, changes: [],
        definitionChanges: [{ tool: "get_note", kind: "modified", fields: ["description"] }],
        approved: false, applied: false, runtimeChecked: false, release: { approved: false },
        baseDigest: await mcpDigest(state.registry), candidateDigest: await mcpDigest(result.candidate),
      });
      const next = await recordMcpRelease(changed, { registry: result.candidate, listing: revision });
      expect(next).toEqual({ ok: true, report: result.report.release });
      expect(result.report.release.releaseId).not.toBe(state.from);
      expect(JSON.stringify(result)).not.toMatch(/Replacement description|private product extension|workspace note/);
    }
  });

  it("reproduces a controlled id even when access, and only access, changed", async () => {
    const state = await current();
    const next = structuredClone(manifest);
    next.mcp.tools[0].access.principals = ["person"];
    const restricted = await upgradeMcpProduct(next, state);
    if (!restricted.ok) throw Error(restricted.problems.join());
    expect(restricted.candidate).toStrictEqual(state.registry);
    const { proposalId, ...fields } = restricted.report;
    expect(proposalId).toBe(await mcpDigest(["admetos.mcp-proposal/v1", fields]));
    const options = { ...state, mode: "upgrade" as const, candidate: state.registry, expect: proposalId };
    expect(await verifyMcpProposal(next, options)).toMatchObject({ ok: true, report: {
      proposalId, baseDigest: fields.baseDigest, candidateDigest: fields.baseDigest,
      releaseId: fields.release.releaseId, reproduced: true, approved: false, applied: false,
    } });
    const other = { ...state.registry, products: [...state.registry.products].reverse() };
    const attempt = async (v: unknown, override = {}) => verifyMcpProposal(v, { ...options, ...override });
    // These are valid changes independently. They have the same registry
    // before and after the change but differ from what the operator reviewed.
    expect(await attempt(changed)).toMatchObject({ ok: false });
    expect(await attempt({ ...next, extension: true })).toMatchObject({ ok: false });
    for (const override of [
      { registry: other, candidate: other }, { candidate: other }, { candidate: { ...state.registry, extra: true } },
      { expect: fields.baseDigest }, { expect: "" }, { expect: [proposalId] },
      { mode: "unexpected" }, { mode: "stage", transport: "service" },
      { from: fields.release.releaseId }, { previous: changed }, { previousListing: revision }, { listing: revision },
    ]) expect(await attempt(next, override)).toMatchObject({ ok: false });
  });

  it("detects authority-only and source-only changes even when the operator registry stays byte-identical", async () => {
    const state = await current();
    const next = structuredClone(manifest);
    next.mcp.tools[0].access.principals = ["person"];
    const restricted = await upgradeMcpProduct(next, state);
    if (!restricted.ok) throw Error(restricted.problems.join());
    expect(restricted.report).toMatchObject({
      registryChanged: false, registrationChanged: true, changes: [{ tool: "get_note", kind: "tightened" }],
      definitionChanges: [],
    });
    const restored = await upgradeMcpProduct(manifest, {
      ...state, previous: next, from: restricted.report.release.releaseId,
    });
    expect(restored).toMatchObject({ ok: true, report: {
      registryChanged: false, registrationChanged: true, changes: [{ tool: "get_note", kind: "loosened" }],
      release: { releaseId: state.from, approved: false },
    } });
    expect(await upgradeMcpProduct(changed, state)).toMatchObject({
      ok: true, report: { registryChanged: false, registrationChanged: false, changes: [], definitionChanges: [] },
    });
    expect(await upgradeMcpProduct(next, { ...state, previous: changed })).toMatchObject({ ok: false });
  });

  it("rejects stale prior inputs, missing listings, route changes and no-ops, while leaving independent rows alone", async () => {
    const state = await current();
    const moved = structuredClone(manifest);
    moved.mcp.url = "https://notes.example.org/other";
    const other = structuredClone(state.registry);
    other.products[0]!.transport = "disabled";
    expect(await upgradeMcpProduct(changed, { ...state, registry: other })).toMatchObject({
      ok: true, candidate: other, report: { baseDigest: await mcpDigest(other) },
    });
    const swapped = structuredClone(state.registry);
    swapped.products[1]!.transport = "public";
    for (const override of [
      { from: undefined }, { from: "sha256:" + "0".repeat(64) }, { from: await mcpDigest(state.registry) },
      { previous: changed }, { previousListing: revision }, { previousListing: undefined }, { listing: undefined },
      { listing: { tools: [] } }, { registry }, { registry: swapped },
    ]) expect(await upgradeMcpProduct(changed, { ...state, ...override })).toMatchObject({ ok: false });
    expect(await upgradeMcpProduct(manifest, state)).toMatchObject({ ok: false });
    expect(await upgradeMcpProduct(moved, state)).toMatchObject({ ok: false });
    expect(await recordMcpRelease(manifest, { ...state, listing: revision })).toMatchObject({ ok: false });
  });

  it("pins the previous provider schema too and leaves every exception change to a separate review", async () => {
    const state = await current();
    state.registry.products[1]!.tools[0] = {
      name: "get_note", providerInput: true, digest: await mcpDefinitionDigest(listing.tools[0], true),
    };
    const locked = await recordMcpRelease(manifest, state);
    if (!locked.ok) throw Error(locked.problems.join());
    const prior = { ...state, from: locked.report.releaseId };
    const variation = structuredClone(listing);
    variation.tools[0].inputSchema.properties.id.maxLength = 128;
    const before = await recordMcpRelease(manifest, { ...state, listing: variation });
    if (!before.ok) throw Error(before.problems.join());
    expect(before.report.entryDigest).toBe(locked.report.entryDigest);
    expect(before.report.releaseId).not.toBe(locked.report.releaseId);
    expect(await upgradeMcpProduct(changed, prior)).toMatchObject({ ok: true });
    expect(await upgradeMcpProduct(changed, { ...prior, previousListing: variation })).toMatchObject({ ok: false });
    expect(await upgradeMcpProduct(changed, { ...prior, listing: variation })).toMatchObject({ ok: false });
    expect(await upgradeMcpProduct(changed, { ...prior, listing: revision })).toMatchObject({ ok: false });
  });

  it("performs both commands entirely offline, uses exclusive output and never takes a new transport", async () => {
    const state = await current();
    const dir = await mkdtemp(join(tmpdir(), "mcp-upgrade-"));
    const paths = ["old.json", "listing.json", "base.json", "new.json", "other.json", "proposal.json"].map(p => join(dir, p));
    const log: string[] = [];
    let calls = 0;
    const io = { out: (v: string) => log.push(v), err: (v: string) => log.push(v),
      fetch: async () => { calls++; throw Error("Unexpected network"); } };
    try {
      await Promise.all([manifest, listing, state.registry, changed, revision].map((v,i) => writeFile(paths[i]!, JSON.stringify(v))));
      const check = ["--record-mcp", paths[0]!, "--listing", paths[1]!, "--registry", paths[2]!];
      expect(await runCli(check, io)).toBe(0);
      expect(JSON.parse(log.pop()!)).toMatchObject({ releaseId: state.from });
      const upgrade = ["--upgrade-mcp", paths[3]!, "--listing", paths[4]!, "--registry", paths[2]!,
        "--previous", paths[0]!, "--previous-listing", paths[1]!, "--from", state.from, "--out", paths[5]!];
      expect(await runCli([...upgrade, "--transport", "public"], io)).toBe(2);
      expect(await runCli(upgrade.map(s => s === state.from ? "invalid" : s), io)).toBe(1);
      expect(await readdir(dir)).toHaveLength(5);
      expect(await runCli(upgrade, io)).toBe(0);
      const report = JSON.parse(log.pop()!);
      const data = JSON.parse(await readFile(paths[5]!, "utf8"));
      expect(report.candidateDigest).toEqual(await mcpDigest(data));
      const verify = [...upgrade.slice(0, -2), "--check", paths[5]!, "--expect", report.proposalId];
      expect(await runCli(verify, io)).toBe(0);
      expect(JSON.parse(log.pop()!)).toMatchObject({ mode: "upgrade", reproduced: true, proposalId: report.proposalId });
      expect(await runCli([...verify.slice(0, -1), state.from], io)).toBe(1);
      expect(await runCli(verify.map(v => v === paths[5] ? paths[2]! : v), io)).toBe(1);
      expect(await runCli([...verify, "--from", state.from], io)).toBe(2);
      expect(await readdir(dir)).toHaveLength(6);
      expect((await stat(paths[5]!)).mode & 0o777).toBe(0o600);
      expect(await runCli(upgrade, io)).toBe(2);
      expect(JSON.parse(await readFile(paths[2]!, "utf8"))).toEqual(state.registry);
      expect(calls).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
