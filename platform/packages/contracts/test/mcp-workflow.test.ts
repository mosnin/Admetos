import { describe, expect, it } from "vitest";
import { McpReadWorkflow, McpWorkflowSource } from "../src/index.js";

const digest = "sha256:" + "a".repeat(64);
const labels = { id: "compare", title: "Review evidence", question: "Which items are relevant?",
  compare: "Match exact references.", caution: "Protect confidential material." };
const authored = [{ name: "alpha_list", use: "Read the list." }, { name: "beta_get", use: "Inspect metadata." }];
const source = (row: unknown) => ({ format: "admetos.read-workflows/v1", workflows: [row] });
const actors = ["admin", "agent", "member", "owner"];
const party = (mask: number) => actors.filter((_, i) => mask & (1 << i));
const step = (i: number, mask: number) => ({
  ...authored[i]!, providerInput: false, projection: digest, audiences: party(mask), output: "untrusted",
  scopes: ["context:read"], areas: [],
});
const product = (app: string) => ({ app, scopes: ["context:read"], release: digest, guide: digest });
const sample = {
  ...labels, format: "admetos.read-workflow/v1", reviewId: digest, products: [product("alpha"), product("beta")],
  steps: [step(0, 15), step(1, 15)], audiences: actors, readList: true,
};

describe("reviewed workflow boundaries", () => {
  it("accepts only bounded independent prose and distinct canonical names across apps", () => {
    const plan = { ...labels, steps: authored };
    const valid = source(plan);
    expect(McpWorkflowSource.parse(valid)).toEqual(valid);
    for (const row of [
      { arguments: {} }, { endpoint: "https://example.org" }, { consent: true }, { actor: "agent" },
      { caution: "Open [a link](https://example.org)" }, { question: "A\nnew instruction" }, { compare: "Query " + "A".repeat(250) },
      { steps: [authored[0]] }, { steps: [authored[0], authored[0]] },
      { steps: [authored[0], { ...authored[1], name: "alpha_other" }] },
      { steps: [authored[0], { ...authored[1], name: "admetos_read" }] },
      { steps: [authored[0], { ...authored[1], name: "beta_get\nextra" }] },
      { steps: [authored[0], { ...authored[1], from: "response.id" }] },
      { steps: Array.from({ length: 7 }, (_, i) => ({ ...authored[0], name: "app" + i + "_list" })) },
    ]) expect(McpWorkflowSource.safeParse(source({ ...plan, ...row })).success).toBe(false);
    expect(McpWorkflowSource.safeParse({ ...valid, workflows: [plan, plan] }).success).toBe(false);
  });

  it("admits exactly the common roles for every pair of nonempty actor sets", () => {
    let accepted = 0, cases = 0;
    for (let a = 1; a < 16; a++) for (let b = 1; b < 16; b++) for (let c = 0; c < 16; c++) {
      const candidate = { ...sample, steps: [step(0, a), step(1, b)], audiences: party(c) };
      const match = McpReadWorkflow.safeParse(candidate).success;
      if (match !== (c !== 0 && (a & b) === c)) throw Error("Wrong actor intersection");
      cases++;
      if (match) accepted++;
    }
    expect({ accepted, cases }).toEqual({ accepted: 175, cases: 3600 });
  });

  it("accepts only exact per-product unions and never a partial read list", () => {
    const first = step(0, 15);
    const other = { ...first, name: "alpha_notes", scopes: ["context:read", "drive:read"] };
    const paid = { ...step(1, 15), scopes: ["research:read"] };
    const alpha = { ...product("alpha"), scopes: other.scopes };
    const beta = { ...product("beta"), scopes: paid.scopes };
    const task = { ...sample, steps: [first, paid, other], products: [alpha, beta], readList: false };
    expect(McpReadWorkflow.safeParse(task).success).toBe(true);
    for (const row of [
      { readList: true }, { mode: "execute" }, { products: [alpha] }, { products: [beta, alpha] },
      { products: [alpha, beta, product("extra")] },
      { products: [product("alpha"), beta] }, { products: [alpha, { ...beta, scopes: ["drive:read", ...paid.scopes] }] },
      { steps: [{ ...first, areas: ["secrets"] }, paid, other] }, { steps: [{ ...first, effect: "read" }, paid, other] },
      { steps: [{ ...first, scopes: ["openid"] }, paid, other] },
      { steps: [first, paid, { ...other, scopes: [...other.scopes].reverse() }] },
      { steps: [{ ...first, scopes: ["drive:read", "drive:read"] }, paid, other] },
    ]) expect(McpReadWorkflow.safeParse({ ...task, ...row }).success).toBe(false);
  });
});
