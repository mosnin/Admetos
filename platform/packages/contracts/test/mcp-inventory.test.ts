import { expect, it } from "vitest";
import {
  MCP_INVENTORY_REPLY_BYTES, McpInventoryRequest, inventoryPosition, isMcpInventoryPage, type McpInventoryPage,
} from "../src/mcp-inventory.js";

const position = (id: string, ch = "a") => "ti1." + ch.repeat(64) + "." + id;

it("accepts only canonical positions and a closed request", () => {
  const cursor = position("timesheets");
  expect(inventoryPosition(cursor)).toEqual({ scope: "a".repeat(64), after: "timesheets" });
  expect(McpInventoryRequest.parse({})).toEqual({});
  expect(McpInventoryRequest.parse({ cursor, effect: "read" })).toEqual({ cursor, effect: "read" });
  for (const pos of [null, 2, true, "", "ti1.", position("a"), position("-notes"), position("notes_1"),
    position("admetos"), position("notes","A"), position("notes","g"), position("a".repeat(41)), cursor + "\n",
    " " + cursor, cursor + ".", cursor.replace("ti1.", "ti2.")]) {
    expect(inventoryPosition(pos)).toBeUndefined();
    expect(McpInventoryRequest.safeParse({ cursor: pos }).success).toBe(false);
  }
  for (const extra of [{ effect: "all" }, { effect: null }, { includeSchemas: false }, { rankWindows: 1 },
    { app: "notes" }, { query: "" }, { reads: [] }, { limit: 1 }]) expect(McpInventoryRequest.safeParse(extra).success).toBe(false);
});

it("recognizes one ordered sparse projection with mandatory cursor and output fields", () => {
  const valid: McpInventoryPage = {
    version: 1, effect: null, count: 3, cursor: position("alpha"), next: position("zettel"),
    entries: [["beta", [["list.events", "read"], ["post_event", "write"]]], ["zettel", [["x", "external"]]]],
  };
  expect(isMcpInventoryPage(valid)).toBe(true);
  expect(isMcpInventoryPage({ ...valid, entries: [], count: 0 })).toBe(true);
  expect(isMcpInventoryPage({ ...valid, cursor: null, next: null })).toBe(true);
  for (const key of Object.keys(valid)) {
    expect(isMcpInventoryPage(Object.fromEntries(Object.entries(valid).filter(([k]) => k !== key)))).toBe(false);
  }
  for (const override of [
    { entries: "text" }, { entries: null }, { entries: [], count: 1 }, { cursor: "bad" }, { next: "bad" },
    { next: position("zz", "b") }, { next: position("gamma") }, { cursor: position("beta") }, { cursor: position("gamma") },
    { cursor: position("zz"), count: 0, entries: [] }, { cursor: valid.next, count: 0, entries: [] },
    { extra: null }, { version: 2 }, { count: 2 }, { count: "3" }, { effect: "read" }, { effect: "manage" },
    { entries: [...valid.entries].reverse() }, { entries: [valid.entries[0], valid.entries[0]], count: 4 },
  ]) expect(isMcpInventoryPage({ ...valid, ...override })).toBe(false);
  for (const entry of [
    [], ["beta"], {}, null, ["beta", []], ["beta", ["a", "read"]], ["beta", [["x", "read"], ["x", "write"]]],
    ["beta", [["z", "read"], ["a", "read"]]], ["beta", [["bad tool", "read"]]], ["beta", [["x", "read", false]]],
    ["beta", [["x", "read"]], "extra"], ["beta", [["x", "secret"]]], ["admetos", [["search", "read"]]],
    ["bad_id", [["x", "read"]]], ["beta", [[24, "read"]]],
  ]) {
    for (const count of [0, 1, 2]) expect(isMcpInventoryPage({ ...valid, cursor: null, entries: [entry], count })).toBe(false);
  }
});

it("bounds the widest supported issuer reply even at maximum spelling lengths", () => {
  const rows = Array.from({ length: 501 }, (_, i) => ["t".repeat(125) + String(i).padStart(3, "0"), "destructive"]);
  const entries = Array.from({ length: 25 }, (_, i) =>
    ["a".repeat(38) + String(i).padStart(2, "0"), rows.slice(0, 500)]);
  const full = { version: 1, effect: "destructive", cursor: null, next: null, count: 12_000, entries: entries.slice(0, 24) };
  expect(isMcpInventoryPage(full)).toBe(true);
  expect(JSON.stringify(full).length + 4096).toBeLessThan(MCP_INVENTORY_REPLY_BYTES);
  expect(isMcpInventoryPage({ ...full, entries, count: 12_500 })).toBe(false);
  expect(isMcpInventoryPage({ ...full, entries: [["beta", rows]], count: 501 })).toBe(false);
});
