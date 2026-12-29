import { describe, it, expect } from "vitest";
import type { SourcePassage, CitedFile } from "@admetos/contracts";
import { valuesIn, sharedQuotes } from "../src/pages/files/compare-quotes";

const source = (id: string, passages: SourcePassage[]): CitedFile => ({
  id,
  version: "ver_" + id,
  name: id,
  number: 1,
  kind: "text",
  partial: false,
  passages,
});
describe("comparing cited excerpts", () => {
  it("links literal dates and amounts without converting currencies, rounding or exposing detector guesses", () => {
    const a = { quote: "The June 12, 2027 build will cost $2,387.24. Hold 9.5% for tax.", line: 3 };
    const b = { quote: "Launch on 18 Sep 2027 with CHF 2’000 or 2 500,00 EUR.", line: 5 };
    const c = { quote: "On 2027-09-14 report −£8 and €2.100,30 with a 9.5% reduction.", line: 6 };
    const d = { quote: "By 2027-88-66 the sites may change. Refs ID12345 and 52.7.", line: 8 };
    const detected = { quote: "€1000 on April 7", detection: { score: 75, label: "bottle", position: "near left edge" } };
    const list = valuesIn([a, b, c, d, detected]);
    expect([...list.dates.keys()]).toEqual(["June 12, 2027", "18 Sep 2027", "2027-09-14"]);
    expect([...list.amounts.keys()]).toEqual(["$2,387.24", "9.5%", "CHF 2’000", "2 500,00 EUR", "−£8", "€2.100,30"]);
    expect(list.amounts.get("9.5%")).toBe(a);
    expect(list.dates.get("18 Sep 2027")).toBe(b);
  });
  it("requires distinct files and exactly matching wording", () => {
    const quote = { quote: "Bayside. $210.00" },
      other = { quote: "Bayside. $210" },
      near = { quote: "bayside. $210.00" };
    const grouped = sharedQuotes([source("north", [quote, quote, other, other]), source("south", [quote, near]), source("west", [quote])]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]?.[0]).toBe(quote.quote);
    expect([...grouped[0]![1].keys()]).toEqual(["north", "south", "west"]);
  });
});
