import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { d1Store } from "../src/cloudflare.js";
import { memoryStore, type CollabStore } from "../src/store.js";
import { RoomClient, memoryConnection } from "../src/client.js";
import { CollabServer } from "../src/server.js";
import { memoryProvider } from "@admetos/sdk/realtime";
import { RoomPermissions } from "../src/rooms.js";
import { ada, bo, fakeD1, setup } from "./helpers.js";

const adapters: [string, () => CollabStore][] = [
  ["memory", memoryStore],
  ["d1", () => d1Store(fakeD1())],
];

describe.each(adapters)("CollabStore contract: %s", (_name, make) => {
  it("keeps rooms per org", async () => {
    const s = make();
    const room = { orgId: "o1", id: "r", permissions: RoomPermissions.parse({}), metadata: { a: "b" }, createdAt: 1, createdBy: "usr_a" };
    await s.putRoom(room);
    await s.putRoom({ ...room, orgId: "o2" });
    expect(await s.getRoom("o1", "r")).toEqual(room);
    expect((await s.listRooms("o1")).length).toBe(1);
    await s.putRoom({ ...room, metadata: { a: "c" } });
    expect((await s.getRoom("o1", "r"))!.metadata).toEqual({ a: "c" });
    await s.deleteRoom("o1", "r");
    expect(await s.getRoom("o1", "r")).toBeNull();
    expect(await s.getRoom("o2", "r")).not.toBeNull();
  });

  it("keeps updates in order and compacts", async () => {
    const s = make();
    await s.appendUpdate("o", "r", new Uint8Array([1, 2]));
    await s.appendUpdate("o", "r", new Uint8Array([3]));
    expect((await s.loadUpdates("o", "r")).map((u) => [...u])).toEqual([[1, 2], [3]]);
    await s.replaceUpdates("o", "r", new Uint8Array([9]));
    expect((await s.loadUpdates("o", "r")).map((u) => [...u])).toEqual([[9]]);
    expect(await s.loadUpdates("o", "other")).toEqual([]);
  });

  it("keeps threads, comments, notifications and versions", async () => {
    const s = make();
    const t = { orgId: "o", roomId: "r", id: "th_1", metadata: {}, resolved: false, subscribers: ["a"], unsubscribed: [], createdAt: 1, createdBy: "a", updatedAt: 1 };
    await s.putThread(t);
    await s.putThread({ ...t, id: "th_2", createdAt: 2 });
    expect((await s.listThreads("o", "r")).map((x) => x.id)).toEqual(["th_1", "th_2"]);
    const c = { orgId: "o", roomId: "r", threadId: "th_1", id: "cm_1", authorId: "a", authorKind: "person" as const, body: "hi", mentions: [], reactions: [], createdAt: 1 };
    await s.putComment(c);
    await s.putComment({ ...c, body: "edited" });
    expect((await s.listComments("o", "th_1")).map((x) => x.body)).toEqual(["edited"]);
    await s.deleteThread("o", "th_1");
    expect(await s.getComment("o", "cm_1")).toBeNull();
    for (const [id, at] of [["n1", 5], ["n2", 9], ["n3", 7]] as const) {
      await s.putNotification({ orgId: "o", id, recipientId: "a", kind: "thread", roomId: "r", activity: [], createdAt: at, updatedAt: at });
    }
    expect((await s.listNotifications("o", "a", 2)).map((n) => n.id)).toEqual(["n2", "n3"]);
    await s.putVersion({ orgId: "o", roomId: "r", id: "v1", createdAt: 1, createdBy: "a", state: new Uint8Array([4, 5]) });
    expect([...(await s.getVersion("o", "r", "v1"))!.state]).toEqual([4, 5]);
    expect((await s.listVersions("o", "r")).map((v) => v.id)).toEqual(["v1"]);
    await s.deleteRoom("o", "r");
    expect(await s.listThreads("o", "r")).toEqual([]);
    expect(await s.listVersions("o", "r")).toEqual([]);
    expect(await s.listNotifications("o", "a", 10)).toEqual([]);
  });

  it("serves a room that two clients edit, and a fresh server reloads it", async () => {
    const store = make();
    const { server, realtime } = setup({ store });
    await server.createRoom(ada, { id: "d" });
    const a = new RoomClient(memoryConnection(server, ada, realtime), "d", { heartbeatMs: 0 });
    const b = new RoomClient(memoryConnection(server, bo, realtime), "d", { heartbeatMs: 0 });
    await a.connect();
    await b.connect();
    a.doc.getText("t").insert(0, "from a");
    await a.flush();
    b.doc.getText("t").insert(0, "b says ");
    await b.flush();
    const fresh = new CollabServer({ store, realtime: memoryProvider() });
    expect(await fresh.documentJSON(ada, "d")).toEqual({ t: "b says from a" });
    const d = new Y.Doc();
    expect(d.getText("t").toString()).toBe("");
  });
});
