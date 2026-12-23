import { describe, expect, it } from "vitest";
import { compensationFor, isIrreversibleEffect, RECEIPT_ID_HEADER, UNTRUSTED_OUTPUT_META } from "@admetos/contracts";
import { TOOLS, toolDeclarations } from "../src/tools.js";
import { ADA, ORG_A, world, type World } from "./harness.js";
import { CSV, getReview, POLICY } from "./review-kit.js";

/**
 * The review tools at /mcp (ADR 0078 decisions 7 and 8) and their policy
 * declarations, checked here the way the conformance suite's policy.*
 * checks read them, so a change that would fail them fails in this package
 * first.
 */

const RECEIPT = { [RECEIPT_ID_HEADER]: "rcp_0123456789" };
const callTool = (w: World, token: string, name: string, args: Record<string, unknown>, headers: Record<string, string> = RECEIPT) =>
  w.call("POST", "/mcp", token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, headers);
const REVIEW_TOOLS = ["review_list", "review_get", "review_import", "review_archive", "review_draft", "answers_search", "answer_propose", "review_submit"];

describe("policy declarations mirror the conformance checks", () => {
  const by = new Map(TOOLS.map((t) => [t.name, t]));

  it("every review tool is listed and declared", () => {
    for (const n of REVIEW_TOOLS) expect(by.get(n)?.declaration.name, n).toBe(n);
  });

  it("policy.irreversible-declared: destructive annotations are irreversible, open-world is never a read", () => {
    for (const t of TOOLS) {
      const d = t.declaration;
      if (isIrreversibleEffect(d.effect)) expect(d.irreversible, t.name).not.toBe(false);
      if (t.annotations.openWorldHint) expect(d.effect, t.name).not.toBe("read");
      if (t.annotations.destructiveHint && !t.annotations.readOnlyHint) expect(d.irreversible === true || isIrreversibleEffect(d.effect), t.name).toBe(true);
    }
    // Submitting sends answers to another company and cannot be called back: external, irreversible, no inverse.
    const submit = by.get("review_submit")!.declaration;
    expect(submit).toMatchObject({ effect: "external", irreversible: true, compensation: "none", cardinality: { records: 1, recipients: 1 } });
    expect(compensationFor(submit, (n) => by.has(n))).toBe("none");
  });

  it("policy.untrusted-output-declared: nothing open-world is trusted, and every tool answering with a counterparty's words is untrusted", () => {
    for (const t of TOOLS) if (t.annotations.openWorldHint) expect(t.declaration.output, t.name).not.toBe("trusted");
    for (const n of ["review_list", "review_get", "review_draft", "answer_propose"]) expect(by.get(n)!.declaration.output, n).toBe("untrusted");
  });

  it("policy.declarations-match-tools: facts, targets and call templates name arguments the tools take", () => {
    for (const t of TOOLS) {
      const d = t.declaration;
      const props = (t.inputSchema as { properties?: Record<string, { type?: string }> }).properties ?? {};
      if (d.target && "argument" in d.target) expect(Object.hasOwn(props, d.target.argument), `${t.name} target`).toBe(true);
      for (const f of d.facts ?? []) {
        expect(f.name, `${t.name} fact`).toMatch(/^[a-z][A-Za-z0-9]{0,39}$/);
        expect(Object.hasOwn(props, f.argument), `${t.name}.${f.name}`).toBe(true);
        const numeric = f.type === "count" || f.type === "amount";
        expect(numeric ? props[f.argument]!.type === "integer" : props[f.argument]!.type === "string", `${t.name}.${f.name} type`).toBe(true);
      }
      for (const tmpl of [d.compensation, d.observe]) {
        if (!tmpl || typeof tmpl !== "object") continue;
        const other = by.get(tmpl.tool);
        expect(other, `${t.name} -> ${tmpl.tool}`).toBeDefined();
        const theirs = (other!.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
        for (const p of Object.keys(tmpl.arguments)) expect(Object.hasOwn(theirs, p), `${t.name} -> ${tmpl.tool}.${p}`).toBe(true);
      }
    }
  });

  it("policy.compensation-round-trip: review_import's inverse is review_archive, observed through review_get", () => {
    const d = by.get("review_import")!.declaration;
    expect(compensationFor(d, (n) => by.has(n))).toBe("inverse");
    expect(d.observe).toMatchObject({ tool: "review_get" });
    expect(toolDeclarations().map((x) => x.name)).toEqual(TOOLS.map((t) => t.name));
  });
});

describe("the review tools at /mcp", () => {
  it("spending tools are a person's: an agent's import or draft is refused and charges nothing; a person imports through the gateway and the agent archives it", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A, data: CSV, mediaType: "text/csv" });
    const agent = await w.agentToken();
    for (const headers of [RECEIPT, {}]) {
      const refused = await callTool(w, agent, "review_import", { source: w.drive.urn(f), recipientDomain: "customer.example" }, headers);
      expect(refused.body.result.isError).toBe(true);
      expect(refused.body.result.structuredContent.error).toBe("forbidden");
    }
    expect(w.rows("SELECT count(*) AS n FROM reviews")[0].n).toBe(0);
    expect(w.wallet.charges.size).toBe(0);

    const person = await w.personToken(ADA, "admin");
    const imp = await callTool(w, person, "review_import", { source: w.drive.urn(f), recipientDomain: "customer.example", idempotencyKey: "gateway-import-1" }, RECEIPT);
    expect(imp.body.result.isError, JSON.stringify(imp.body)).toBeUndefined();
    const review = imp.body.result.structuredContent.review;
    expect(review.state).toBe("received");
    expect([...w.wallet.charges.values()][0]!.agentId).toBeNull();
    expect((await callTool(w, agent, "review_draft", { review: review.urn })).body.result.structuredContent.error).toBe("forbidden");
    const got = await callTool(w, agent, "review_get", { review: review.urn });
    // The counterparty's questions come back as data; the gateway labels them untrusted from the declaration.
    expect(got.body.result.structuredContent.items).toHaveLength(3);
    expect(got.body.result._meta?.[UNTRUSTED_OUTPUT_META]).toBeUndefined();
    const back = await callTool(w, agent, "review_archive", { review: review.urn });
    expect(back.body.result.isError).toBeUndefined();
    expect((await callTool(w, agent, "review_get", { review: review.urn })).body.result.structuredContent.review.state).toBe("archived");
  });

  it("review_submit refuses every agent, with or without a receipt, and nothing is logged", async () => {
    const w = await world();
    const f = w.drive.add({ org: ORG_A, data: CSV, mediaType: "text/csv" });
    const r = await w.call("POST", "/v1/reviews", await w.personToken(ADA, "admin"), { sourceDriveUrn: w.drive.urn(f), recipientDomain: "customer.example" });
    const review = r.body.review;
    for (const i of (await getReview(w, review.id)).items.filter((x) => x.applies)) {
      await w.call("POST", `/v1/reviews/${review.id}/items/${i.id}/approve`, await w.personToken(ADA, "admin"), { text: i.rowId === "enc" ? "Yes." : "Every 90 days.", citations: [POLICY] });
    }
    const args = { review: review.urn, recipientDomain: "customer.example", itemCount: 3 };
    for (const headers of [RECEIPT, {}]) {
      const s = await callTool(w, await w.agentToken(), "review_submit", args, headers);
      expect(s.body.result.isError).toBe(true);
    }
    expect(w.rows("SELECT * FROM disclosure_log")).toEqual([]);
    expect((await getReview(w, review.id)).review.state).toBe("approved");
  });

  it("answers_search offers only approved answers, ranked, and never another workspace's", async () => {
    const w = await world();
    const t = await w.personToken(ADA, "admin");
    const p = await w.call("POST", "/v1/answers", t, { question: "Is customer data encrypted at rest?", answerType: "yes_no", text: "Yes.", citations: [POLICY] });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const agent = await w.agentToken();
    expect((await callTool(w, agent, "answers_search", { query: "customer data encrypted at rest" })).body.result.structuredContent.answers).toEqual([]);
    expect((await w.call("POST", `/v1/answers/${p.body.answer.id}/approve`, t, {})).status).toBe(200);
    const found = (await callTool(w, agent, "answers_search", { query: "customer data encrypted at rest" })).body.result.structuredContent.answers;
    expect(found.map((a: { id: string }) => a.id)).toEqual([p.body.answer.id]);
    const other = await w.agentToken(undefined, "org_globex01");
    expect((await callTool(w, other, "answers_search", { query: "customer data encrypted at rest" })).body.result.structuredContent.answers).toEqual([]);
  });
});
