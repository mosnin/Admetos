import { describe, expect, it } from "vitest";
import { CollabServer } from "../src/server.js";
import { memoryStore } from "../src/store.js";
import { fileAnchor, fileIdOfRoom, fileRoomId, parseFileAnchor, type FileGrant } from "../src/files.js";
import { ROOM_ID_PATTERN } from "../src/rooms.js";
import { ada, bo, ORG, owner, scout } from "./helpers.js";

const FILE = "fil_AbCdEfGh12345678XyZ";

describe("file room ids", () => {
  it("map a file id to a room id and back, one to one", () => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for (let n = 0; n < 500; n++) {
      const len = 16 + (n % 25);
      let rest = "";
      for (let i = 0; i < len; i++) rest += alphabet[(n * 31 + i * 17 + ((n * i) % 7)) % alphabet.length];
      const id = `fil_${rest}`;
      const room = fileRoomId(id)!;
      expect(room).toMatch(ROOM_ID_PATTERN);
      expect(fileIdOfRoom(room)).toBe(id);
    }
    expect(fileRoomId("fil_aaaaaaaaaaaaaaaa")).not.toBe(fileRoomId("fil_aaaaaaaaaaaaaaaA"));
  });

  it("refuse anything they would not make", () => {
    expect(fileRoomId("fld_AbCdEfGh12345678")).toBeNull();
    expect(fileIdOfRoom("work-abc")).toBeNull();
    const room = fileRoomId("fil_abcdefgh12345678")!;
    expect(room).toBe("file-abcdefgh12345678-0000");
    expect(fileIdOfRoom("file-abcdefgh12345678-1000")).toBe("fil_Abcdefgh12345678");
    // A capital on a digit, a mask of the wrong length, or bits past the end would be a second name.
    expect(fileIdOfRoom("file-1bcdefgh12345678-1000")).toBeNull();
    expect(fileIdOfRoom("file-abcdefgh12345678-000")).toBeNull();
    expect(fileIdOfRoom("file-abcdefgh12345678a-00002")).toBeNull();
    expect(fileIdOfRoom("file-abcdefgh12345678a-00001")).toBe("fil_abcdefgh12345678A");
  });

  it("anchor to a version and a page", () => {
    const v = "ver_0123456789abcdefABCD";
    expect(parseFileAnchor(fileAnchor(v))).toEqual({ versionId: v });
    expect(parseFileAnchor(fileAnchor(v, 12))).toEqual({ versionId: v, page: 12 });
    expect(parseFileAnchor(`version:${v}/page:0`)).toBeNull();
    expect(() => fileAnchor(v, 0)).toThrow();
  });
  it("bounds file review positions and rejects mixed or noncanonical targets", () => {
    const v = "ver_0123456789abcdefABCD";
    for (const location of [
      { page: 17, region: { x: 1500, y: 0, width: 8500, height: 5000, rotation: 90 as const } },
      { timeMs: 0 },
      { timeMs: 37005 },
      { cell: { tab: 0, row: 131, column: 10 } },
      { paragraph: 100 },
    ])
      expect(parseFileAnchor(fileAnchor(v, location))).toEqual({ versionId: v, ...location });
    for (const path of [
      "page:1/time:2",
      "cell:0,0,-1",
      "cell:1,2",
      "time:001",
      "time:604800001",
      "region:9999,0,2,2,0",
      "region:0,0,1,1,50",
      "paragraph:0",
      "page:1/cell:0,1,1",
      "region:0,0,0,0,0",
      "url:example",
    ]) {
      expect(parseFileAnchor("version:" + v + "/" + path)).toBeNull();
    }
  });
});

describe("file rooms in the service", () => {
  function setup(grants: Map<string, FileGrant | null>) {
    let t = 1_000_000;
    const asked: string[] = [];
    const server = new CollabServer({
      store: memoryStore(),
      now: () => t,
      files: {
        async access(p, fileId) {
          asked.push(p.id);
          return grants.get(`${p.id}:${fileId}`) ?? null;
        },
      },
    });
    return { server, asked, advance: (ms: number) => (t += ms) };
  }
  const reader: FileGrant = { role: "commenter", trashed: false, versionIds: [] };

  it("answers as missing without Drive, and a file room is never made by hand", async () => {
    const plain = new CollabServer({ store: memoryStore() });
    const room = fileRoomId(FILE)!;
    await expect(plain.createRoom(owner, { id: room, permissions: { defaultAccess: "write" } })).rejects.toMatchObject({ code: "not_found" });
    await expect(plain.listThreads(owner, room)).rejects.toMatchObject({ code: "not_found" });
  });

  it("ignores the workspace role: an owner Drive does not let read the file sees nothing", async () => {
    const { server } = setup(new Map([[`${ada.id}:${FILE}`, reader]]));
    const room = fileRoomId(FILE)!;
    await server.createThread(ada, room, { body: `ping @[Bo](${bo.id}) and @[Scout](${scout.id})` });
    await expect(server.getRoom(owner, room)).rejects.toMatchObject({ code: "not_found" });
    expect(await server.listRooms(owner)).toEqual([]);
    // Mentions reach only whoever Drive lets read the file.
    expect(await server.inbox(bo)).toEqual([]);
    expect(await server.inbox(scout)).toEqual([]);
  });

  it("reuses Drive's answer for reads only briefly, and asks again on every join and write", async () => {
    const grants = new Map<string, FileGrant | null>([[`${ada.id}:${FILE}`, reader]]);
    const { server, asked, advance } = setup(grants);
    const room = fileRoomId(FILE)!;
    await server.listThreads(ada, room);
    await server.listThreads(ada, room);
    expect(asked).toHaveLength(1);
    await server.message(ada, room, { t: "join", connectionId: "conn1", presence: {} });
    await server.createThread(ada, room, { body: "hi" });
    expect(asked).toHaveLength(3);
    grants.set(`${ada.id}:${FILE}`, null);
    await server.listThreads(ada, room);
    advance(10_001);
    await expect(server.listThreads(ada, room)).rejects.toMatchObject({ code: "not_found" });
    expect(ORG).toBe(ada.orgId);
  });

  it("hands out a file room's live feed for two minutes at a time, and only to a reader", async () => {
    const grants: { ttl?: number }[] = [];
    const server = new CollabServer({
      store: memoryStore(),
      tokens: { issueSubscribeToken: async (g) => (grants.push({ ttl: g.ttlSeconds }), { token: "t", expiresAt: 0 }) },
      files: { access: async (p) => (p.id === ada.id ? reader : null) },
    });
    const room = fileRoomId(FILE)!;
    await server.issueToken(ada, room, "c1");
    await expect(server.issueToken(bo, room, "c2")).rejects.toMatchObject({ code: "not_found" });
    expect(grants).toEqual([{ ttl: 120 }]);
  });
});
