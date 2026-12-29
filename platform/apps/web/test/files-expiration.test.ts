import { describe, it, expect } from "vitest";
import type { FileAccess } from "@admetos/contracts";
import { cap, remainingAccess, localMinute, possibleTimes } from "../src/pages/files/access-time";
const date = "2030-06-01T00:00:03.298Z";
const report: FileAccess = {
  role: "editor",
  manager: false,
  without: { share: "commenter" },
  sources: [
    { via: "direct", role: "editor", grant: "share", expiresAt: date },
    { via: "folder", role: "commenter", expiresAt: "2030-05-31T23:59:59.999Z" },
    { via: "folder", role: "viewer", expiresAt: "2030-06-12T00:00:00Z" },
  ],
};
describe("Grant reviews", () => {
  it("uses the intended minute and preserves an exact unchanged expiration", () => {
    expect(possibleTimes(localMinute(date), date)).toContain(date);
    expect(possibleTimes(localMinute(date))[0]?.endsWith(":00.000Z")).toBe(true);
    for (const invalid of ["", "2029-02-29T18:45", "not a date", "2030-02-01T17:59Z", "2030-01-01T24:00", "2030-13-01T12:00"]) {
      expect(possibleTimes(invalid)).toEqual([]);
    }
  });
  it("distinguishes removal now, future expiration, duplicate grants and a grant ending at the same instant", () => {
    expect(remainingAccess(report, "share").role).toBe("commenter");
    expect(remainingAccess(report, undefined, date).role).toBe("viewer");
    expect(remainingAccess(report, "share", date).sources).toHaveLength(1);
    expect(remainingAccess(report, undefined, "2030-06-12T00:00:00Z").role).toBe("none");
    expect(
      remainingAccess({ ...report, sources: [...report.sources, { via: "direct", grant: "other", role: "commenter" }] }, "share", date)
        .role,
    ).toBe("commenter");
  });
  it("uses the actual team ceiling for both a direct proposal and surviving delegated grants", () => {
    const limited: FileAccess = {
      ...report,
      libraryRole: "viewer",
      role: "viewer",
      ceiling: "viewer",
      sources: [{ via: "team", role: "viewer" }, ...report.sources],
    };
    expect(cap(limited, "editor")).toBe("viewer");
    expect(remainingAccess(limited, "share").role).toBe("viewer");
    expect(remainingAccess(limited, "share", "2034-01-01T00:00:00Z").role).toBe("viewer");
  });
});
