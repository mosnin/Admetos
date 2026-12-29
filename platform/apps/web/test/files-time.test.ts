import { describe, expect, it } from "vitest";
import { possibleInstants, preciseTime, wallClock } from "../src/pages/files/local-time";

describe("Selecting an exact file recovery time", () => {
  it("round trips milliseconds and HTML datetime-local normalization", () => {
    const minute = "2024-02-29T18:44";
    for (const [suffix, full] of [
      ["", ":00.000"],
      [":13", ":13.000"],
      [":01.9", ":01.900"],
      [":01.97", ":01.970"],
      [":47.008", ":47.008"],
    ] as const) {
      const instants = possibleInstants(minute + suffix);
      expect(instants.length).toBeGreaterThan(0);
      for (const at of instants) {
        expect(wallClock(at)).toEqual(minute + full);
        expect(preciseTime(at)).toContain(full.slice(-3));
      }
    }
  });
  it("rejects impossible dates, malformed precision and explicit offsets", () => {
    for (const value of [
      "",
      "0000-10-01T00:00",
      "2023-02-29T18:45",
      "2024-02-29T24:00",
      "2024-02-29T18:44:60",
      "2024-02-29T18:44:10.",
      "2024-02-29T18:44:10.1234",
      "2024-02-29T18:44.33",
      "2024-02-29T18:44:10.123Z",
      "2024-02-29T18:44-04:00",
    ]) {
      expect(possibleInstants(value)).toEqual([]);
    }
  });
});
