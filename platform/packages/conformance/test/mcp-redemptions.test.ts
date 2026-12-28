import { describe, expect, it } from "vitest";
import { verifyMcpReadRedemptions } from "../src/index.js";
import type { McpRedemptionFixture } from "../src/mcp-redemptions.js";

function open(primary = new Set<string>(), bounds = true) {
  return {
    async redeem(ticket: string, expires: number) {
      const now = Math.floor(Date.now() / 1000);
      if ((bounds && (expires <= now || expires > now + 65)) || primary.has(ticket)) return false;
      primary.add(ticket);
      return true;
    },
  };
}

describe("the product owner read redemption rehearsal", () => {
  it("identifies a single shared state and keeps the operator review separate", async () => {
    const primary = new Set<string>();
    const result = await verifyMcpReadRedemptions({ open: () => open(primary) });
    expect(result).toEqual({ ok: true, approved: false, format: "admetos.mcp-read-redemptions/v1",
      contenders: 32, unique: 34, repeats: 65 });
    expect(primary.size).toBe(34);
  });

  it("holds private copies, missing deadlines, lost state and non-atomic drivers", async () => {
    const primary = new Set<string>();
    const cases: [string, McpRedemptionFixture["open"]][] = [
      ["handles", () => { throw Error("secret driver"); }],
      ["deadline", () => open(primary, false)],
      ["race", () => open()],
      ["race", () => ({ redeem: async () => false })],
      ["race", () => ({ redeem: async (key, time) => {
        const absent = !primary.has(key);
        await Promise.resolve();
        return !absent ? false : time > Date.now() / 1000 && time < Date.now() / 1000 + 65;
      } })],
      ["fresh-handle", i => open(i < 32 ? primary : new Set<string>())],
    ];
    for (const [stage, open] of cases) {
      const result = await verifyMcpReadRedemptions({ open });
      expect(result).toEqual({ format: "admetos.mcp-read-redemptions/v1", ok: false, approved: false, stage });
    }
  });
});
