import { describe, expect, it } from "vitest";
import { INDETERMINATE_META, IndeterminateCall, isIndeterminate } from "../src/index.js";

const call = { status: "indeterminate", tool: "scalar_send_email", effect: "external", argumentsHash: `sha256:${"a".repeat(64)}`, traceId: "4bf92f3577b34da6a3ce929d0e0e4736" };

describe("indeterminate calls (ADR 0038)", () => {
  it("parses a call whose outcome is unknown, and never one that was a read", () => {
    expect(IndeterminateCall.parse(call)).toEqual(call);
    expect(IndeterminateCall.safeParse({ ...call, effect: "read" }).success).toBe(false);
    expect(IndeterminateCall.safeParse({ ...call, status: "failed" }).success).toBe(false);
  });

  it("is recognised by its _meta flag alone", () => {
    expect(isIndeterminate({ isError: true, content: [], structuredContent: call, _meta: { [INDETERMINATE_META]: true } })).toBe(true);
    expect(isIndeterminate({ isError: true, content: [], structuredContent: call })).toBe(false);
    expect(isIndeterminate({ _meta: { [INDETERMINATE_META]: "true" } })).toBe(false);
    expect(isIndeterminate(null)).toBe(false);
  });
});
