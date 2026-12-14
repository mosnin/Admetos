import { describe, expect, it } from "vitest";
import { internalTerms } from "../src/benchmark.ts";

describe("internal terms", () => {
  it("finds listed words as whole words only", () => {
    expect(internalTerms("Webhook failed")).toEqual(["webhook"]);
    expect(internalTerms("Queryable notes")).toEqual([]);
    expect(internalTerms("Shared with Ben")).toEqual([]);
  });

  it("finds identifiers and protocol shapes", () => {
    expect(internalTerms("Record urn:admetos:drive:file:fl_1")).toEqual(expect.arrayContaining(["urn:admetos:"]));
    expect(internalTerms("usr_ben can edit")).toEqual(["usr_ben"]);
    expect(internalTerms("[object Object]")).toEqual(["[object Object]"]);
  });
});
