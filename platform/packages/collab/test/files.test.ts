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
      { page: 2, surface: "slide" as const, region: { x: 10, y: 7, width: 250, height: 3000, rotation: 0 as const } },
      { page: 2, surface: "slide" as const },
      { timeMs: 0 },
      { timeMs: 37005 },
      { cell: { tab: 0, row: 131, column: 10 } },
      { paragraph: 100 },
      { source: { from: 0, to: 65536 } },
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
      "slide:0,0,1,1,0",
      "slide:4/region:0,0,1,1,90",
      "slide:0",
      "page:1/slide:2",
      "slide:2/time:100",
      "paragraph:0",
      "page:1/cell:0,1,1",
      "region:0,0,0,0,0",
      "source:22,22",
      "source:1,0",
      "source:0,65537",
      "source:4194304,4194305",
      "source:0",
      "source:3,44,7",
      "page:2/source:3,44",
      "url:example",
    ]) {
      expect(parseFileAnchor("version:" + v + "/" + path)).toBeNull();
    }
  });
});

describe("file rooms in the service", () => {
  function setup(grants: Map<string, FileGrant | null>, ttl?:number) {
    let t = 1_000_000;
    const asked: string[] = [];
    const server = new CollabServer({
      store: memoryStore(),
      now: () => t,
      ...(ttl===undefined?{}:{fileGrantTtlMs:ttl}),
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

  it("hides a revoked file's threads and comments on the next read by default", async () => {
    const grants = new Map<string, FileGrant | null>([[`${ada.id}:${FILE}`, reader]]);
    const { server } = setup(grants);
    const room = fileRoomId(FILE)!;
    const thread = await server.createThread(ada, room, { body: "note" });
    expect(await server.listThreads(ada, room)).toHaveLength(1);
    grants.clear();
    await expect(server.listThreads(ada, room)).rejects.toMatchObject({ code: "not_found" });
    await expect(server.getThread(ada, thread.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(server.addComment(ada, thread.id, "late")).rejects.toMatchObject({ code: "not_found" });
  });

  it("bounds an explicit read cache to ten seconds and always checks joins and writes", async () => {
    const grants = new Map<string, FileGrant | null>([[`${ada.id}:${FILE}`, reader]]);
    const { server, asked, advance } = setup(grants, 60_000);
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

describe("Files room lists", () => {
  it("pages without stale grants, filters notifications and checks membership separately on open", async () => {
    const store = memoryStore();
    const ids = Array.from({length: 211}, (_,i)=>"fil_"+String(i).padStart(20,"0"));
    const calls:number[]=[];
    const single:string[]=[];
    let visible = true;
    const server = new CollabServer({store,files:{
      async accessPage(p,page){
        expect(p.kind).toBe("person");
        calls.push(page.length);
        if (!visible) throw new Error("directory unavailable");
        return page.filter(id=>id!==ids[5]).map(id=>({id,role:"commenter",trashed:id===ids[7]}));
      },
      async access(p,id){
        single.push(p.kind);
        return null;
      }
    }});
    for (const id of ids) {
      const room = fileRoomId(id)!;
      await store.putRoom({orgId:ORG,id:room,metadata:{},permissions:{defaultAccess:"write",teams:{},principals:{},agentCeiling:"comment"},createdAt:1,createdBy:ada.id});
      await store.putNotification({orgId:ORG,id,roomId:room,kind:"thread",recipientId:bo.id,activity:[],createdAt:1,updatedAt:1});
    }
    const readable=await server.listRooms(bo);
    expect(readable).toHaveLength(210);
    expect(calls).toEqual([200,11]);
    expect(readable.find(r=>r.id===fileRoomId(ids[7]!))?.access).toBe("read");
    expect(readable.find(r=>r.id===fileRoomId(ids[8]!))?.access).toBe("comment");
    expect((await server.inbox(bo)).map(n=>n.id)).not.toContain(ids[5]);
    expect(calls).toEqual([200,11,50]);
    expect(single).toEqual([]);
    await expect(server.getRoom(bo,fileRoomId(ids[7]!)!)).rejects.toMatchObject({code:"not_found"});
    expect(single).toEqual(["person"]);
    visible=false;
    expect(await server.inbox(bo)).toEqual([]);
    expect(await server.listRooms(bo)).toEqual([]);
    expect(await server.listRooms(scout)).toEqual([]);
    expect(single.filter(k=>k==="agent")).toHaveLength(211);
  });
});
