import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  ApprovalObligation, ApprovalVote, approvalCoverage, mcpApprovalImplies, MAX_TEAMS_PER_MEMBER,
} from "../src/index.js";

const argumentsHash = "sha256:" + "e".repeat(64);
const team = (i: number) => "tem_" + String(i + 1).padStart(26, "0");
const rule = (dimension: number, count = 1) => ApprovalObligation.parse({
  type: "approval", reason: "policy.requires_approval", count, argumentsHash,
  approvers: dimension < 2 ? ["agent", "person"] : ["person"], distinctRoles: dimension === 1,
  ...(dimension >= 3 && dimension % 2 && { role: "admin" }),
  ...(dimension >= 4 && { team: team(Math.floor(dimension / 2) - 2) }),
  excludeRequester: true,
});

it("checks veto rights and positive credit separately with one shared requester exclusion", () => {
  const pair = rule(1, 2), mixed = rule(0, 2), person = rule(2), admin = rule(3), member = rule(4);
  // Five agents in the same role still represent only one distinct role.
  expect(mcpApprovalImplies([rule(0, 5)], [pair])).toBe(false);
  expect(mcpApprovalImplies([mixed, person], [pair, person])).toBe(true);
  expect(mcpApprovalImplies([mixed, member], [pair])).toBe(true);
  expect(mcpApprovalImplies([mixed, admin], [pair, admin, person])).toBe(true);
  expect(mcpApprovalImplies([rule(3, 5)], [person])).toBe(false);
  expect(mcpApprovalImplies([rule(5, 2)], [admin])).toBe(false);
  expect(mcpApprovalImplies([rule(5, 2), person], [admin, member])).toBe(true);
  expect(mcpApprovalImplies([rule(5, 2), person], [rule(6)])).toBe(false);
  expect(mcpApprovalImplies([rule(5, 2), admin], [member])).toBe(false);
  expect(mcpApprovalImplies([rule(4, 5), rule(6, 5)], [rule(2, 5)])).toBe(false);
  expect(mcpApprovalImplies([rule(4, 5), rule(6, 5), person], [rule(2, 5)])).toBe(true);
  expect(mcpApprovalImplies([{ ...mixed, approvers: ["agent"] }], [mixed])).toBe(true);
  expect(mcpApprovalImplies([{ ...mixed, role: "admin" }], [mixed])).toBe(false);
  expect(mcpApprovalImplies([person], [])).toBe(true);
  expect(mcpApprovalImplies([], [person])).toBe(false);
  expect(mcpApprovalImplies([admin], [{ ...admin, argumentsHash: "sha256:" + "b".repeat(64) }])).toBe(false);
  expect(mcpApprovalImplies(Array(11).fill(admin), [admin])).toBe(false);
  expect(MAX_TEAMS_PER_MEMBER).toBeGreaterThanOrEqual(10);
});

const at = "2026-12-29T00:00:00Z";
const run = process.env.MCP_APPROVAL_COVERAGE === "1";
const principal = (n: number, role: string, teams: string[], agent: boolean) =>
  ApprovalVote.parse({ at, decision: "approve", principal: agent
    ? { id: `a_${n}`, kind: "agent", role }
    : { id: `p_${n}`, kind: "person", role, teams } });

/** Histories collapse to the final consenting principals plus vetoes.
 * Enumerate cardinalities by role and exact team mask. Agents with the
 * same role are interchangeable except to a raw head count. */
