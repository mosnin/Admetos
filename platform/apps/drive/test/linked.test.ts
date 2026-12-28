import { describe, expect, it } from "vitest";
import type { FileLinkCard, FileLinkTarget, LinkedCommand, LinkedReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { referenceIndex } from "../src/linked.js";
import { applyAccountsEvent, createFolder, trash } from "../src/drive.js";
import { ADA, ORG, BOB, world, person, OTHER_ORG } from "./harness.js";

function setup() {
  const w = world(),
    d = w.drive;
  const actor = { person: ADA, workspace: ORG },
    me = person(ADA);
  if (me.kind !== "person") throw Error();
  const reference = "urn:admetos:notes:paper:123";
  const target: FileLinkTarget = {
    app: "notes",
    is: "document",
    name: "Notes",
    url: "https://notes.example.org/papers/123",
    epoch: "ins_1234567890.11",
  };
  d.fileTarget = async (org) => (org === ORG ? target : null);
  const card: FileLinkCard = { urn: reference, is: "document", title: "Confidential paper", event: "evt_01" };
  const preview = { op: "previewLinked" as const, location: "private", actor, reference };
  const run = <T extends LinkedCommand>(a: T, cards = [card]) => command(d, me, a, { cards }) as Promise<LinkedReplies[T["op"]]>;
  const pin = async (location = "private", urn = reference) => {
    const cards = [{ ...card, urn }];
    const view = await run({ ...preview, location, reference: urn }, cards);
    return (await run({ ...preview, op: "pinLinked", location, reference: urn, proof: view.proof }, cards)).id;
  };
  const list = { op: "linkedItems" as const, location: "private" };
  return { w, d, me, actor, preview, reference, target, card, run, list, pin };
}
describe("Connected records", () => {
  it("stores only a personal pointer and checks the live audience, provider and title on each open", async () => {
    const { w, d, me, actor, preview, reference, target, card, run, pin, list } = setup();
    const id = await pin();
    expect(await pin()).toBe(id);
    expect(await referenceIndex(d, me, list)).toEqual([reference]);
    expect(await referenceIndex(d, me, { ...preview, reference: "https://admetos.org/l/" + encodeURIComponent(reference) })).toEqual([
      reference,
    ]);
    const result = await run(list);
    expect(result).toMatchObject({
      items: [{ id, target: { name: card.title, provider: target.name, origin: "https://notes.example.org", kind: "document" } }],
    });
    expect(JSON.stringify(result)).not.toMatch(/urn:|paper:123|ins_/);
    const db = w.raw.prepare("SELECT * FROM files_linked_item").all();
    expect(db).toHaveLength(1);
    expect(JSON.stringify(db)).not.toContain(card.title);
    expect(JSON.stringify(db)).not.toContain("https://");
    const open = { op: "openLinked" as const, actor, id, proof: result.items[0]!.target!.proof };
    expect(await run(open)).toEqual({ url: target.url });
    await expect(run(open, [])).rejects.toThrow();
    await expect(run(open, [{ ...card, event: "evt_02", title: "Updated" }])).rejects.toMatchObject({ code: "conflict" });
    target.url = "https://notes.example.org/papers/different";
    await expect(run(open)).rejects.toMatchObject({ code: "conflict" });
    const hidden = { items: [{ id }] };
    expect(await run(list, [])).toEqual(hidden);
    target.url = "https://embedded:secret@other.example.test";
    expect(await run(list)).toEqual(hidden);
    target.epoch = "ins_new.2";
    target.url = "https://notes.example.org/papers/123";
    expect(await run(list)).toEqual(hidden);
    expect(w.usageRow()?.used_bytes ?? 0).toBe(0);
    await run({ op: "removeLinked", id, actor });
    expect(await run(list)).toEqual({ items: [] });
  });
  it("does not accept a raw URL, a cross-tenant record, a different user or missing app", async () => {
    const { d, me, card, actor, preview, run, pin, list } = setup();
    await expect(run({ ...preview, reference: "https://notes.example.org/papers/123" })).rejects.toThrow();
    await expect(run({ ...preview, reference: "urn:admetos:drive:file:fil_a" })).rejects.toThrow();
    await expect(run({ ...preview, actor: { ...actor, workspace: OTHER_ORG } })).rejects.toThrow();
    await expect(run(preview, [{ ...card, is: "meeting" }])).rejects.toThrow();
    await expect(run(preview, [])).rejects.toThrow();
    const valid = await run(preview);
    await expect(run({ ...preview, op: "pinLinked", location: "workspace", proof: valid.proof })).rejects.toMatchObject({ code: "conflict" });
    await pin();
    expect(await command(d, person(BOB, "owner"), list, { cards: [card] })).toEqual({ items: [] });
    d.fileTarget = undefined;
    await expect(run(preview)).rejects.toThrow();
    await expect(referenceIndex(d, me, { ...preview, actor: { ...actor, person: BOB } })).rejects.toThrow();
  });
  it("limits remote checks per page and clears identifiers on disconnect and closure", async () => {
    const { w, d, me, pin, list, run } = setup();
    for (let i = 1; i <= 10; i++) await pin("private", "urn:admetos:notes:paper:p" + i);
    const page = await run(list);
    expect(page.items).toHaveLength(8);
    expect(await referenceIndex(d, me, list)).toHaveLength(8);
    expect((await run({ ...list, cursor: page.cursor! })).items).toHaveLength(2);
    await applyAccountsEvent(d, {
      id: "evt_removal",
      source: "adm://accounts",
      type: "com.admetos.accounts.installation.removed",
      orgid: ORG,
      data: { org: ORG, appId: "notes", installationId: "ins_1234567890", by: ADA },
    });
    expect(await referenceIndex(d, me, list)).toEqual([]);
    expect(w.raw.prepare("SELECT count(*) n FROM files_linked_item WHERE urn IS NOT NULL").get()).toMatchObject({ n: 0 });
    w.raw.prepare("INSERT OR IGNORE INTO org_usage(org_id,personal,quota_bytes) VALUES(?,0,100)").run(ORG);
    w.raw.prepare("UPDATE org_usage SET deleting=1 WHERE org_id=?").run(ORG);
    expect((await run(list)).items).toHaveLength(0);
  });
  it("does not expose a private location or remove an external original with its parent", async () => {
    const { w, d, me, pin, list, run } = setup();
    const dir = await createFolder(d, me, { parentId: null, space: { kind: "private", userId: ADA }, name: "Projects" });
    await pin(dir.id);
    await expect(command(d, person(BOB), { ...list, location: dir.id })).rejects.toThrow();
    await trash(d, me, dir.id);
    await expect(run({ ...list, location: dir.id })).rejects.toThrow();
    w.raw.prepare("DELETE FROM folder WHERE id=?").run(dir.id);
    expect((await run({ op: "linkedItems" })).items).toHaveLength(0);
  });
});
