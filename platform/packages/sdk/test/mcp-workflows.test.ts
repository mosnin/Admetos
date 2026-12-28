import { describe, expect, it } from "vitest";
import { ACCEPT_CREDENTIAL_META, mcpDigest, mcpReadProjection, type McpSearchDetails } from "@admetos/contracts";
import { createGatewayClient } from "../src/mcp-client.js";

const server = "https://mcp.example.org/demo";
const guide = "sha256:" + "1".repeat(64);
const details: McpSearchDetails = {
  inputSchema: { type: "object", properties: { query: { type: "string" } } },
  outputSchema: { type: "object" }, requiredScopes: ["context:read"], principals: ["person", "agent"],
  areas: [], output: "untrusted", returnsCredential: false,
};
const audiences = ["admin", "agent", "member", "owner"];
const scopes = ["context:read"];
const names = ["notes_get", "plans_list"];
const inputs = () => ({ signal: AbortSignal.timeout(5000), token: "connection" });

async function task(provider = false) {
  const fields = {
    format: "admetos.read-workflow/v1", id: "comparison", title: "Compare records", question: "Which titles agree?",
    compare: "Check titles independently.", caution: "Keep titles private.", audiences, readList: true,
    products: ["notes", "plans"].map(app => ({ app, release: guide, guide, scopes })),
    steps: await Promise.all(names.map(async (name, i) => {
      const providerInput = provider && i === 1;
      return { name, use: "Check the record.", providerInput, projection: await mcpReadProjection(name, details, providerInput),
        audiences, scopes, output: details.output, areas: details.areas };
    })),
  };
  const reviewId = await mcpDigest(fields);
  return { workflow: { ...fields, reviewId }, approved: { server, reviewId } };
}

function fixture() {
  const sent: string[] = [];
  const response: unknown[] = names.map(name => ({ name, effect: "read", state: "listed", details }));
  const options = { url: server, client: { name: "host", version: "1" }, acceptCredentials: true };
  const client = createGatewayClient({ ...options, fetch: async (url, init) => {
    expect(url).toBe(server);
    const body = String(init?.body);
    const { id, params } = JSON.parse(body);
    expect(params.name).toBe("admetos_search");
    expect(params.arguments).toEqual({ reads: names });
    expect(params._meta[ACCEPT_CREDENTIAL_META]).toBe(false);
    sent.push(body);
    return Response.json({ jsonrpc: "2.0", id, result: {
      resultType: "complete", content: [],
      structuredContent: { readCheck: 1, complete: response.every(t => (t as { state: string }).state === "listed"), reads: response },
    } });
  } });
  return { client, sent, response };
}

describe("host-reviewed comparisons", () => {
  it("binds the server, pin, projection and text before sending names", async () => {
    const { workflow, approved } = await task();
    const { client, sent } = fixture();
    for (const v of [undefined, null, {}, { ...workflow, title: "Different title" }, { ...workflow, short: true },
      { ...workflow, steps: workflow.steps.slice().reverse() }, { ...workflow, products: workflow.products.slice().reverse() },
      { ...workflow, steps: workflow.steps.map(t => ({ ...t, providerInput: true })) },
      { ...workflow, steps: workflow.steps.map(t => ({ ...t, projection: guide })) },
      { ...workflow, products: workflow.products.map(p => ({ ...p, release: "sha256:" + "2".repeat(64) })) }]) {
      await expect(client.checkWorkflow({ ...inputs(), approved, workflow: v })).rejects.toThrow(TypeError);
    }
    for (const pin of [{ ...approved, server: server + "/all" }, { ...approved, reviewId: guide }, { ...approved, more: true }]) {
      await expect(client.checkWorkflow({ ...inputs(), approved: pin, workflow })).rejects.toThrow(TypeError);
    }
    expect(sent).toHaveLength(0);
    const checked = client.checkWorkflow({ ...inputs(), approved, workflow });
    workflow.steps.reverse();
    approved.reviewId = guide;
    expect((await checked).state).toBe("matches");
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/Compare records|Check the record|sha256:|demo|context:read/);
  });

  it("requires provider input review even when unchanged and still blocks policy or output drift", async () => {
    for (const provider of [false, true]) {
      const { client, response, sent } = fixture();
      const selection = await task(provider);
      const changes = [
        {}, { principals: ["agent", "person"] },
        { inputSchema: { type: "object", title: "Live input" } },
        { outputSchema: { type: "object", title: "Live output" } },
        { requiredScopes: ["context:read", "drive:read"] }, { principals: ["person"] }, { personRoles: ["admin"] },
        { areas: ["billing"] }, { output: "trusted" },
      ];
      for (const [i, patch] of changes.entries()) {
        response[1] = { name: names[1], effect: "read", state: "listed", details: { ...details, ...patch } };
        const result = await client.checkWorkflow({ ...inputs(), ...selection });
        const state = i <= 1 || i === 2 && provider ? (provider ? "review_input" : "matches") : "blocked";
        expect(result.state).toBe(state);
        if (state === "blocked") expect(result.reads[1]).toEqual({ name: names[1], state: "changed" });
        else expect(result.reads[1]).toMatchObject({ state, details: patch });
      }
      expect(sent).toHaveLength(changes.length);
    }
  });

  it("blocks omissions and interrupted checks without trying other methods", async () => {
    const { client, response, sent } = fixture();
    const selection = await task(true);
    for (const step of [{ state: "unavailable" }, { state: "schema_omitted", effect: "read" }]) {
      response[0] = { name: names[0], ...step };
      const result = await client.checkWorkflow({ ...inputs(), ...selection });
      expect(result.state).toBe("blocked");
      expect(result.reads[0]).toEqual({ name: names[0], state: step.state });
      expect(result.reads[1]!.state).toBe("review_input");
    }
    const controller = new AbortController();
    const pending = client.checkWorkflow({ ...inputs(), signal: controller.signal, ...selection });
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(sent).toHaveLength(2);
  });
});