function electorate(teams: number) {
  const classes = Array.from({ length: 2 << teams }, (_, i) =>
    (n: number) => principal(n, i & 1 ? "admin" : "member",
      Array.from({ length: teams }, (_, j) => j).filter(j => i & (2 << j)).map(team), false));
  const agents = (n: number, roles: number) => Array.from({ length: n }, (_, k) =>
    principal(k, `role${k % roles}`, [], true));
  const refusals = [...classes.map(make => make(99)), ...agents(1, 1)].map(v => ({ ...v, decision: "deny" as const }));
  function* people(cap: number, i = 0, vs: ApprovalVote[] = []): Generator<ApprovalVote[]> {
    if (i === classes.length) {
      yield vs;
      return;
    }
    // Saturate each category independently. Five admins and one
    // non-admin on the team can satisfy separate requirements.
    const add = Array.from({ length: cap }, (_, k) => classes[i]!(vs.length + k));
    for (let n = 0; n <= cap; n++) yield* people(cap, i + 1, vs.concat(add.slice(0, n)));
  }
  function* profiles(cap: number) {
    for (const ps of people(cap)) {
      yield ps;
      for (let a = 1; a <= cap; a++) {
        for (let roles = 1; roles <= a; roles++) yield [...ps, ...agents(a, roles)];
      }
    }
  }
  return { refusals, profiles };
}

for (const [teams, cap] of [[1, 5], [2, 2]] as const) {
  it.skipIf(!run)(`derives every strength and veto comparison with ${teams} team(s) at cap ${cap}`, () => {
    const { profiles, refusals } = electorate(teams);
    const width = 4 + 2 * teams, base = cap + 1, sets = base ** width;
    const choices = Array.from({ length: width }, (_, j) => Array.from({ length: cap }, (_, c) => rule(j, c + 1)));
    const rows = choices.map(v => v[0]!);
    const exclude = new Set<string>();
    const vetoes = rows.map(o => refusals.reduce((bits, v, i) =>
      bits | (approvalCoverage([o], [v], exclude).refused ? 1 << i : 0), 0));
    const powers = rows.map((_, j) => base ** j);
    const digit = (key: number, j: number) => Math.floor(key / powers[j]!) % base;
    const minima = new Uint8Array(sets * width).fill(255);
    let ballots = 0;
    for (const votes of profiles(cap)) {
      const counts = approvalCoverage(rows, votes, exclude).counts.map(x => Math.min(x, cap));
      const key = counts.reduce((k, x, j) => k + x * powers[j]!, 0);
      minima.set(counts, key * width);
      ballots++;
    }
    // Suffix minima on the finite product order. Each cell now holds
    // the least support in each dimension over all qualifying ballots.
    for (let j = 0; j < width; j++) {
      for (let key = sets - 1; key >= 0; key--) {
        if (digit(key, j) === cap) continue;
        for (let t = 0; t < width; t++) {
          const here = key * width + t, next = here + powers[j]! * width;
          minima[here] = Math.min(minima[here]!, minima[next]!);
        }
      }
    }
    expect(minima).not.toContain(255);
    let comparisons = 0, covers = 0, missingVeto = 0;
    const table = new Uint8Array(sets * width * cap);
    for (let key = 0; key < sets; key++) {
      const source: ApprovalObligation[] = [];
      let allowedVeto = 0;
      for (let j = 0; j < width; j++) {
        const n = digit(key, j);
        if (n) {
          source.push(choices[j]![n - 1]!);
          allowedVeto |= vetoes[j]!;
        }
      }
      for (let j = 0; j < width; j++) for (const goal of choices[j]!) {
        const enough = minima[key * width + j]! >= goal.count;
        const veto = (vetoes[j]! & ~allowedVeto) === 0;
        const actual = mcpApprovalImplies(source, [goal]);
        if (actual !== (enough && veto)) throw Error(JSON.stringify({ key, j, goal, actual, enough, veto }));
        table[comparisons++] = Number(actual);
        if (actual) covers++;
        if (enough && !veto) missingVeto++;
      }
    }
    expect(comparisons).toBe(sets * width * cap);
    console.log("MCP_APPROVAL_COVERAGE " + JSON.stringify({
      teams, cap, ballots, sets, comparisons, covers, missingVeto,
      digest: createHash("sha256").update(table).digest("hex"),
    }));
  }, 60_000);
}
