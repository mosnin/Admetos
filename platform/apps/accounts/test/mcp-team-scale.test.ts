import { expect, it } from "vitest";
import { MAX_TEAMS_PER_MEMBER, mcpBinding, type McpBoundary, type McpProduct } from "@admetos/contracts";
import { resolveLimits, saveBoundary, subjectAccess, targetsFor, type LimitSnapshot } from "../src/mcp-boundaries.js";
import type { Subject } from "../src/mcp.js";
import { consentState } from "../src/mcp-identity.js";
import { org, setup } from "./helpers.js";

// Include the actual SQL lookup, UTF-8 JSON, strict decoder, intersection
// and one product binding check. Identity and directory resolution are
// measured separately. These synthetic rules fit the public storage caps.
it("loads large repeated and distinct settings for a member of every allowed team", async () => {
  const env = await setup();
  const { owner, id, slug } = await org(env, "acme");
  const store = env.auth.security.db;
  const teams = Array.from({ length: MAX_TEAMS_PER_MEMBER }, (_, i) => "tem_" + String(i).padStart(26, "0"));
  const create = env.sqlite.prepare("insert into orgTeam values (?,?,?,?,?)");
  const join = env.sqlite.prepare("insert into orgTeamMember values (?,?,?,?)");
  for (const team of teams) {
    const now = Date.now();
    create.run(team, id, team, now, now);
    join.run(team, id, owner.id, now);
  }
  const subject: Subject = {
    kind: "person", userId: owner.id, clientId: "fixture", exp: Math.floor(Date.now() / 1000) + 300,
    org: { id, slug, name: "Acme", role: "owner", teams }, scopes: ["context:read"],
  };
  const products: McpProduct[] = Array.from({ length: 16 }, (_, i) => ({
    id: "product-" + i, mcp: "https://product-" + i + ".example.invalid/mcp", scopes: subject.scopes,
    tools: Array.from({ length: 160 }, (_, j) => ({ name: "lookup_" + i + "_" + j, effect: "read" })),
  }));
  const app = products.at(-1)!;
  const grants = await Promise.all(products.map(async a => ({
    app: a.id, binding: await mcpBinding(a), tools: a.tools.map(t => t.name), scopes: ["context:read" as const],
  })));
  const targets = targetsFor(subject);
  expect(targets.length).toBe(35);
  const lookup = async () => (await subjectAccess(store, subject)).apply(app, subject.scopes, "person");
  for (const [revision, layout] of ["same", "different"].entries()) {
    let bytes = 0;
    for (const [i, target] of targets.entries()) {
      const apps = grants.map(g => ({ ...g, tools: g.tools.filter((_, j) => !revision || j !== i) }));
      const boundary: McpBoundary = { version: 1, mode: "custom", apps, graph: false };
      bytes += new TextEncoder().encode(JSON.stringify(boundary)).length;
      expect(await saveBoundary(store, id, owner.id, target, revision, boundary)).toBe(true);
    }
    const expected = app.tools.slice(revision ? targets.length : 0);
    expect((await lookup())?.tools).toEqual(expected);
    // The same live membership and 35 selections return as separate rows.
    // Exercise the rule evaluator in isolation. The synthetic client has
    // no consent and cannot authenticate at the HTTP endpoint.
    const read = await consentState(store, id, owner.id, subject.clientId);
    expect(read!.limits.selections).toHaveLength(targets.length);
    expect(JSON.parse(read!.identity.teams).sort()).toEqual(teams);
    expect(read!.limits.selections.reduce((n, r) => {
      if (typeof r.boundary !== "string") throw Error("Expected an independent team or client document");
      return n + new TextEncoder().encode(r.boundary).length;
    }, 0)).toBe(bytes);
    const combined = resolveLimits(subject, read!.limits);
    expect((await combined.apply(app, subject.scopes, "person"))?.tools).toEqual(expected);
    if (process.env.MCP_BENCH) {
      const times: number[] = [];
      for (let i = 0; i < 45; i++) {
        const start = performance.now();
        const row = await lookup();
        if (i >= 5) times.push(performance.now() - start);
        expect(row?.tools).toEqual(expected);
      }
      times.sort((a, b) => a - b);
      console.log("MCP_TEAMS", JSON.stringify({
        layout, bytes, samples: times.length, levels: targets.length, count: expected.length,
        p50Ms: times[19], p95Ms: times[37],
      }));
    }
  }
  // No request-local deduplication can suppress a later change.
  expect(await saveBoundary(store, id, owner.id, targets[17]!, 2, { version: 1, mode: "off" })).toBe(true);
  expect(await lookup()).toBeNull();
  const next = await consentState(store, id, owner.id, subject.clientId);
  expect(resolveLimits(subject, next!.limits).candidates).toEqual([]);
  env.sqlite.close();
}, process.env.MCP_BENCH ? 120_000 : 20_000);
it("accepts explicit misses only for the full set of independently verified selectors", () => {
  const teamId = "tem_" + "0".repeat(26);
  const subject: Subject = {
    kind: "person", userId: "member", clientId: "https://example.org/α?id=1&v=2", exp: 2_000_000_000,
    org: { id: "one", slug: "one", name: "One", role: "owner", teams: [teamId] }, scopes: ["context:read"],
  };
  const keys = [
    ["workspace"], ["person", "member"], ["team", teamId], ["client", "member", subject.clientId],
  ].map(id => JSON.stringify(id));
  const missed = keys.map(target => ({ target, selector: null, ruleRevision: null, boundary: null }));
  type Row = LimitSnapshot["selections"][number];
  const snapshot = (selections: Row[]) => ({ org: "one", selections });
  const evaluate = (rows: Row[]) => resolveLimits(subject, snapshot(rows));
  expect(evaluate([...missed].reverse()).graph).toBe(true);
  expect(() => resolveLimits(subject, { ...snapshot(missed), org: "other" })).toThrow();
  // Every one of the four selectors must be present exactly once, even
  // when no rule exists for it. The order of returned rows is irrelevant.
  for (let mask = 0; mask < 16; mask++) {
    const rows = missed.filter((_, i) => mask & (1 << i));
    if (mask !== 15) expect(() => evaluate(rows)).toThrow();
    for (const duplicate of rows) expect(() => evaluate([...rows, duplicate])).toThrow();
  }
  for (let i = 0; i < keys.length; i++) {
    const selector = keys[i]!;
    const saved = { target: selector, selector, ruleRevision: 1, boundary: JSON.stringify({ version: 1, mode: "off" }) };
    const change = (row: Row) => missed.map((m, j) => j === i ? row : m);
    expect(evaluate(change(saved)).graph).toBe(false);
    expect(evaluate(change(saved)).candidates).toEqual([]);
    for (const patch of [{ target: null }, { target: keys[(i + 1) % keys.length]! }, { target: "other" },
      { selector: null }, { selector: "other" }, { boundary: null }, { boundary: "{" }, { boundary: "{}" },
      { ruleRevision: null }, { ruleRevision: 0 }, { ruleRevision: 1.5 }, { ruleRevision: NaN }]) {
      expect(() => evaluate(change({ ...saved, ...patch }))).toThrow();
    }
  }
});
