import { describe, it, expect } from "vitest";
import { ChangeDesc } from "@codemirror/state";
import type { LiveReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { getFile, readContent, share, unshare, writeFile, type Principal } from "../src/drive.js";
import { TextSession } from "../src/live-session.js";
import { ADA, BOB, CAROL, agent, person, text, world } from "./harness.js";
async function setup(name = "Notes.md", source = "\uFEFF# Title\r\nText") {
  const w = world(),
    d = w.drive;
  const rooms = new Map<string, TextSession>();
  d.live = (key) => {
    if (!rooms.has(key)) rooms.set(key, new TextSession());
    return { run: async (a) => rooms.get(key)!.handle(a, d.now()) };
  };
  const owner = person(ADA, "owner"),
    member = person(BOB);
  const file = await writeFile(d, owner, { space: { kind: "private", userId: ADA }, name, bytes: text(source) });
  const shared = await share(d, owner, file.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
  const ref = { id: file.id, version: file.versionId };
  const join = (p: Principal = owner) => command(d, p, { op: "liveJoin", ...ref }) as Promise<LiveReplies["liveJoin"]>;
  const sync = (ticket: string, at = 0, changes: string[] = [], p: Principal = owner, head?: number) =>
    command(d, p, {
      op: "liveSync",
      ...ref,
      at,
      ticket,
      changes,
      ...(head === undefined ? {} : { selection: { anchor: head, head } }),
    }) as Promise<LiveReplies["liveSync"]>;
  const publish = (ticket: string, at: number) =>
    command(d, owner, { op: "livePublish", ...ref, ticket, at }) as Promise<LiveReplies["livePublish"]>;
  return { ...w, d, owner, member, file, join, sync, ref, publish, grant: shared.shareId };
}
describe("live text sessions", () => {
  it("describes unchanged source to late joiners without sending deleted or inserted text in the map", async () => {
    const { join, sync, member } = await setup();
    const first = await join();
    const initial = ChangeDesc.fromJSON(first.positions);
    expect(initial.empty).toBe(true);
    expect(initial.length).toBe(first.text.length);
    await sync(first.ticket, 0, ['[0,[0,"Hello "],12]', '[14,[4,"Replacement"]]']);
    const late = await join(member);
    expect(late.text).toBe("Hello # Title\nReplacement");
    const positions = ChangeDesc.fromJSON(late.positions);
    expect(positions.newLength).toBe(late.text.length);
    const retained: number[][] = [];
    positions.iterGaps((a, b, n) => retained.push([a, b, n]));
    expect(retained).toEqual([[0, 6, 8]]);
    expect(positions.invertedDesc.mapPos(9)).toBe(3);
    expect(late.positions?.every((n) => Number.isInteger(n))).toBe(true);
    await expect(sync(first.ticket, 2, ['[23,[0,"bad"]]', "[1]"])).rejects.toThrow();
    expect((await join()).positions).toEqual(late.positions);
  });

  it("moves relative carets and preserves BOM and CRLF through a versioned upload", async () => {
    const { join, member, sync, publish, owner, d, file, audit } = await setup();
    const a = await join(),
      b = await join(member);
    expect(a.text).toBe("# Title\nText");
    expect(b.peers).toEqual([{ user: ADA, tab: a.tab }]);
    await sync(b.ticket, 0, [], member, 9);
    const change = '[8,[0,"New "],4]';
    expect(await sync(a.ticket, 0, [change])).toMatchObject({ at: 1, peers: [{ user: BOB, selection: { anchor: 13, head: 13 } }] });
    // A repeated push gets an acknowledgement, never a second insertion.
    expect(await sync(a.ticket, 0, [change])).toMatchObject({ at: 1, updates: [{ change, tab: a.tab }] });
    expect(await sync(b.ticket, 0, ['[12,[0,"!"]]'], member)).toMatchObject({ at: 1, updates: [{ tab: a.tab }] });
    expect(await sync(b.ticket, 1, ['[16,[0,"!"]]'], member)).toMatchObject({ at: 2, updates: [{ tab: b.tab }] });
    expect((await join()).text).toEqual("# Title\nNew Text!");
    await expect(publish(a.ticket, 1)).rejects.toMatchObject({ code: "conflict" });
    const saved = await publish(a.ticket, 2);
    const data = await readContent(d, owner, file.id, { versionId: saved.version });
    expect(new Uint8Array(await new Response(data.object.body).arrayBuffer())).toEqual(text("\uFEFF# Title\r\nNew Text!"));
    expect((await getFile(d, owner, file.id)).versions).toHaveLength(2);
    expect(await sync(b.ticket, 2, [], member)).toEqual({ state: "changed" });
    expect(
      audit()
        .filter((e) => e.action === "live.contributed")
        .map((e) => e.actor_id),
    ).toEqual([ADA, BOB]);
  });
  it("rejects a different actor, revoked editing and changes to download policy", async () => {
    const { join, sync, member, d, owner, grant, file } = await setup();
    const b = await join(member);
    await expect(join(agent())).rejects.toThrow();
    await expect(join(person(CAROL))).rejects.toThrow();
    await expect(sync(b.ticket)).rejects.toMatchObject({ code: "forbidden" });
    await command(d, owner, { op: "delivery", id: file.id, set: { scope: "nonManagers", actions: ["download"], revision: 0 } });
    await expect(sync(b.ticket, 0, [], member)).rejects.toMatchObject({ code: "forbidden" });
    await command(d, owner, { op: "delivery", id: file.id, set: { scope: "nonManagers", actions: [], revision: 1 } });
    await unshare(d, owner, grant);
    await expect(sync(b.ticket, 0, [], member)).rejects.toMatchObject({ code: "forbidden" });
  });
  it("validates a batch before accepting it, discards idle text and refuses stale publication", async () => {
    const { join, sync, publish, clock } = await setup("X.txt", "abcd");
    const a = await join();
    for (const bad of ["[1]", "[-1,6]", '[5,[0,"one\\ntwo"]]', '[5,[0,"\\ud800"]]', '[5,[-1,"abc"]]', "{}"]) {
      await expect(sync(a.ticket, 0, ['[4,[0,"5"]]', bad])).rejects.toThrow();
      expect(await sync(a.ticket)).toMatchObject({ at: 0, updates: [] });
    }
    await sync(a.ticket, 0, ['[4,[0,"5"]]']);
    clock.t += 180001;
    expect(await sync(a.ticket, 1)).toEqual({ state: "closed" });
    await expect(publish(a.ticket, 1)).rejects.toThrow();
    expect((await join()).text).toBe("abcd");
  });
  it("keeps only one publication in flight and releases a failed reservation", async () => {
    const { join, sync, publish, member, d, owner, file, usageRow } = await setup("One.txt", "abcd");
    const a = await join(),
      b = await join(member);
    await sync(a.ticket, 0, ['[4,[0,"5"]]']);
    const room = d.live!(JSON.stringify([owner.orgId, file.id, file.versionId]));
    const freeze = await room.run({ op: "freeze", at: 1, user: ADA, ticket: a.ticket });
    if (!("value" in freeze && "lease" in freeze.value)) throw Error();
    await expect(publish(a.ticket, 1)).rejects.toThrow();
    expect(await sync(b.ticket, 1, ['[5,[0,"!"]]'], member)).toMatchObject({ publishing: true, at: 1 });
    await room.run({ op: "finish", lease: freeze.value.lease, published: false });
    expect(await sync(b.ticket, 1, ['[5,[0,"!"]]'], member)).toMatchObject({ at: 2 });
    await d.db.prepare("UPDATE org_usage SET quota_bytes=4").run();
    await expect(publish(a.ticket, 2)).rejects.toThrow();
    expect(await sync(b.ticket, 2, [], member)).toMatchObject({ publishing: false });
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
  it("rechecks workspace membership even with a valid ticket", async () => {
    const { join, sync, publish, d } = await setup();
    const { ticket } = await join();
    d.filePrincipal = async () => null;
    await expect(sync(ticket)).rejects.toMatchObject({ code: "forbidden" });
    await expect(publish(ticket, 0)).rejects.toMatchObject({ code: "forbidden" });
  });
  it("safely declines non-text, mixed line endings and disabled service bindings", async () => {
    for (const [name, body] of [
      ["One.html", "plain"],
      ["Two.md", "one\ntwo\r\nthree"],
    ] as const)
      await expect((await setup(name, body)).join()).rejects.toThrow();
    const { join, d } = await setup();
    d.live = undefined;
    await expect(join()).rejects.toMatchObject({ code: "unavailable" });
  });
});
