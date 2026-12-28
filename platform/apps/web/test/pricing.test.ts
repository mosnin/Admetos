import { it, expect } from "vitest";
import { GiB, incrementalCost, projectedMicros, dollars } from "../src/pages/files/pricing";
const example = { bytes: GiB / 2, reservedBytes: 0, freeBytes: GiB, quota: 10 * GiB, microsPerGiBMonth: 20000 };
it("distinguishes paid use from the hard cap and prices a UTC day in whole micros", () => {
  expect(dollars(projectedMicros(example, 10 * GiB))).toEqual("$0.18");
  expect(dollars(projectedMicros(example, 100 * GiB))).toEqual("$1.98");
  expect(incrementalCost(example, GiB / 2)).toMatchObject({ today: 0, increase: 0, monthly: 0 });
  expect(incrementalCost(example, 1.5 * GiB)).toMatchObject({ today: 666, increase: 666, monthly: 20000 });
  expect(dollars(666)).toBe("$0.000666");
});
it("counts reserved capacity conservatively and never reduces today's peak after deleting", () => {
  expect(incrementalCost({ ...example, reservedBytes: GiB / 2 }, GiB)).toMatchObject({ amount: 2 * GiB, increase: 666 });
  expect(incrementalCost({ ...example, peakToday: 4 * GiB }, GiB)).toMatchObject({ increase: 0, today: 2000, monthly: 10000 });
});
