import { describe, it, expect } from "vitest";
import { filesCalculation } from "../worker/files-calculation";
import {
  engineInput,
  initial,
  address,
  emptySheet,
  imported,
  parseBook,
  pivot,
  issues,
  series,
  validFormula,
  type View,
} from "../src/pages/files/workbook/model";
describe("Files workbook", () => {
  it("refuses unsupported fields, malformed cell maps and nonportable XML text", () => {
    const sheet = emptySheet();
    const read = (fields: Record<string, unknown>) => parseBook({ version: 1, tabs: [{ ...sheet, ...fields }] });
    const cell = { input: "Sample" };
    expect(read({ cells: { "0": cell } }).tabs[0]?.cells["0"]).toEqual(cell);
    for (const cells of [
      [],
      null,
      { "00": cell },
      { "0": { input: "a\u0000b" } },
      { "0": { ...cell, ink: "red" } },
      { "0": { input: "\ud800" } },
      JSON.parse('{"__proto__":{"input":"Bad"}}'),
      { constructor: cell },
      { "0": { ...cell, constructor: 1 } },
    ]) {
      expect(() => read({ cells })).toThrow();
    }
    expect(() => read({ toString: 1 })).toThrow();
    expect(() => read({ rows: 1.5 })).toThrow();
    expect(() => read({ columns: Number.NaN })).toThrow();
  });
  it("keeps imported and pasted spreadsheet prefixes literal and preserves leading zeroes", () => {
    const book = imported([
      {
        name: "Addresses",
        rows: [
          ["ZIP", "Title", "Count"],
          ["00100", "=ANYTHING(5)", "12"],
        ],
      },
    ]);
    const tab = book.tabs[0]!;
    expect(tab.cells[address(1, 0)]?.input).toBe("'00100");
    expect(tab.cells[address(1, 1)]?.input).toBe("'=ANYTHING(5)");
    expect(tab.cells[address(1, 2)]?.input).toBe("12");
    expect(() => imported([{ name: "partial", rows: [], truncated: true }])).toThrow();
  });
  it("restores invalid drafts without evaluating them and escapes accidental operators", () => {
    const data = emptySheet();
    data.cells["0"] = { input: "=SUM(" };
    const draft = initial({ kind: "blank" }, JSON.stringify({ version: 1, tabs: [data] }));
    expect(draft.tabs[0]!.cells["0"]!.input).toBe("=SUM(");
    expect(() => parseBook(draft)).toThrow();
    for (const prefix of ["  =", "+", "@", "-"]) expect(engineInput(prefix + "AB")).toBe("'" + prefix + "AB");
    for (const safe of ["-20", "=C2*C3", "'=4+5"]) expect(engineInput(safe)).toBe(safe);
  });
  it("bounds formulas, participants and generated ranges before evaluation", () => {
    for (const f of ["=SUM(B2:B9)", '=IF(B3>2,"large","small")', "=ROUND(Data!$A$3*$B$2,2)", "=1+1", '=COUNTIFS(A2:A4,"x")'])
      expect(validFormula(f, ["Data"]), f).toBe(true);
    for (const f of [
      '=WEBSERVICE("https://example.org")',
      '=HYPERLINK("https://example.org")',
      "=Other!B2",
      "=data.txt!B2",
      "=SUM(B2:B2001)",
      '=EVALUATE("1")',
      "=A1[link]",
      "=A2|cmd",
      "=SUM(",
    ])
      expect(validFormula(f, ["Data"]), f).toBe(false);
    const tab = emptySheet();
    expect(() => parseBook({ version: 1, tabs: [tab, tab] })).toThrow();
    expect(() => parseBook({ version: 1, tabs: [{ ...tab, cells: { "100000": { input: "outside" } } }] })).toThrow();
  });
  it("groups repeated values and exposes invalid cells", () => {
    const book = imported([
      {
        name: "Data",
        rows: [
          ["Area", "Items"],
          ["West", "22"],
          ["North", "3.5"],
          ["West", "4"],
        ],
      },
    ]);
    const source = book.tabs[0]!;
    const view: View = [
      {
        64: { text: "West" },
        65: { text: "22", amount: 22 },
        128: { text: "North" },
        129: { text: "3.5", amount: 3.5 },
        192: { text: "West" },
        193: { text: "4", amount: 4 },
      },
    ];
    source.rules.push({ column: 1, kind: "whole", choices: [] });
    expect(issues(book, view)).toMatchObject([{ tab: 0, r: 2, c: 1 }]);
    const summary = pivot(book, 0, view[0]!, { group: 0, values: 1, name: "Totals", measure: "sum" });
    expect(summary.tabs[1]!.cells[address(2, 0)]?.input).toBe("'West");
    expect(summary.tabs[1]!.cells[address(2, 1)]?.input).toContain("=SUMIFS(Data!$B$2:$B$4,Data!$A$2:$A$4,$A3)");
    expect(series(source, view[0]!, { kind: "column", labels: 0, values: 1, title: "Items" })).toHaveLength(3);
  });
  it("scopes WebAssembly permission to one immutable asset and forwards no session or path data", async () => {
    const base = "https://app.admetos.org/api/drive/calculation/";
    const seen: Request[] = [];
    const assets = {
      fetch: async (r: Request) => {
        seen.push(r);
        return new Response("", { headers: { "content-type": "text/javascript" } });
      },
    };
    const fetch = (path: string) => filesCalculation(new Request(base + path, { headers: { cookie: "s" } }), assets as never);
    for (const s of ["general-A732e681.js", "calculate.worker-a.js", "calculate.worker-AAA11111.js?foo", "calculate.worker-.md"])
      expect((await fetch(s)).status).toEqual(404);
    const r = await fetch("calculate.worker-ZKszA9An.js");
    expect(r.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers.has("cookie")).toBe(false);
    expect(seen[0]!.url).toBe("https://app.admetos.org/assets/calculate.worker-ZKszA9An.js");
    expect(r.headers.get("content-security-policy")).toContain("script-src 'wasm-unsafe-eval'");
  });
});
