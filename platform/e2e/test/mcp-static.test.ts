import { expect, it, vi } from "vitest";
import { listTools as cards } from "../../apps/cards/src/mcp.js";
import { listTools as drive } from "../../apps/drive/src/mcp.js";

// Switch only this isolated module's schema projection. Production never
// accepts a flag to change validation, policy or cache behavior.
const mode = vi.hoisted(() => ({ rebuild: false }));
vi.mock(import("@admetos/sdk/mcp"), async original => {
  const sdk = await original();
  const { z } = await import("zod");
  return {
    ...sdk,
    mcpInputSchema: (schema: Parameters<typeof sdk.mcpInputSchema>[0]) => mode.rebuild
      ? z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" })
      : sdk.mcpInputSchema(schema),
  };
});

for (const [app, listing] of [["drive", drive], ["cards", cards]] as const) {
  it("reuses only frozen inputs in " + app + " and preserves serialized product definitions", async () => {
    try {
      mode.rebuild = true;
      const reference = listing();
      const expected = JSON.stringify(reference);
      mode.rebuild = false;
      const a = listing();
      const b = listing();
      expect(JSON.stringify(a)).toBe(expected);
      expect(JSON.stringify(b)).toBe(expected);
      expect(a.tools).not.toBe(b.tools);
      for (const [i, t] of a.tools.entries()) {
        expect(t).not.toBe(b.tools[i]);
        expect(t.inputSchema).not.toBe(reference.tools[i]!.inputSchema);
        expect(t.inputSchema).toBe(b.tools[i]!.inputSchema);
        expect(Object.isFrozen(t.inputSchema)).toBe(true);
        expect(Object.isFrozen(t.inputSchema.properties)).toBe(true);
      }
      if (!process.env.MCP_BENCH) return;
      const samples = [[], []] as number[][];
      const batch = 50;
      let consumed = 0;
      for (let round = 0; round < 44; round++) {
        for (const i of round % 2 ? [1, 0] : [0, 1]) {
          mode.rebuild = i === 0;
          const start = performance.now();
          for (let j = 0; j < batch; j++) consumed += JSON.stringify(listing()).length;
          const perListing = (performance.now() - start) / batch;
          if (round >= 4) samples[i]!.push(perListing);
        }
      }
      expect(consumed).toBe(88 * batch * expected.length);
      const stats = samples.map(values => {
        values.sort((x, y) => x - y);
        return { p50: values[19], p95: values[37] };
      });
      const bytes = new TextEncoder().encode(expected);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const sha256 = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
      console.log("MCP_STATIC " + JSON.stringify({ app, definitions: a.tools.length, sha256,
        bytes: bytes.byteLength, rounds: 44, batch, stats }));
    } finally {
      mode.rebuild = false;
    }
  }, 60_000);
}
