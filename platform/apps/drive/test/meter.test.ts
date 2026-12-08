import { describe, expect, it } from "vitest";
import { DRIVE_FREE_BYTES, DRIVE_MICROS_PER_GIB_MONTH } from "@admetos/contracts";
import { writeFile } from "../src/drive.js";
import { billStorage, dayMicros, gibDays, memoryStorageMeter } from "../src/meter.js";
import { ADA, ORG, person, text, world } from "./harness.js";

const GIB = 1024 ** 3;

describe("storage metering", () => {
  it("prices a day at a thirtieth of the GiB-month past the free allowance, in whole micro-dollars", () => {
    expect(dayMicros(DRIVE_FREE_BYTES)).toBe(0);
    expect(dayMicros(DRIVE_FREE_BYTES + 30 * GIB)).toBe(30 * DRIVE_MICROS_PER_GIB_MONTH / 30);
    expect(gibDays(DRIVE_FREE_BYTES + GIB + GIB / 2)).toBe("1.5");
    expect(Number.isInteger(dayMicros(DRIVE_FREE_BYTES + 12345))).toBe(true);
  });

  it("bills finished days once, holds writes when refused, and retries when billing is down", async () => {
    const w = world();
    await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("a") });
    // Today's peak never bills.
    const meter = memoryStorageMeter({ [ORG]: 0 });
    expect(await billStorage(w.drive.db, meter, w.clock.t)).toEqual({ charged: 0, free: 0, refused: 0 });
    w.raw.prepare("UPDATE storage_day SET peak_bytes = ?").run(DRIVE_FREE_BYTES + 30 * GIB);
    w.clock.t += 86_400_000;
    meter.down = true;
    expect(await billStorage(w.drive.db, meter, w.clock.t)).toEqual({ charged: 0, free: 0, refused: 0 });
    meter.down = false;
    expect(await billStorage(w.drive.db, meter, w.clock.t)).toEqual({ charged: 0, free: 0, refused: 1 });
    expect(w.usageRow()).toMatchObject({ writes_held: 1 });
    expect(await billStorage(w.drive.db, meter, w.clock.t)).toEqual({ charged: 0, free: 0, refused: 0 });
    // The next day, paid for: the hold lifts. The key names the workspace and the day.
    w.raw.prepare("INSERT INTO storage_day (org_id, day, peak_bytes) VALUES (?, '2026-12-09', ?)").run(ORG, DRIVE_FREE_BYTES + 30 * GIB);
    const funded = memoryStorageMeter({ [ORG]: 1_000_000 });
    w.clock.t += 86_400_000;
    expect(await billStorage(w.drive.db, funded, w.clock.t)).toEqual({ charged: 1, free: 0, refused: 0 });
    expect([...funded.charges.keys()]).toEqual([`drive.storage:${ORG}:2026-12-09`]);
    expect(w.usageRow()).toMatchObject({ writes_held: 0 });
  });

  it("marks a day under the free allowance free without calling billing", async () => {
    const w = world();
    await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("a") });
    w.clock.t += 86_400_000;
    const meter = memoryStorageMeter();
    expect(await billStorage(w.drive.db, meter, w.clock.t)).toEqual({ charged: 0, free: 1, refused: 0 });
    expect(meter.charges.size).toBe(0);
  });
});
