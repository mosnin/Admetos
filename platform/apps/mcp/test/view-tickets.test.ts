import { expect, it } from "vitest";
import { McpReadBudgetCheck, McpTicketPlanCheck } from "@admetos/contracts";
import { ticketStatus } from "../src/view-tickets.js";

const rows = Array.from({ length: 13 }, (_, n) => ({
  name: "notes_read" + n, state: "listed", effect: "read", ifReadMatches: "sha256:" + n.toString(16).padStart(64, "0"),
  details: {
    areas: [], output: "untrusted", inputSchema: { type: "object" },
    requiredScopes: ["context:read"], principals: ["person"], returnsCredential: false,
  },
}));

it("only projects coherent ticket decisions for every width, gap count and visible debit pattern", () => {
  const totals = [0, 0];
  const seen = new Set<string>();
  for (let width = 0; width <= rows.length; width++) for (let count = 0; count <= width; count++) {
    const reads = rows.slice(0, width).map((r, i) => i < count ? r : { name: r.name, state: "unavailable" });
    const listed = reads.slice(0, count).map(r => r.name);
    const complete = width === count;
    function check(extra: object, readCheck: 3 | 4, fits: boolean) {
      const decision = { readCheck, complete, fits, reads, ...extra };
      const label = ticketStatus(decision, listed, width);
      const contract = readCheck === 3 ? McpReadBudgetCheck : McpTicketPlanCheck;
      const valid = contract.safeParse(decision).success;
      if (valid !== !!label || (label && fits !== ["covered", "together", "unmetered"].includes(label)) ||
          (label && !complete && label !== "missing")) throw Error(JSON.stringify({ width, count, extra, readCheck, fits, valid, label }));
      if (label) seen.add(label);
      if (valid) totals[0]!++;
      else totals[1]!++;
    }
    for (const fits of [false, true]) {
      for (const mode of ["shared", "per_tool", "no_ticket_limit", "bad"]) check({ mode }, 4, fits);
      if (width > 7) continue;
      check({ budget: { mode: "no_ticket_limit" } }, 3, fits);
      for (let available = -1; available <= 7; available++) check({ budget: { mode: "shared", available } }, 3, fits);
      for (let mask = 0; mask < 1 << count; mask++) {
        const spent = listed.filter((_, i) => mask & (1 << i));
        for (const requiredGroup of [undefined, 2, 3, "incomplete"]) {
          const budget = { mode: "per_tool", spent, ...(requiredGroup && { requiredGroup }) };
          check({ budget }, 3, fits);
          check({ budget, groupUnavailable: true }, 3, fits);
        }
      }
    }
  }
  expect(seen).toEqual(new Set([
    "missing", "covered", "together", "unmetered", "short", "spent", "noRoute", "partialGroup", "cannotCover", "needsLimit",
  ]));
  // Version 3 has 458 consistent cases. For version 4 each of the 63
  // sizes × listing counts admits three modes with fits=false. The six
  // complete sizes also admit two modes with fits=true (189 + 12).
  expect(totals).toEqual([458 + 189 + 12, 8933]);
});
