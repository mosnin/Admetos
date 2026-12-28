import { it, expect, describe } from "vitest";
import type { ChangeReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { getFile, readContent, share, unshare, writeFile } from "../src/drive.js";
import { world, ADA, BOB, CAROL, person, text } from "./harness.js";
async function setup() {
  const w = world(),
    d = w.drive,
    owner = person(ADA),
    commenter = person(BOB),
    reader = person(CAROL);
  const name = "Guide.md";
  const file = await writeFile(d, owner, { name, space: { kind: "private", userId: ADA }, bytes: text("One\r\nTwo 😀") });
  const ref = { id: file.id, version: file.versionId };
  const grant = await share(d, owner, file.id, { role: "commenter", grantee: { kind: "person", userId: BOB } });
  await share(d, owner, file.id, { role: "viewer", grantee: { kind: "person", userId: CAROL } });
  const note = { op: "versionNote" as const, ...ref, revision: 0, note: "Ready for review" };
  const change = { op: "suggest" as const, ...ref, start: 5, end: 8, replacement: "Three", comment: "Updated count" };
  const propose = async () => ((await command(d, commenter, change)) as { id: string }).id;
  const show = async (who = owner) => (await command(d, who, { op: "suggestions", ...ref })) as ChangeReplies["suggestions"];
  const resolve = (proposal: string) => ({ op: "resolveSuggestion" as const, ...ref, proposal, decision: "accept" as const });
  const body = async (versionId?: string) => new Response((await readContent(d, owner, file.id, { versionId })).object.body).text();
  return { ...w, d, owner, commenter, reader, name, grant, ref, note, change, propose, show, resolve, body };
}
describe("revision change tracking", () => {
  it("shows editor and permission checked version notes with optimistic concurrency", async () => {
    const { d, owner, commenter, reader, note, ref } = await setup();
    await expect(command(d, commenter, note)).rejects.toMatchObject({ code: "forbidden" });
    await command(d, owner, note);
    await expect(command(d, owner, note)).rejects.toMatchObject({ code: "conflict" });
    const version = (await getFile(d, reader, ref.id)).versions[0];
    expect(version?.editor).toEqual({ type: "user", id: ADA });
    expect(version?.note).toEqual({ text: note.note, revision: 1, editable: false });
    await command(d, owner, { ...note, revision: 1, note: "" });
    expect((await getFile(d, owner, ref.id)).versions[0]?.note).toEqual({ text: "", revision: 2, editable: true });
  });
  it("stores a bounded suggestion, publishes through scanning as the editor and keeps original bytes", async () => {
    const { d, owner, commenter, reader, change, ref, propose, resolve, show, body, audit, usageRow } = await setup();
    await expect(command(d, reader, change)).rejects.toMatchObject({ code: "forbidden" });
    const id = await propose();
    expect(await body()).toBe("One\r\nTwo 😀");
    await expect(command(d, commenter, resolve(id))).rejects.toMatchObject({ code: "forbidden" });
    expect((await show(reader)).items).toEqual([]);
    expect((await show(commenter)).items[0]).toMatchObject({ mine: true, author: BOB, state: "pending" });
    const second = await propose();
    let scanned = "";
    d.scanner = {
      scan: async ({ text }) => {
        scanned = text ?? "";
        return "clean";
      },
    };
    const { version } = (await command(d, owner, resolve(id))) as { version: string };
    expect(scanned).toBe("One\r\nThree 😀");
    expect(await body()).toBe(scanned);
    expect(await body(ref.version)).toBe("One\r\nTwo 😀");
    const versions = (await getFile(d, owner, ref.id)).versions;
    expect(versions[0]).toMatchObject({ id: version, editor: { id: ADA }, note: { text: "Accepted a suggested edit" } });
    expect(versions[1]?.retained).toBeDefined();
    expect((await show()).items.find((r) => r.id === id)).toMatchObject({ state: "accepted", result: version, decidedBy: ADA });
    expect((await show()).items.find((r) => r.id === second)?.state).toBe("superseded");
    await expect(command(d, owner, resolve(id))).rejects.toMatchObject({ code: "conflict" });
    expect(usageRow()?.reserved_bytes).toBe(0);
    expect(audit().some((a) => a.action === "suggestion.accepted")).toBe(true);
  });
  it("allows withdrawal or rejection, including while a save is being scanned", async () => {
    const { d, owner, commenter, propose, resolve, show, body, usageRow } = await setup();
    const first = await propose();
    await command(d, owner, { ...resolve(first), decision: "reject" });
    const second = await propose();
    d.scanner = {
      scan: async () => {
        await command(d, commenter, { ...resolve(second), decision: "withdraw" });
        return "clean";
      },
    };
    await expect(command(d, owner, resolve(second))).rejects.toMatchObject({ code: "conflict" });
    expect(await body()).toBe("One\r\nTwo 😀");
    expect(usageRow()?.reserved_bytes).toBe(0);
    expect((await show()).items.map((r) => r.state).sort()).toEqual(["rejected", "withdrawn"]);
  });
  it("does not split a Unicode scalar or a CRLF, trust stale offsets or allow access after revocation", async () => {
    const { d, owner, commenter, change, show, grant } = await setup();
    for (const start of [4, 10, 12])
      await expect(command(d, commenter, { ...change, start, end: start })).rejects.toMatchObject({ code: "invalid" });
    await expect(command(d, commenter, { ...change, replacement: "Two" })).rejects.toMatchObject({ code: "invalid" });
    await unshare(d, owner, grant.shareId);
    await expect(show(commenter)).rejects.toMatchObject({ code: "not_found" });
  });
  it("blocks unsafe or locked edits without accepting or reserving them", async () => {
    const { d, owner, ref, propose, resolve, show, usageRow } = await setup();
    const id = await propose();
    d.scanner = { scan: async () => "blocked" };
    await expect(command(d, owner, resolve(id))).rejects.toMatchObject({ code: "blocked" });
    await command(d, owner, { op: "lockContent", ...ref, reason: "Final", mode: "freeze" });
    await expect(command(d, owner, resolve(id))).rejects.toMatchObject({ code: "conflict" });
    expect((await show()).items[0]?.state).toBe("pending");
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
});
