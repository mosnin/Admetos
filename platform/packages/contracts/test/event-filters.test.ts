import { describe, expect, it } from "vitest";
import { EVENT_TYPE_PATTERN, filtersForEventType, matchesFilter, TypeFilter } from "../src/index.js";

describe("filtersForEventType", () => {
  it("inverts exact, prefix, app-wildcard and global filters", () => {
    const type = "com.admetos.log-svc.item_1.save_2";
    const expected = [
      type, "com.admetos.log-svc.item_1.*", "com.admetos.log-svc.*",
      "com.admetos.*.item_1.save_2", "com.admetos.*.item_1.*", "com.admetos.*",
    ];
    const keys = filtersForEventType(type);
    expect(keys?.length).toBe(expected.length);
    expect(new Set(keys)).toEqual(new Set(expected));
    for (const f of [...expected, "com.admetos.*.*", "com.admetos.log-svc..*", type + ".*",
      "com.admetos.log-svc.item_1", "com.admetos.log.*", "com.admetos.*.item_1.save",
      "com.admetos.*.item_10.*"]) {
      expect(TypeFilter.safeParse(f).success).toBe(true);
      expect(keys?.includes(f)).toBe(matchesFilter(f, type));
    }
  });

  it("handles the envelope limit and returns a fallback signal outside the v1 language", () => {
    const limit = "com.admetos.a.b.".padEnd(200, "c");
    expect(EVENT_TYPE_PATTERN.test(limit)).toBe(true);
    expect(filtersForEventType(limit)).toHaveLength(6);
    for (const t of ["", "com.admetos.*", "com.admetos.a.b", "com.admetos.a.b.c.d", "com.admetos.a.b.c\n",
      "com.admetos.A.b.c", "com.admetos.a_b.c.d", "com.admetos.a.b-c.d", "com.admetos.a.b.1", limit + "c"]) {
      expect(filtersForEventType(t)).toBeNull();
    }
  });
});
