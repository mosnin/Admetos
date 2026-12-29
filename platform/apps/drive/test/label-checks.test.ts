import { describe, it, expect } from "vitest";
import type { AssistCommand, AssistReplies, FilesLabel, FilesProfile } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { writeFile, trash, share, unshare, sweep } from "../src/drive.js";
import { world, ADA, BOB, person, text, agent, ORG } from "./harness.js";
const owner = person(ADA, "owner"),
  peer = person(BOB);
const flagged = "Patient ID: EXAMPLE-1234";
async function setup() {
  const w = world(),
    d = w.drive;
  const label = ((await command(d, owner, { op: "defineLabel", name: "Sensitivity", choices: ["Confidential", "Internal"] })) as FilesLabel)
    .id;
  const run = async <T extends AssistCommand>(a: T, p = owner) => (await command(d, p, a)) as AssistReplies[T["op"]];
  const create = (name: string, value = flagged, p = owner) =>
    writeFile(d, p, { name: name + ".txt", space: { kind: "workspace" }, bytes: text(value) });
  const start = async (p = owner) => (await run({ op: "startLabelChecks", label, value: "Confidential" }, p)).watch!;
  const config = (p = owner) => command(d, p, { op: "profile" }) as Promise<FilesProfile>;
  const check = (watch: string, p = owner, process = true) => run({ op: "checkLabels", watch, process }, p);
  const count = () => w.raw.prepare("SELECT count(*) n FROM files_label_check").get()!.n as number;
  return { ...w, d, label, create, start, config, check, count, run };
}
describe("opt-in upload label review", () => {
  it("starts empty, ignores older and other people's uploads and leaves labels untouched until confirmed", async () => {
    const { d, create, check, start, config, label, raw, run, count } = await setup();
    await create("before");
    expect(count()).toBe(0);
    await expect(run({ op: "startLabelChecks", label, value: "unavailable" })).rejects.toThrow();
    await expect(command(d, agent(), { op: "startLabelChecks", label, value: "Confidential" })).rejects.toThrow();
    const watch = await start();
    await expect(start()).rejects.toThrow();
    await create("someone-else", flagged, peer);
    expect((await config()).labelWatch).toEqual({ id: watch, label, value: "Confidential" });
    expect((await config(peer)).labelWatch).toBeUndefined();
    await expect(check(watch, peer)).rejects.toThrow();
    const f = await create("ready");
    await create("ordinary", "Museum visit Thursday");
    expect(count()).toBe(2);
    expect(await check(watch, owner, false)).toMatchObject({ pending: true, items: [] });
    expect(await run({ op: "checkLabels", watch, process: true, quiet: true })).toMatchObject({ items: [], more: true, pending: false });
    const report = await check(watch);
    expect(report).toMatchObject({ pending: false, items: [{ name: "ready.txt", id: f.id, reason: "Possible health record" }] });
    expect(JSON.stringify(report)).not.toContain("EXAMPLE-1234");
    expect(raw.prepare("SELECT * FROM file_assignment").get()).toBeUndefined();
    expect(count()).toBe(1);
    const apply = {
      op: "reviewLabel" as const,
      id: f.id,
      version: f.versionId,
      label,
      previous: null,
      choice: { kind: "apply" as const, value: "Confidential" },
      check: { watch, feedback: "correct" as const },
    };
    await expect(run(apply, peer)).rejects.toThrow();
    await expect(run({ ...apply, choice: { kind: "apply", value: "Internal" } })).rejects.toThrow();
    expect(count()).toBe(1);
    const { at } = await run(apply);
    expect(count()).toBe(0);
    await expect(run(apply)).rejects.toThrow();
    expect(await check(watch)).toMatchObject({ correct: 1, incorrect: 0, items: [] });
    expect(raw.prepare("SELECT value FROM file_assignment").get()?.value).toBe("Confidential");
    await run({
      op: "reviewLabel",
      id: f.id,
      version: f.versionId,
      label,
      previous: "Confidential",
      choice: { kind: "undo", value: null, at },
    });
    expect(raw.prepare("SELECT * FROM file_assignment").get()).toBeUndefined();
    expect(JSON.stringify(raw.prepare("SELECT * FROM audit_log").all())).not.toContain("EXAMPLE-1234");
  });
  it("counts explicit corrections once, excludes neutral dismissals and erases review data on opt-out", async () => {
    const { create, check, start, config, label, run, count } = await setup(),
      watch = await start();
    const falsePositive = await create("first"),
      unsure = await create("second"),
      pending = await create("pending");
    const correction = {
      op: "reviewLabel" as const,
      id: falsePositive.id,
      version: falsePositive.versionId,
      label,
      previous: null,
      choice: { kind: "dismiss" as const },
      check: { watch, feedback: "incorrect" as const },
    };
    await expect(run(correction)).rejects.toThrow();
    await check(watch);
    const race = await Promise.allSettled([run(correction), run(correction)]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await run({ ...correction, id: unsure.id, version: unsure.versionId, check: { watch, feedback: "unsure" } });
    expect(await check(watch)).toMatchObject({ correct: 0, incorrect: 1, items: [{ id: pending.id }] });
    await expect(run({ op: "stopLabelChecks", watch }, peer)).rejects.toThrow();
    await run({ op: "stopLabelChecks", watch });
    expect((await config()).labelWatch).toBeUndefined();
    expect(count()).toBe(0);
    const next = await start();
    await expect(run({ op: "stopLabelChecks", watch })).rejects.toThrow();
    await expect(run({ ...correction, id: pending.id, version: pending.versionId })).rejects.toThrow();
    expect(await check(next)).toMatchObject({ correct: 0, incorrect: 0, items: [] });
  });
  it("drops replaced and trashed revisions, suppresses protected suggestions and checks permission again", async () => {
    const { d, create, check, start, label, run, count } = await setup();
    const folder = { kind: "private" as const, userId: ADA };
    const watch = await start(peer);
    const base = await writeFile(d, owner, { space: folder, name: "Notes.txt", bytes: text("Notes") });
    const { shareId } = await share(d, owner, base.id, { role: "editor", grantee: { kind: "person", userId: BOB } });
    const next = await writeFile(d, peer, { name: base.name, replaceFileId: base.id, bytes: text(flagged) });
    expect((await check(watch, peer)).items).toHaveLength(1);
    await unshare(d, owner, shareId);
    const denied = await check(watch, peer);
    expect(denied.items).toEqual([]);
    expect(JSON.stringify(denied)).not.toContain("Notes");
    expect(count()).toBe(0);
    await expect(
      run(
        {
          op: "reviewLabel",
          id: base.id,
          version: next.versionId,
          label,
          previous: null,
          choice: { kind: "apply", value: "Confidential" },
          check: { watch, feedback: "correct" },
        },
        peer,
      ),
    ).rejects.toThrow();
    const f = await create("private", flagged, peer);
    await writeFile(d, peer, { name: f.name, replaceFileId: f.id, bytes: text("Safe") });
    expect(count()).toBe(1);
    expect((await check(watch, peer)).items).toEqual([]);
    const g = await create("later", flagged, peer);
    await trash(d, peer, g.id);
    expect(count()).toBe(0);
  });
  it("processes bounded batches, expires unseen checks and forgets a departed user", async () => {
    const { create, check, start, d, clock, count, raw } = await setup(),
      watch = await start();
    for (let i = 0; i < 7; i++) await create("File " + i);
    expect(await check(watch)).toMatchObject({ pending: true });
    const page = await check(watch);
    expect(page.items.length).toBe(5);
    expect(page.more).toBe(true);
    clock.t += 31 * 86400000;
    expect((await check(watch)).items).toEqual([]);
    await sweep(d);
    expect(count()).toBe(0);
    await create("Final");
    raw.prepare("INSERT INTO departed(org_id,user_id,at) VALUES(?,?,?)").run(ORG, ADA, d.now());
    expect(count()).toBe(0);
    await expect(check(watch)).rejects.toThrow();
  });
});
