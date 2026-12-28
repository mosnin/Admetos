import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@admetos/contracts";
import { CollabServer, driveFileRooms, fileAnchor, fileRoomId, memoryStore, type Principal } from "@admetos/collab";
import { restore, share, trash, unshare, writeFile } from "../src/drive.js";
import { ADA, AGENT, BOB, CAROL, ORG, OTHER_AGENT, person, text, world } from "./harness.js";

/**
 * A Drive file's room (ADR 0073), end to end: the real collab service asking the real Drive core through the
 * binding it is given in production (`DriveStore.roomAccess`, here `driveService(...).roomAccess`).
 */
function rooms() {
  const w = world();
  const events: EventEnvelope[] = [];
  const collab = new CollabServer({ store: memoryStore(), files: driveFileRooms(w.service), events: { publish: async (e) => void events.push(...e) }, now: () => w.clock.t, fileGrantTtlMs: 10_000 });
  const who = (id: string, kind: "person" | "agent" = "person", role: "owner" | "admin" | "member" = "member"): Principal => ({ orgId: ORG, id, kind, name: id, ...(kind === "person" ? { role } : {}) });
  return { w, collab, events, who };
}

const join = (c: CollabServer, p: Principal, room: string, conn = `c_${p.id}`) => c.message(p, room, { t: "join", connectionId: conn, presence: {} });

