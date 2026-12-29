import { createHash } from "node:crypto";
import { link, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { mcpDigest, MCP_STATELESS_VERSION } from "@admetos/contracts";
import { compareMcpSources, MCP_SOURCE_BYTES } from "../src/mcp-sources.js";
import { runCli } from "../src/run.js";

const base = JSON.parse(await readFile(new URL("./fixtures/mcp-app.json", import.meta.url), "utf8"));
const alpha = { name: "a.a", effect: "read" };
const beta = { name: "b", effect: "write" };
const access = { principals: ["person"], scopes: ["context:read"] };
const before = { ...base, mcp: { url: base.mcp.url, tools: [alpha, beta, { name: "c", effect: "read" }] } };
const after = {
  ...base, publisher: { ...base.publisher, name: "Test owner" },
  auth: { ...base.auth, agents: undefined, scopes: ["openid", "context:read", "wallet:charge", "email"] },
  mcp: {
    ...base.mcp, url: "https://new.example.org/mcp", extra: { private: 1 },
    tools: [
      { ...beta, effect: "external", access, irreversible: true, areas: [] },
      { ...alpha, output: "untrusted", custom: { private: true } },
      { name: "d", effect: "destructive", access },
    ],
  },
};
const file = async (value: unknown) => ({ bytes: Buffer.from(JSON.stringify(value)), expected: await mcpDigest(value) });
const old = await file(before), next = await file(after);
const invalid = { ok: false, problem: "invalid_source_pair" };

it("compares complete source declarations, registration, all scopes and common order", async () => {
  const result = await compareMcpSources(old, next);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const { summary, changes, scopes, agentScopes } = result.report;
  expect(summary).toEqual({
    identical: false, before: 3, after: 3, added: 1, removed: 1, modified: 2, unchanged: 0,
    undecidedBefore: 3, undecidedAfter: 1, registrationChanged: true, authChanged: true,
    scopesAdded: 2, scopesRemoved: 0, agentScopesAdded: 0, agentScopesRemoved: 1,
    destinationChanged: true, protocolChanged: true, mcpExtensionsChanged: true, retainedOrderChanged: true,
  });
  expect(changes).toEqual([
    { tool: "a.a", kind: "modified", from: "read", to: "read", fields: ["output", "extensions"] },
    { tool: "b", kind: "modified", from: "write", to: "external", fields: ["access", "areas", "effect", "irreversible"] },
    { tool: "c", kind: "removed", from: "read", to: null },
    { tool: "d", kind: "added", from: null, to: "destructive" },
  ]);
  expect(scopes).toEqual({ added: ["email", "wallet:charge"], removed: [] });
  expect(agentScopes).toEqual({ added: [], removed: ["context:read"] });
  expect(JSON.stringify(result)).not.toMatch(/example.org|private|custom|new\.|Test owner|extra|person|untrusted/);
});

it("handles extension-only changes, scope ordering, reordered object keys and the largest valid inputs", async () => {
  const previous = await file({ ...before, auth: { ...base.auth, scopes: [...base.auth.scopes, "openid"] } });
  const auth = await compareMcpSources(old, previous);
  expect(auth).toMatchObject({ ok: true, report: { summary: { identical: false, authChanged: true, scopesAdded: 0, scopesRemoved: 0 }, changes: [] } });
  const extension = await compareMcpSources(old, await file({ ...before, "x-private": null }));
  expect(extension).toMatchObject({ ok: true, report: { summary: { identical: false, registrationChanged: true }, changes: [] } });
  const ordered = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(before).reverse()), null, 2));
  const bytes = Buffer.concat([ordered, Buffer.alloc(MCP_SOURCE_BYTES - ordered.length, 32)]);
  expect(await compareMcpSources(old, { bytes, expected: old.expected })).toMatchObject({
    ok: true, report: { summary: { identical: true, unchanged: 3 }, changes: [] },
  });
  const full = (prefix: string) => file({ ...before, mcp: { ...before.mcp,
    tools: Array.from({ length: 500 }, (_, i) => ({ name: prefix + i, effect: "read" })) } });
  expect(await compareMcpSources(await full("x"), await full("y"))).toMatchObject({
    ok: true, report: { summary: { added: 500, removed: 500, modified: 0, retainedOrderChanged: false } },
  });
});

it("rejects cross-product, stale, ambiguous, invalid or oversized sources without publishing parser text", async () => {
  for (const bad of [
    await file({ ...before, id: "another" }),
    await file({ ...before, mcp: { ...before.mcp, tools: [alpha, alpha] } }),
    await file({ ...before, auth: { ...before.auth, scopes: ["openid", "sensitive"] } }),
    await file({ ...before, mcp: undefined }),
    { ...next, expected: old.expected },
    { ...old, bytes: Buffer.from(old.bytes.toString().replace('"effect"', '"eff\\u0065ct":"sensitive","effect"')) },
    { ...old, bytes: Buffer.from(old.bytes.toString().replace('"id"', '"id":"other","id"')) },
    { ...old, bytes: Buffer.concat([Buffer.from([0xff]), old.bytes]) },
    { ...old, bytes: Buffer.concat([old.bytes, Buffer.alloc(MCP_SOURCE_BYTES, 32)]) },
  ]) {
    expect(await compareMcpSources(old, bad)).toEqual(invalid);
    expect(await compareMcpSources(bad, old)).toEqual(invalid);
  }
});

