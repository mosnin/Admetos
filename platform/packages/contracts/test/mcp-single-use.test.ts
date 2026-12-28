import { expect, it } from "vitest";
import { McpExchangePermit, McpPermit, mcpIssuedPermit } from "../src/index.js";

const h = "sha256:" + "b".repeat(64);
const base = { v: 1, destination: h, authority: h } as const;
const list = { ...base, purpose: "list" } as const;
const read = { ...base, purpose: "call", request: h, effect: "read", tool: "find" } as const;
const write = { ...read, effect: "write" } as const;
const status = { ...write, purpose: "status" } as const;

it("only Accounts adds one-use enforcement after the debit and only on a read", () => {
  const marked = { ...read, singleUse: true };
  expect(mcpIssuedPermit(read, true)).toEqual(marked);
  expect(mcpIssuedPermit(read)).toEqual(read);
  expect(mcpIssuedPermit({ ...list, onlyReads: ["find"] }, true)).toEqual(list);
  expect(McpPermit.parse(marked)).toEqual(marked);
  for (const request of [list, read, write, status]) {
    expect(McpExchangePermit.safeParse(request).success).toBe(true);
    for (const flag of [true, false, null, 1, "true", {}, []]) {
      const candidate = { ...request, singleUse: flag };
      expect(McpExchangePermit.safeParse(candidate).success).toBe(false);
      expect(McpPermit.safeParse(candidate).success).toBe(request === read && flag === true);
    }
  }
  expect(() => mcpIssuedPermit(write, true)).toThrow();
  expect(() => mcpIssuedPermit(status, true)).toThrow();
});
