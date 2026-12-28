import { describe, it, expect } from "vitest";
import type { PlayCommand, PlaySettings } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { writeFile, sweep, purge, trash } from "../src/drive.js";
import { world, person, ADA, BOB, CAROL, ORG } from "./harness.js";
const DAY = 86400000;
async function recording() {
  const w = world(),
    d = w.drive,
    p = person(ADA, "owner");
  const info = { name: "Short.webm", space: { kind: "workspace" as const }, bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]) };
  const file = await writeFile(d, p, info),
    ref = { id: file.id, version: file.versionId };
  const run = (a: PlayCommand, user = ADA) => command(d, user === ADA ? p : person(user), a) as Promise<PlaySettings>;
  const get = (user = ADA) => run({ op: "playInfo", ...ref }, user);
  const set = (days: 0 | 7 | 30, revision: number, user = ADA) =>
    run({ op: "playSettings", ...ref, days, revision, actor: { workspace: ORG, person: user } }, user);
  const consent = (user: string, s: PlaySettings, include = true) =>
    run({ op: "playConsent", ...ref, day: s.day, revision: s.revision, include, actor: { workspace: ORG, person: user } }, user);
  return { w, p, d, ref, run, get, set, consent, info };
}
describe("Voluntary video statistics", () => {
  it("is off by default, accepts no passive visits and limits aggregates to managers at three daily participants", async () => {
    const { w, get, set, consent } = await recording();
    expect(await get(BOB)).toBeNull();
    expect(await get()).toMatchObject({ manager: true, days: 0, included: false });
    await expect(set(7, 0, BOB)).rejects.toMatchObject({ code: "not_found" });
    const rule = await set(7, 0);
    await get(BOB);
    await get(CAROL);
    expect(w.raw.prepare("SELECT * FROM files_play").all()).toHaveLength(0);
    const before = w.audit();
    expect(await consent(BOB, rule)).toMatchObject({ manager: false, included: true });
    expect((await consent(BOB, rule)).report).toBeUndefined();
    await consent(CAROL, rule);
    expect((await get()).report).toEqual([]);
    expect((await consent(ADA, rule)).report).toEqual([{ day: rule.day, count: 3 }]);
    expect((await get(BOB)).report).toBeUndefined();
    const entries = w.raw.prepare("SELECT * FROM files_play").all();
    expect(entries).toHaveLength(3);
    for (const name of [ADA, BOB, CAROL]) expect(JSON.stringify(entries)).not.toContain(name);
    expect(w.audit()).toEqual(before);
    expect((await consent(BOB, rule, false)).included).toBe(false);
    expect((await get()).report).toEqual([]);
  });
  it("expires votes, resets on retention changes and invalidates stale consent", async () => {
    const { w, d, set, consent, get } = await recording();
    const rule = await set(7, 0);
    await consent(BOB, rule);
    w.clock.t += DAY;
    expect((await get(BOB)).included).toBe(false);
    await expect(consent(BOB, rule)).rejects.toMatchObject({ code: "conflict" });
    w.clock.t += 6 * DAY;
    await sweep(d);
    const rows = () => w.raw.prepare("SELECT * FROM files_play").all();
    expect(rows()).toHaveLength(0);
    const today = await get();
    await consent(CAROL, today);
    expect(rows()).toHaveLength(1);
    const longer = await set(30, 1);
    expect(rows()).toHaveLength(0);
    await expect(consent(BOB, today)).rejects.toMatchObject({ code: "conflict" });
    await consent(BOB, longer);
    await set(0, 2);
    expect(rows()).toHaveLength(0);
    expect(await get(CAROL)).toBeNull();
    await expect(set(7, 1)).rejects.toMatchObject({ code: "conflict" });
  });
  it("starts new versions privately, never accepts a different account and forgets purged data", async () => {
    const { d, p, w, ref, run, get, set, consent, info } = await recording();
    const rule = await set(30, 0);
    await expect(
      run({ op: "playConsent", ...ref, revision: 1, day: rule.day, actor: { workspace: ORG, person: BOB }, include: true }, CAROL),
    ).rejects.toMatchObject({ code: "not_found" });
    await consent(BOB, rule);
    const next = await writeFile(d, p, { ...info, bytes: new Uint8Array([...info.bytes, 4]), replaceFileId: ref.id });
    await expect(get()).rejects.toMatchObject({ code: "not_found" });
    expect(await run({ op: "playInfo", id: ref.id, version: next.versionId })).toMatchObject({ manager: true, days: 0 });
    await trash(d, p, ref.id);
    await purge(d, p, ref.id);
    expect(w.raw.prepare("SELECT * FROM files_play").all()).toHaveLength(0);
    expect(w.raw.prepare("SELECT * FROM files_play_setting").all()).toHaveLength(0);
  });
});