it("withholds names and pins on stdout, rejects linked files and exclusively writes verified reports", async () => {
  const root = await mkdtemp(join(tmpdir(), "mcp-drift-"));
  const earlier = join(root, "earlier"), later = join(root, "later"), output = join(root, "changes");
  const command = ["--compare-mcp-sources", earlier, "--from", old.expected, "--later", later, "--to", next.expected];
  const check = async (args: string[], expected: number) => {
    const lines: string[] = [];
    const emit = (line: string) => { lines.push(line); };
    expect(await runCli(args, { out: emit, err: emit })).toBe(expected);
    expect(lines.join(" ")).not.toMatch(/notes|a\.a|example\.org|wallet:charge|sha256:[a-f0-9]{64}|x-private/);
    return lines[0]!;
  };
  try {
    await writeFile(earlier, old.bytes);
    await writeFile(later, next.bytes);
    expect(JSON.parse(await check(command, 0))).toMatchObject({ ok: true, identical: false, modified: 2 });
    await check([...command, "--out", output, "--check", "--check"], 2);
    await check([...command.slice(0, 7), old.expected, "--out", output], 1);
    expect(await readdir(root)).toHaveLength(2);
    expect(JSON.parse(await check([...command, "--out", output, "--check"], 1))).toMatchObject({ ok: false, verified: true });
    const saved = await readFile(output, "utf8");
    expect((await stat(output)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(saved)).toMatchObject({ app: "notes", from: old.expected, to: next.expected });
    await check([...command, "--out", output], 2);
    expect(await readFile(output, "utf8")).toBe(saved);
    const same = [...command.slice(0, 5), earlier, "--to", old.expected, "--check"];
    await check(same, 0);
    await symlink(earlier, join(root, "linked"));
    await check([command[0]!, join(root, "linked"), ...command.slice(2)], 2);
    await link(earlier, join(root, "other"));
    await check(same, 2);
    await writeFile(later, old.bytes.toString().replace('"id"', '"id":"other","id"'));
    await check(["--plan-mcp", later], 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.runIf(process.env.MCP_SOURCE_MATRIX === "1")("checks the directed product of grant ceilings, review state and tool ordering", async () => {
  const options = ["context:write", "wallet:charge"];
  const person = { ...alpha, access, output: "untrusted" };
  const variants = [
    null, alpha, person, { ...person, readTicket: "single-use" }, { ...person, readTicket: "fixed-single-use" },
    { ...person, output: "trusted" }, { ...person, effect: "write" },
  ];
  const cases = [];
  for (let permissions = 0; permissions < 9; permissions++) {
    const state = [permissions % 3, Math.floor(permissions / 3)];
    const scopes = ["openid", "context:read", ...options.filter((_, i) => state[i]! > 0)];
    const agents = { scopes: ["context:read", ...options.filter((_, i) => state[i] === 2)] };
    for (const variant of variants) for (const reverse of [false, true]) {
      const tools = [{ ...beta, access }, { ...alpha, name: "third", access }];
      if (reverse) tools.reverse();
      const record = { ...base, auth: { ...base.auth, scopes, agents }, mcp: {
        url: base.mcp.url, protocolVersion: MCP_STATELESS_VERSION, tools: variant ? [...tools, variant] : tools,
      } };
      cases.push(await file(record));
    }
  }
  const hash = createHash("sha256");
  let identical = 0, modified = 0, order = 0, scopes = 0, agents = 0;
  for (const earlier of cases) for (const later of cases) {
    const result = await compareMcpSources(earlier, later);
    if (!result.ok) throw new Error("Invalid pair");
    const r = result.report, s = r.summary;
    if (s.identical !== (earlier === later) || s.before !== s.unchanged + s.modified + s.removed ||
        s.after !== s.unchanged + s.modified + s.added || r.changes.length !== s.modified + s.added + s.removed ||
        r.changes.some(c => c.tool !== "a.a") || s.registrationChanged || s.protocolChanged ||
        s.destinationChanged || s.mcpExtensionsChanged) throw new Error("Unexpected source classification");
    hash.update(JSON.stringify([
      s.identical, s.authChanged, s.retainedOrderChanged, s.before, s.after, s.undecidedBefore, s.undecidedAfter,
      r.scopes.added, r.scopes.removed, r.agentScopes.added, r.agentScopes.removed,
      r.changes.map(c => [c.kind, c.from, c.to, c.fields ?? []]),
    ]) + "\n");
    identical += Number(s.identical);
    modified += s.modified;
    order += Number(s.retainedOrderChanged);
    scopes += s.scopesAdded + s.scopesRemoved;
    agents += s.agentScopesAdded + s.agentScopesRemoved;
  }
  const output = { pairs: cases.length ** 2, identical, modified, order, scopes, agents, sha256: hash.digest("hex") };
  console.log("MCP_SOURCE_MATRIX " + JSON.stringify(output));
  expect(output).toEqual({
    pairs: 15876, identical: 126, modified: 9720, order: 7938, scopes: 14112, agents: 14112,
    sha256: "80073748797e583e47ff5c14a5d62711731da4af88a1a5cc9b1d3133451b3007",
  });
}, 120000);
