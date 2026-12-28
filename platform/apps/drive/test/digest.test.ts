import { describe, it, expect } from "vitest";
import type { DigestSettings, DigestCommand, FileDigest } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { digestWindow } from "../src/digest.js";
import { share, unshare, writeFile } from "../src/drive.js";
import { ADA, BOB, person, text, world } from "./harness.js";
const cfg: DigestSettings = {
  frequency: "hourly",
  hour: 9,
  zone: "UTC",
  quiet: { from: 22, to: 8 },
  shares: true,
  requests: true,
  reviews: true,
};
const hour = 3600000;
function all() {
  const w = world(),
    d = w.drive,
    a = person(ADA, "owner"),
    b = person(BOB);
  w.clock.t = Date.parse("2026-03-02T09:05Z");
  const run = (cmd: DigestCommand) => command(d, b, cmd) as Promise<FileDigest>;
  const get = (open = true) => run({ op: "digest", open });
  const set = (settings: DigestSettings | null = cfg, revision: string | null = null) => run({ op: "digestSettings", settings, revision });
  const read = (delivery: string) => run({ op: "digestRead", delivery });
  const send = async (name: string) => {
    const file = await writeFile(d, a, { name, bytes: text("note"), space: { kind: "private", userId: ADA } });
    const { shareId } = await share(d, a, file.id, { grantee: { kind: "person", userId: BOB }, role: "commenter", message: "private comment" });
    return { file, revoke: () => unshare(d, a, shareId) };
  };
  return { ...w, send, run, get, set, read, d, a, b };
}
describe("Opt-in Files digest", () => {
  it("only stores references and rechecks live permissions on open and on the next delivery", async () => {
    const { get, set, raw, send, clock } = all();
    const first = await send("Account notes.md");
    expect(await get()).toEqual({ revision: null, settings: null, unread: 0 });
    expect(await set()).toMatchObject({ unread: 1, entries: [{ name: "Account notes.md", kind: "share" }] });
    expect(await get(false)).not.toHaveProperty("entries");
    const stored = JSON.stringify(raw.prepare("SELECT * FROM files_digest").all());
    expect(stored).not.toContain("Account notes");
    expect(stored).not.toContain("private comment");
    await first.revoke();
    expect(await get()).toMatchObject({ unread: 0, entries: [] });
    const other = await send("Revoked.txt");
    await other.revoke();
    clock.t += hour;
    expect((await get()).unread).toBe(0);
  });
  it("combines missed windows, requires the exact delivery for acknowledgement and handles races", async () => {
    const { send, clock, set, get, read } = all();
    await send("One.txt");
    const first = await set();
    await send("Two.txt");
    expect((await get()).unread).toBe(1);
    clock.t += hour;
    const [ls, rs] = await Promise.all([get(), get()]);
    expect(ls.unread).toBe(2);
    expect(ls.delivery).toEqual(rs.delivery);
    await expect(read(first.delivery!)).rejects.toMatchObject({ code: "conflict" });
    await expect(set(null, first.revision)).rejects.toMatchObject({ code: "conflict" });
    const ack = await read(rs.delivery!);
    expect(ack.unread).toBe(0);
    clock.t += hour * 2;
    expect((await get()).unread).toBe(0);
    await send("Three.txt");
    clock.t += hour;
    const next = await get();
    expect(next.entries?.map((t) => t.name)).toEqual(["Three.txt"]);
    expect((await set(null, next.revision)).settings).toBeNull();
  });
  it("honors quiet periods across midnight, daily settings and topic exclusions", async () => {
    const { send, clock, set, get } = all();
    clock.t = Date.parse("2026-03-02T23:04Z");
    await send("Quiet.txt");
    const first = await set();
    expect(first.quiet).toBe(true);
    expect(first.unread).toBe(0);
    clock.t += 8 * hour;
    expect((await get()).unread).toBe(0);
    clock.t += hour;
    const open = await get();
    expect(open.unread).toBe(1);
    const daily = await set({ ...cfg, frequency: "daily" }, open.revision);
    expect(daily.unread).toBe(0);
    clock.t += hour;
    const now = await get();
    expect(now.unread).toBe(1);
    expect((await set({ ...cfg, shares: false }, now.revision)).unread).toBe(0);
  });
  it("uses calendar hours across DST shifts, one week starting Monday, and validates the time zone", async () => {
    const at = (when: string, settings: DigestSettings = { ...cfg, zone: "America/New_York" }) =>
      digestWindow(settings, Date.parse(when)).window;
    expect(at("2026-11-01T05:05Z")).toEqual(at("2026-11-01T06:25Z"));
    expect(at("2026-03-08T06:45Z")).not.toEqual(at("2026-03-08T07:05Z"));
    const week = { ...cfg, frequency: "weekly" as const };
    expect(at("2026-03-02T08:50Z", week)).not.toEqual(at("2026-03-02T09:05Z", week));
    expect(at("2026-03-02T09:05Z", week)).toEqual(at("2026-03-09T08:55Z", week));
    const { set } = all();
    await expect(set({ ...cfg, zone: "Other/Here" })).rejects.toMatchObject({ code: "invalid" });
    await expect(set({ ...cfg, quiet: { from: 7, to: 7 } })).rejects.toMatchObject({ code: "invalid" });
  });
  it("drops expired and decided review requests without acknowledging their source queues", async () => {
    const { send, clock, set, get, a, b, d } = all();
    const { file } = await send("Approval.doc");
    const ref = { id: file.id, version: file.versionId };
    const due = new Date(clock.t + 3 * hour).toISOString();
    const request = (await command(
      d,
      a,
      { op: "requestApproval", ...ref, due, note: "", reviewers: [BOB] },
      { members: [{ userId: BOB, role: "member" }] },
    )) as { id: string };
    const digest = await set({ ...cfg, shares: false });
    expect(digest.entries).toMatchObject([{ kind: "approval", file: file.id, due }]);
    await command(d, b, { op: "decideApproval", ...ref, decision: "approve", request: request.id, comment: "" });
    expect((await get()).unread).toBe(0);
  });
});
