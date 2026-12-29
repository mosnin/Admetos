import { expect, it } from "vitest";
import { DRIVE_FREE_BYTES } from "@admetos/contracts";
import { writeFile } from "../src/drive.js";
import { billStorage, dayMicros, memoryStorageMeter, type StorageMeter } from "../src/meter.js";
import { drainOutbox } from "../src/outbox.js";
import { ADA, BOB, ORG, OTHER_ORG, person, text, world } from "./harness.js";

const day = 86400000,
  peak = DRIVE_FREE_BYTES * 4;
async function setup() {
  const w = world();
  await writeFile(w.drive, person(ADA, "owner"), { name: "File", bytes: text("First") });
  w.raw.prepare("UPDATE storage_day SET peak_bytes=?").run(peak);
  w.clock.t += day;
  const bill = (m: StorageMeter, n = 200) => billStorage(w.drive.db, m, w.clock.t, n);
  return { ...w, bill };
}

it("holds one paid day through overlapping sweeps and ignores a stale receipt after the lease is reclaimed", async () => {
  const { bill, raw, clock, usageRow } = await setup();
  let started!: () => void, release!: () => void;
  const active = new Promise<void>((resolve) => (started = resolve));
  const hold = new Promise<void>((resolve) => (release = resolve));
  const first = bill({
    charge: async () => {
      started();
      await hold;
      return { ok: false, refused: true, code: "insufficient_funds" };
    },
  });
  await active;
  const meter = memoryStorageMeter({ [ORG]: 100000 });
  expect((await bill(meter)).charged).toBe(0);
  expect(meter.charges.size).toBe(0);
  clock.t += 16 * 60000;
  expect((await bill(meter)).charged).toBe(1);
  release();
  expect((await first).refused).toBe(0);
  expect(meter.charges.size).toBe(1);
  expect(usageRow()?.writes_held).toBe(0);
  expect(raw.prepare("SELECT billed,micros,attempts FROM storage_day").get()).toMatchObject({
    billed: "charged",
    micros: dayMicros(peak),
    attempts: 2,
  });
});

it("gives unaffected wallets a turn when an entire page for one workspace cannot settle", async () => {
  const { bill, raw, clock, drive } = await setup();
  await writeFile(drive, person(BOB, "owner", OTHER_ORG), { name: "Safe", bytes: text("Small") });
  const record = () =>
    raw.prepare("INSERT INTO storage_day(org_id,day,peak_bytes) VALUES (?,?,?)").run(ORG, new Date(clock.t).toISOString().slice(0, 10), peak);
  record();
  clock.t += day;
  const m = memoryStorageMeter({ [ORG]: 500000 });
  m.down = true;
  expect(await bill(m, 2)).toMatchObject({ charged: 0, free: 0 });
  expect(raw.prepare("SELECT attempts FROM storage_day WHERE org_id=? ORDER BY day").all(ORG)).toEqual([{ attempts: 1 }, { attempts: 0 }]);
  expect(await bill(m, 1)).toMatchObject({ charged: 0, free: 1 });
  // A new UTC day cannot jump the queue, even with a page size of one.
  record();
  clock.t += day;
  m.down = false;
  const calls: string[] = [];
  const wrapped: StorageMeter = {
    charge: (q) => {
      calls.push(q.description);
      return m.charge(q);
    },
  };
  for (let i = 0; i < 3; i++) expect((await bill(wrapped, 1)).charged).toBe(1);
  expect(calls).toEqual(["Files storage 2026-12-08", "Drive storage 2026-12-09", "Drive storage 2026-12-10"]);
  expect([...m.charges.keys()]).toEqual(["08", "09", "10"].map((date) => `drive.storage:${ORG}:2026-12-${date}`));
});

it("keeps the current hold when processing a previously missed older date", async () => {
  const { bill, raw, usageRow } = await setup();
  expect((await bill(memoryStorageMeter())).refused).toBe(1);
  raw.prepare("INSERT INTO storage_day(org_id,day,peak_bytes) VALUES (?,'2026-12-07',0)").run(ORG);
  expect((await bill(memoryStorageMeter())).free).toBe(1);
  expect(usageRow()?.writes_held).toBe(1);
});

it("keeps events in sequence across a failed page while another workspace is delivered", async () => {
  const { drive, clock, raw, outbox } = await setup();
  const a = person(ADA, "owner"),
    b = person(BOB, "owner", OTHER_ORG);
  await writeFile(drive, a, { name: "Second", bytes: text("Two") });
  await writeFile(drive, a, { name: "Third", bytes: text("Three") });
  clock.t++;
  await writeFile(drive, b, { name: "Brief", bytes: text("Active") });
  const expected = raw
    .prepare("SELECT id FROM outbox WHERE org_id=? ORDER BY created_at,rowid")
    .all(ORG)
    .map((r) => r.id);
  const accepted: string[] = [];
  let down = true;
  const run = async (n: number) =>
    drainOutbox(
      drive.db,
      {
        publish: async (org, list) => {
          if (down && org === ORG) throw new Error("Delivery delayed");
          for (const event of list) accepted.push(event.id);
        },
      },
      ++clock.t,
      n,
    );
  expect(await run(2)).toBe(0);
  expect(await run(1)).toBe(1);
  expect(accepted).toHaveLength(1);
  expect(raw.prepare("SELECT org_id FROM outbox WHERE id=?").get(accepted[0]!)).toMatchObject({ org_id: OTHER_ORG });
  down = false;
  expect(await run(2)).toBe(2);
  expect(await run(1)).toBe(1);
  expect(accepted.slice(1)).toEqual(expected);
  expect(accepted).toHaveLength(outbox().length);
  expect(await run(1)).toBe(0);
});

it("stops before starting more work after a cron deadline and resumes at the next run", async () => {
  const { drive, raw, bill, clock } = await setup();
  const meter = memoryStorageMeter({ [ORG]: 500000 });
  const signal = AbortSignal.abort();
  const attempt = async () => {
    throw new Error("Unscheduled event publication");
  };
  expect((await billStorage(drive.db, meter, clock.t, 100, signal)).charged).toBe(0);
  expect(await drainOutbox(drive.db, { publish: attempt }, clock.t, 200, signal)).toBe(0);
  expect(raw.prepare("SELECT attempts FROM storage_day").get()?.attempts).toBe(0);
  expect(raw.prepare("SELECT max(attempts) AS n FROM outbox").get()?.n).toBe(0);
  expect((await bill(meter)).charged).toBe(1);
  expect(await drainOutbox(drive.db, { publish: async () => {} }, clock.t)).toBeGreaterThan(0);
});
