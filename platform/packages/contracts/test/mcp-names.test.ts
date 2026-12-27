import { describe, expect, it } from "vitest";
import { CLIENT_TOOL_NAME, federatedToolName, nativeMcpName, resolveMcpName } from "../src/mcp.js";

describe("native MCP transport names", () => {
  it("uses a disjoint namespace, leaves portable names alone and rejects noncanonical aliases", () => {
    expect(nativeMcpName("stored", "memory.save")).toBe("D_stored_memory_save");
    expect(nativeMcpName("stored", "memory_save")).toBe("stored_memory_save");
    expect(nativeMcpName("stored", "memory-save")).toBe("stored_memory-save");
    expect(nativeMcpName("ab-cd", ".-u_-")).toBe("D_ab-cd__--u-u--");
    expect(resolveMcpName("stored_memory.save")).toEqual({ appId: "stored", tool: "memory.save" });
    for (const name of [
      "D_", "D_aa", "D_aa_", "D_aa_read", "D_aa_x-urr", "D_aa_foo-bar_baz", "D_aa_x_bad-",
      "D_-aa_a_b", "D_z_a_b", "D_aB_a_b", "D_aa_a.b", "D_aa_" + "_".repeat(60),
    ]) expect(resolveMcpName(name), name).toBeUndefined();
    expect(nativeMcpName("aa", ".".repeat(59))).toHaveLength(64);
    expect(nativeMcpName("aa", ".".repeat(60))).toBeUndefined();
    expect(nativeMcpName("aa", ".".repeat(58) + "_")).toBeUndefined();
    expect(nativeMcpName("aa", "r".repeat(61))).toHaveLength(64);
    expect(nativeMcpName("aa", "r".repeat(62))).toBeUndefined();
  });

  it("has no collisions or identity drift over all strings up to six characters in the escape alphabet", () => {
    const seen = new Set<string>();
    function visit(prefix: string) {
      for (const c of [".", "_", "-", "u", "a"]) {
        const tool = prefix + c;
        const name = nativeMcpName("my-app", tool)!;
        const split = resolveMcpName(name);
        if (!CLIENT_TOOL_NAME.test(name) || seen.has(name) || split?.appId !== "my-app" || split.tool !== tool ||
            (name === federatedToolName("my-app", tool)) !== !tool.includes(".")) throw new Error(tool + " did not round trip");
        seen.add(name);
        if (tool.length < 6) visit(tool);
      }
    }
    visit("");
    expect(seen.size).toBe(19_530);
  });
});