describe("a file's room", () => {
  it("opens for whoever the file is shared with, and they see each other", async () => {
    const { w, collab, who } = rooms();
    const f = await writeFile(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, name: "brief.txt", bytes: text("v1") });
    const room = fileRoomId(f.id)!;
    await expect(join(collab, who(ADA), room)).rejects.toMatchObject({ code: "not_found" });
    await share(w.drive, person(BOB), f.id, { grantee: { kind: "person", userId: ADA }, role: "viewer" });
    expect(await join(collab, who(BOB), room)).toMatchObject({ t: "joined", others: [] });
    const seen = await join(collab, who(ADA), room);
    expect(seen).toMatchObject({ t: "joined", others: [{ principalId: BOB }] });
    await expect(collab.createThread(who(ADA),room,{body:"Read only"})).rejects.toMatchObject({code:"forbidden"});
    await share(w.drive, person(BOB), f.id, { grantee: { kind: "person", userId: ADA }, role: "commenter" });
    await expect(writeFile(w.drive,person(ADA),{name:f.name,bytes:text("No"),replaceFileId:f.id})).rejects.toMatchObject({code:"forbidden"});
    const t = await collab.createThread(who(ADA), room, { body: "Looks right" });
    expect(t.comments[0]!.body).toBe("Looks right");
    // A room is made once, by the first to open it; nobody may make or reconfigure one by hand.
    await expect(collab.createRoom(who(BOB), { id: room })).rejects.toMatchObject({ code: "conflict" });
    await expect(collab.updateRoom(who(BOB), room, { permissions: { defaultAccess: "write" } })).rejects.toMatchObject({ code: "forbidden" });
    await expect(collab.deleteRoom(who(ADA, "person", "owner"), room)).rejects.toMatchObject({ code: "forbidden" });
    // An owner the file was never shared with does not learn the room exists.
    await expect(collab.getRoom(who(CAROL, "person", "owner"), room)).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses the next write once the share ends, and reads within the grant's lifetime", async () => {
    const { w, collab, who } = rooms();
    const f = await writeFile(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, name: "brief.txt", bytes: text("v1") });
    const room = fileRoomId(f.id)!;
    const s = await share(w.drive, person(BOB), f.id, { grantee: { kind: "person", userId: ADA }, role: "editor" });
    const t = await collab.createThread(who(ADA), room, { body: "First" });
    await unshare(w.drive, person(BOB), s.shareId);
    // Writes always ask Drive again.
    await expect(collab.addComment(who(ADA), t.id, "Second")).rejects.toMatchObject({ code: "not_found" });
    await expect(collab.createThread(who(ADA), room, { body: "Again" })).rejects.toMatchObject({ code: "not_found" });
    await expect(join(collab, who(ADA), room)).rejects.toMatchObject({ code: "not_found" });
    // Reads stop once the short grant has lapsed, at the latest.
    w.clock.t += 10_001;
    await expect(collab.listThreads(who(ADA), room)).rejects.toMatchObject({ code: "not_found" });
    expect(await collab.listRooms(who(ADA))).toEqual([]);
    expect((await collab.listThreads(who(BOB), room)).map((x) => x.comments.length)).toEqual([1]);
  });

  it("lets an agent in only as far as the file reaches it", async () => {
    const { w, collab, who } = rooms();
    const f = await writeFile(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, name: "brief.txt", bytes: text("v1") });
    const room = fileRoomId(f.id)!;
    await collab.createThread(who(BOB), room, { body: `Can @[Writer](${AGENT.id}) take a look?` });
    // No share: the agent cannot join, read or post, and a mention does not reach it.
    await expect(join(collab, who(AGENT.id, "agent"), room)).rejects.toMatchObject({ code: "not_found" });
    await expect(collab.listThreads(who(AGENT.id, "agent"), room)).rejects.toMatchObject({ code: "not_found" });
    expect(await collab.inbox(who(AGENT.id, "agent"))).toEqual([]);
    await share(w.drive, person(BOB), f.id, { grantee: { kind: "agent", agentId: AGENT.id }, role: "commenter" });
    expect(await join(collab, who(AGENT.id, "agent"), room)).toMatchObject({ t: "joined" });
    await collab.createThread(who(AGENT.id, "agent"), room, { body: "Read it" });
    // Another agent the file was not shared with stays out.
    await expect(collab.createThread(who(OTHER_AGENT.id, "agent"), room, { body: "Me too" })).rejects.toMatchObject({ code: "not_found" });
    // The person who shared it cannot lend the agent more: an agent never writes the document through a room.
    await expect(collab.message(who(AGENT.id, "agent"), room, { t: "update", connectionId: "conn1", update: "AAA=" })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("closes to new comments while the file is in the trash, and opens again when it is restored", async () => {
    const { w, collab, who } = rooms();
    const f = await writeFile(w.drive, person(ADA), { name: "plan.txt", bytes: text("v1") });
    const room = fileRoomId(f.id)!;
    const t = await collab.createThread(who(BOB), room, { body: "On it" });
    await trash(w.drive, person(ADA), f.id);
    await expect(collab.addComment(who(BOB), t.id, "More")).rejects.toMatchObject({ code: "forbidden" });
    await expect(collab.createThread(who(CAROL), room, { body: "Hello" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(collab.setResolved(who(BOB), t.id, true)).rejects.toMatchObject({ code: "forbidden" });
    expect((await collab.listThreads(who(BOB), room))[0]!.comments.map((c) => c.body)).toEqual(["On it"]);
    await restore(w.drive, person(ADA), f.id);
    await collab.addComment(who(BOB), t.id, "Back");
  });

  it("keeps a comment on version 1 with version 1 after version 2 is uploaded", async () => {
    const { w, collab, who } = rooms();
    const f = await writeFile(w.drive, person(ADA), { name: "deck.pdf", bytes: text("v1") });
    const room = fileRoomId(f.id)!;
    const v1 = f.versionId;
    const t = await collab.createThread(who(ADA), room, { body: "Slide 3 is off", anchor: fileAnchor(v1, 3) });
    const v2 = await writeFile(w.drive, person(ADA), { name: "deck.pdf", bytes: text("v2"), replaceFileId: f.id });
    expect(v2.version).toBe(2);
    expect(v2.versionId).not.toBe(v1);
    const [after] = await collab.listThreads(who(BOB), room);
    expect(after).toMatchObject({ id: t.id, anchor: fileAnchor(v1, 3) });
    // Both versions take comments; a version the file never had does not.
    await collab.createThread(who(BOB), room, { body: "Better", anchor: fileAnchor(v2.versionId) });
    await collab.createThread(who(BOB), room, { body: "Still on 1", anchor: fileAnchor(v1) });
    await expect(collab.createThread(who(BOB), room, { body: "?", anchor: fileAnchor("ver_0000000000000000000000") })).rejects.toMatchObject({ code: "invalid" });
    await expect(collab.createThread(who(BOB), room, { body: "?", anchor: "line 4" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("publishes its comments about the file, so the Graph puts the discussion on it", async () => {
    const { w, collab, events, who } = rooms();
    const f = await writeFile(w.drive, person(ADA), { name: "plan.txt", bytes: text("v1") });
    await collab.createThread(who(ADA), fileRoomId(f.id)!, { body: "Secret words" });
    const comment = events.find((e) => e.type === "com.admetos.collab.comment.created")!;
    expect(comment.subject).toBe(f.urn);
    expect(JSON.stringify(comment.data)).not.toContain("Secret");
    expect(events.find((e) => e.type === "com.admetos.collab.room.created")?.subject).toBe(f.urn);
  });
});
