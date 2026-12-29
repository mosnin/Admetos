import { expect, it } from "vitest";
import {
  McpFixedReadInputs, McpReadBudgetCheck, mcpFixedReadInputs, mcpFixedReadProof,
  mcpReadBudgetFits, projectMcpReadBudget,
} from "@admetos/contracts";
import { readBudget, type ReadLedger } from "../src/mcp-read-budget.js";
import { readSlots } from "../src/mcp-read-slots.js";

const nonce = "9d57796f-ef96-4db7-9449-63cb7eaf015d";
const app = "reports";
const org = "org";
const current = { org, selections: [], products: [{
  requestedApp: app, installedOrg: org, installedApp: app, installedScopes: "[]", installedTools: null,
  installedReview: "approved", productClient: "test", productName: "Reports", productScopes: "[]", productMetadata: null,
}] };
async function scope(width: number) {
  const tools = Array.from({ length: width }, (_, i) => "show" + i);
  const names = tools.map(tool => app + "_" + tool);
  const args = JSON.stringify(Object.fromEntries(names.map(name => [name, {}])));
  const inputs = (await mcpFixedReadInputs(args, names, nonce, true))!;
  const cells = await Promise.all(tools.map(async tool => ({
    app, tool, scopes: "context:read", proof: (await mcpFixedReadProof(nonce, app, tool, {}))!,
  })));
  return { cells, names, inputs };
}

it("admits only a labelled, conditional permutation of the complete reviewed set", async () => {
  const outcomes = [];
  for (const width of [2, 3]) {
    const { cells, inputs } = await scope(width);
    const choices = [null, ...cells];
    const states = [];
    for (let length = 1; length <= 3; length++) {
      let signature = "";
      for (let code = 0; code < choices.length ** length; code++) {
        const selected = Array.from({ length }, (_, i) => choices[Math.floor(code / choices.length ** i) % choices.length]!);
        for (const requireAll of [undefined, true] as const) {
          const r = readSlots(org, 42, inputs, current, 40, selected, requireAll);
          const valid = !!requireAll && selected.length === width && cells.every(c => selected.includes(c));
          expect(r.mask).toBe(valid ? 2 ** width - 1 : 0);
          expect(r.reads).toHaveLength(valid ? width : 0);
          expect(r.checks).toHaveLength(valid ? 1 : 0);
          if (valid) {
            expect(r.reads.map(row => row.detail.tool)).toEqual(selected.map(cell => cell!.tool));
            expect(r.reads.every(row => row.detail.issueTogether)).toBe(true);
            expect(() => r.accepted(r.reads.slice(1))).toThrow();
            expect(r.accepted([...r.reads].reverse()).size).toBe(width);
          }
          signature += r.reads.length ? "1" : "0";
        }
      }
      states.push(signature);
    }
    outcomes.push({ width, states });
  }
  if (process.env.MCP_EVIDENCE) console.log("MCP_REQUIRED_GROUP " + JSON.stringify(outcomes));
});

it("projects current availability without listing the remainder and preserves every nested restriction", async () => {
  const observations = [];
  for (const width of [2, 3]) {
    const { names, inputs } = await scope(width);
    const fixedReadPosition = (name: string) => names.indexOf(name);
    const auth = { fixedInputs: inputs, fixedReadPosition, perToolKey: undefined, perToolRun: undefined, readGrantLimit: undefined };
    const key = { ...auth, readGrantLimit: width, perToolKey: true as const, consentTickets: false };
    const oauth = { ...auth, consentTickets: true };
    const agent = { ...auth, perToolRun: true as const, consentTickets: false };
    expect(() => readBudget(key, names)).toThrow();
    expect(() => readBudget({ ...key, perToolKey: undefined }, names, { kind: "key", usage: { used: 0, mask: null } })).toThrow();
    let signature = "";
    for (let mask = 0; mask < 2 ** width; mask++) {
      const used = names.map((_, i) => i).filter(i => mask & 1 << i);
      const ledgers: ReadLedger[] = [
        { kind: "key", usage: { mask, used: used.length } },
        { kind: "oauth", slots: JSON.stringify(used) }, { kind: "agent", mask },
      ];
      for (let visible = 0; visible < 2 ** width; visible++) {
        const subset = names.filter((_, i) => visible & 1 << i).reverse();
        const spent = subset.filter(n => used.includes(fixedReadPosition(n)));
        const complete = subset.length === width;
        for (const [i, access] of [key, oauth, agent].entries()) {
          const current = readBudget(access, subset, ledgers[i]);
          expect(current).toEqual({ mode: "per_tool", spent, requiredGroup: complete ? width : "incomplete" });
          const fits = mcpReadBudgetFits(current, subset.length);
          expect(fits).toBe(complete && !mask);
          signature += fits ? "1" : "0";
          for (let inner = visible;; inner = (inner - 1) & visible) {
            const pick = names.filter((_, j) => inner & 1 << j);
            expect(projectMcpReadBudget(current, pick)).toEqual(readBudget(access, pick, ledgers[i]));
            if (!inner) break;
          }
        }
      }
    }
    observations.push({ width, signature });
  }
  if (process.env.MCP_EVIDENCE) console.log("MCP_REQUIRED_VIEWS " + JSON.stringify(observations));
});

it("rejects illegal widths, incomplete projections presented as sufficient and malformed group rules", async () => {
  const { cells, inputs, names } = await scope(3);
  for (const issueTogether of [null, false, 1, "yes"]) {
    expect(McpFixedReadInputs.safeParse({ ...inputs, issueTogether }).success).toBe(false);
  }
  const reads = cells.map(({ proof }, i) => ({
    name: names[i], state: "listed", effect: "read", ifReadMatches: proof.digest,
    details: { areas: [], output: "untrusted", requiredScopes: ["context:read"], principals: ["person"],
      returnsCredential: false, inputSchema: { type: "object", additionalProperties: false } },
  }));
  for (const requiredGroup of [1, 2, 3, 4, "incomplete", null]) {
    const budget = { mode: "per_tool", spent: [], requiredGroup };
    const check = { readCheck: 3, complete: true, reads, budget };
    expect(McpReadBudgetCheck.safeParse({ ...check, fits: true }).success).toBe(requiredGroup === 3);
    expect(McpReadBudgetCheck.safeParse({ ...check, fits: false }).success).toBe(false);
    expect(McpReadBudgetCheck.safeParse({ ...check, fits: false, groupUnavailable: true }).success).toBe(requiredGroup === 3);
    expect(McpReadBudgetCheck.safeParse({ ...check, fits: true, groupUnavailable: true }).success).toBe(false);
    expect(McpReadBudgetCheck.safeParse({ ...check, fits: true, groupUnavailable: false }).success).toBe(false);
  }
  for (const budget of [{ mode: "shared", available: 0 }, { mode: "per_tool", spent: names },
    { mode: "no_ticket_limit" }]) expect(McpReadBudgetCheck.safeParse({
      readCheck: 3, complete: true, reads, budget, fits: false, groupUnavailable: true,
    }).success).toBe(false);
});
