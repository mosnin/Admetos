import { describe, it, expect } from "vitest";
import { searchHints, visibleQuery } from "../src/pages/files/search-box";
import { parseSearch, searchText } from "../src/lib/files-search";
const members = [
  { id: "inv_21", name: "George", email: "george@example.test" },
  { id: "usr_51a", name: "Lee", email: "l@example.test" },
];
describe("Files refinements", () => {
  it("suggests a recognized type or a real member and replaces just the targeted filter", () => {
    expect(searchHints("Plan type:she", [], [])).toEqual([
      { name: "Spreadsheets", kind: "type", action: "File type", next: "Plan type:sheet" },
    ]);
    expect(searchHints("Plan ge", [], members)).toEqual([]);
    expect(searchHints("Plan type:document", ["within:fld_1234567890123456"], members)).toEqual([]);
    expect(searchHints('Plan "le', [], members)).toEqual([]);
    expect(searchHints("Plan by:me from:le", [], members)[0]?.next).toBe("Plan from:usr_51a");
    expect(searchHints("Plan type:pdf to:le", ["from:usr_y"], members)[0]?.next).toBe("Plan type:pdf from:usr_y to:usr_51a");
    expect(searchHints("Plan sharedby:le", ["from:usr_y", "to:usr_x", "via:folder"], members)).toEqual([
      { kind: "person", name: "Lee", action: "Shared by", next: "Plan from:usr_y to:usr_x sharedby:usr_51a via:folder" },
    ]);
    expect(parseSearch("via:memo sharedby:guest")).toEqual({ query: "via:memo sharedby:guest" });
  });
  it("keeps phrases and literals with filters round-trippable, including a label containing spaces", () => {
    const filters = {
      label: "lbl_1234567890123456",
      value: "Ready to review",
      creator: "usr_51a",
      recipient: "usr_51a",
      via: "either" as const,
      sharedBy: "usr_52",
      modifiedDays: 7,
      product: "drive",
      exclude: ["trial"],
    };
    const query = '"type:pdf final"';
    const raw = searchText(query, filters);
    expect(parseSearch(raw, true)).toEqual({ query, filters });
    const { hidden, display } = visibleQuery(raw);
    expect(display).not.toMatch(/lbl_|usr_51a/);
    expect(parseSearch([display, ...hidden].join(" "), true)).toEqual({ query, filters });
    expect(parseSearch('"by:me" ext:csv', true)).toEqual({ query: '"by:me"', filters: { extension: "csv" } });
  });
});
