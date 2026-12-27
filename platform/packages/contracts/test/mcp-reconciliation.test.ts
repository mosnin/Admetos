import { describe, expect, it } from "vitest";
import {
  MCP_STATELESS_VERSION, McpCommandEvidence, McpPermit, compareMcpCommands,
  mcpOperationId, mcpOperationReference, mcpOperationFromReference, mcpStatusPermit,
  type McpProduct,
} from "../src/index.js";

const actor = { id: "member", kind: "person" };
const org = "workspace";
const app = "notes";
const tool = "edit_note";
const key = "update-1";
const operation = await mcpOperationId(org, actor, app, tool, key);
const digest = "sha256:" + "a".repeat(64);
const other = "sha256:" + "b".repeat(64);

describe("product command observations", () => {
  it("scopes both the reference and storage identity to the verified actor and target", async () => {
    const ref = await mcpOperationReference(org, actor, app, tool, key);
    expect(await mcpOperationFromReference(org, actor, app, tool, ref)).toBe(operation);
    for (const ids of [
      ["another", actor, app, tool],
      [org, { ...actor, id: "another" }, app, tool],
      [org, { ...actor, kind: "agent" }, app, tool],
      [org, actor, "tasks", tool],
      [org, actor, app, "create_note"],
    ] as const) {
      const [workspace, caller, product, name] = ids;
      expect(await mcpOperationReference(workspace, caller, product, name, key)).not.toBe(ref);
      expect(await mcpOperationFromReference(workspace, caller, product, name, ref)).not.toBe(operation);
    }
    expect(await mcpOperationId(org, actor, app, tool, "update-2")).not.toBe(operation);
  });

  it("issues status requests only for reviewed, scope-aware stateless mutations", async () => {
    const product: McpProduct = { id: app, mcp: "https://notes.example/mcp", protocolVersion: MCP_STATELESS_VERSION,
      scopes: ["context:write"], tools: [{ name: tool, effect: "write", access: { scopes: ["context:write"], principals: ["person"] } }] };
    const params = { name: tool, reference: digest, _meta: {} };
    const permit = await mcpStatusPermit(product, params);
    expect(McpPermit.parse(permit)).toMatchObject({ purpose: "status", tool });
    expect(McpPermit.safeParse({ ...permit, effect: "read" }).success).toBe(false);
    await expect(mcpStatusPermit({ ...product, protocolVersion: undefined }, params)).rejects.toThrow();
    await expect(mcpStatusPermit({ ...product, tools: [] }, params)).rejects.toThrow();
    await expect(mcpStatusPermit({ ...product, tools: [{ name: tool, effect: "write" }] }, params)).rejects.toThrow();
    await expect(mcpStatusPermit({ ...product, tools: [{ ...product.tools[0]!, effect: "read" }] }, params)).rejects.toThrow();
    await expect(mcpStatusPermit(product, { ...params, reference: key })).rejects.toThrow();
    for (const row of [
      { state: "absent", operation, digest }, { state: "complete", operation },
      { state: "complete", operation, digest, result: "private" }, { state: "submitted", operation, digest: "bad" },
      { state: "retry", operation, digest }, { state: "absent", operation: "bad" },
    ]) expect(McpCommandEvidence.safeParse(row).success).toBe(false);
  });

  it("distinguishes incomplete, conflicting and lost replies and never recommends a retry", () => {
    const rows: McpCommandEvidence[] = [
      { state: "absent", operation }, { state: "submitted", operation, digest }, { state: "complete", operation, digest },
    ];
    // Rows are gateway states. Columns are product states plus no answer.
    const expected = [
      ["no_record", "one_record", "one_record", "unavailable"],
      ["one_record", "unresolved", "product_acknowledged", "unavailable"],
      ["one_record", "gateway_acknowledged", "acknowledged", "unavailable"],
    ];
    const observations: object[] = [];
    for (const [i, local] of rows.entries()) {
      for (const [j, remote] of [...rows, undefined].entries()) {
        const compare = (value: McpCommandEvidence | undefined, assessment: string, match: string) => {
          const result = compareMcpCommands(local, value);
          expect(result.assessment).toBe(assessment);
          expect(result.retrySafe).toBe(false);
          expect(JSON.stringify(result)).not.toContain("sha256:");
          observations.push({ gateway: local.state, product: value?.state ?? "unavailable", match, assessment, retry: result.retrySafe });
        };
        compare(remote, expected[i]![j]!, "same");
        if (remote) {
          compare({ ...remote, operation: other }, "unavailable", "different_operation");
          if (local.state !== "absent" && remote.state !== "absent") {
            compare({ ...remote, digest: other }, "conflict", "different_input");
          }
        }
      }
    }
    expect(observations).toHaveLength(25);
    if (process.env.MCP_EVIDENCE === "1") console.log("OBSERVATIONS " + JSON.stringify(observations));
  });
});
