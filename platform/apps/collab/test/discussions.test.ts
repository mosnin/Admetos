import { describe, expect, it } from "vitest";
import { COLLAB_AUDIENCE, fileRoomId } from "@admetos/collab";
import { mockIssuer, orgClaim } from "@admetos/conformance";
import type { McpPrincipal } from "@admetos/sdk/mcp";
import { activityOutput, commentsInput, commentsOutput, discussions, threadsInput, threadsOutput } from "../src/discussions.js";
import { collabHarness } from "./harness.js";
import { principalVerifier } from "../src/verify.js";

const orgId = "org_design";
const person = { id: "usr_owner", orgId, role: "owner" as const, kind: "person" as const };
const member: McpPrincipal = {
  id: "usr_reader", kind: "person", scopes: ["collab:read", "collab:inbox"], clientId: "cl_demo", tokenId: "jti",
  org: { id: orgId, slug: "design", role: "member", name: "Design" },
};
const scout: McpPrincipal = { ...member, id: "agt_scout0001", kind: "agent", org: { ...member.org, role: "agent" } };
const file = "fil_AbCdEfGh12345678XyZ";
const ref = "drive:" + file;

describe("bounded Collab MCP projections", () => {
  it("paginates equal timestamps, clips long text and excludes deleted comments and private fields", async () => {
    const { rooms, d1, raw } = collabHarness();
    const api = discussions(d1);
    const room = "design";
    await rooms.createRoom(person, { id: room, metadata: { title: "private metadata" } });
    const oldest = await rooms.createThread(person, room, { body: "first" });
    const other = await rooms.createThread(person, room, { body: "second" });
    const t = await rooms.createThread(person, room, { body: "third" });
    const removed = await rooms.addComment(person, t.id, "removed");
    await rooms.deleteComment(person, removed.id);
    const long = await rooms.addComment(person, t.id, "🧭".repeat(4100));
    const counts = () => raw.prepare("select total_changes() as n").get();
    const before = counts();
    const a = threadsOutput.parse(await api.threads(member, { room, limit: 2 }));
    expect(a.threads.map(row => row.id)).toEqual([t.id, other.id]);
    const b = threadsOutput.parse(await api.threads(member, { room, limit: 2, before: a.next }));
    expect(b.threads.map(row => row.id)).toEqual([oldest.id]);
    expect(b.next).toBeUndefined();
    const first = commentsOutput.parse(await api.comments(member, { room, thread: t.id, limit: 1 }));
    expect(first.comments).toEqual([{
      id: long.id, authorKind: "person", text: "🧭".repeat(4096), clipped: true, createdAt: long.createdAt, editedAt: null,
    }]);
    const second = commentsOutput.parse(await api.comments(member, { room, thread: t.id, limit: 1, before: first.next }));
    expect(second.comments.map(c => c.text)).toEqual(["third"]);
    expect(second.next).toBeUndefined();
    expect(JSON.stringify([a, b, first, second])).not.toMatch(/removed|private metadata|subscribers|reactions|authorId|usr_owner/);
    expect(counts()).toEqual(before);
    expect(threadsInput.safeParse({ room, limit: 26 }).success).toBe(false);
    expect(commentsInput.safeParse({ room, thread: t.id, before: { createdAt: 0, id: "*" } }).success).toBe(false);
  });

  it("re-evaluates team and agent rights, recipient and workspace on every read", async () => {
    const { rooms, d1 } = collabHarness();
    const api = discussions(d1);
    const room = "planning";
    const viewer = { ...member, org: { ...member.org, teams: ["designers"] } };
    await rooms.createRoom(person, { id: room });
    const t = await rooms.createThread(person, room, { body: `Please check @[Reader](${member.id}) and @[Scout](${scout.id})` });
    // Restrict after delivery. Collab cannot infer the teams of a mention target.
    await rooms.updateRoom(person, room, { permissions: {
      defaultAccess: "none", teams: { designers: "read" }, principals: { [scout.id]: "comment" }, agentCeiling: "read",
    } });
    await rooms.triggerNotification({ orgId, recipientId: member.id, kind: "$approval", data: { title: "private" } });
    const msg = { room, thread: t.id };
    await expect(api.comments(member, msg)).rejects.toThrow("Room unavailable");
    await expect(api.comments(viewer, msg)).resolves.toMatchObject({ comments: [{ id: t.comments[0]!.id }] });
    expect(activityOutput.parse(await api.activity(viewer)).notifications).toEqual([{ ...msg, updatedAt: t.createdAt, mentioned: true, unread: true }]);
    expect((await api.activity(member)).notifications).toEqual([]);
    expect((await api.activity(scout)).notifications).toHaveLength(1);
    for (const reader of [viewer, scout]) {
      const foreign = { ...reader, org: { ...reader.org, id: "org_other" } };
      await expect(api.comments(foreign, msg)).rejects.toThrow("Room unavailable");
      expect((await api.activity(foreign)).notifications).toEqual([]);
    }
    await rooms.updateRoom(person, room, { permissions: { defaultAccess: "read", agentCeiling: "none" } });
    await expect(api.threads(scout, { room })).rejects.toThrow("Room unavailable");
    expect((await api.activity(scout)).notifications).toEqual([]);
    await rooms.createRoom(person, { id: "another" });
    expect((await api.comments(viewer, { room: "another", thread: t.id })).comments).toEqual([]);
  });

  it("never creates a Drive room, checks file access as the actual principal and stops on revocation", async () => {
    const { rooms, store, d1, grants, files } = collabHarness();
    const room = fileRoomId(file)!;
    const api = discussions(d1, files);
    const grant = [orgId, member.kind, member.id, file].join("/");
    grants.add(grant);
    await expect(api.threads(member, { room: ref })).rejects.toThrow("Room unavailable");
    expect(await store.getRoom(orgId, room)).toBeNull();
    grants.add([orgId, person.kind, person.id, file].join("/"));
    const t = await rooms.createThread(person, room, { body: `@[Reader](${member.id}) a file comment` });
    expect((await api.threads(member, { room: ref })).threads.map(x => x.id)).toEqual([t.id]);
    expect((await api.activity(member)).notifications.map(x => x.room)).toEqual([room]);
    await expect(api.threads(scout, { room })).rejects.toThrow("Room unavailable");
    await expect(discussions(d1).threads(member, { room })).rejects.toThrow("Room unavailable");
    grants.delete(grant);
    await expect(api.threads(member, { room })).rejects.toThrow("Room unavailable");
    expect((await api.activity(member)).notifications).toEqual([]);
  });

  it("separates the REST and product audiences and requires the MCP permit", async () => {
    const { issuer, jwks, accessToken } = await mockIssuer();
    const { service } = collabHarness({ issuer, jwks });
    const rest = principalVerifier({ issuer, jwks });
    for (const audience of [COLLAB_AUDIENCE, "urn:admetos:app:collab"]) {
      const token = await accessToken({ audience, sub: member.id, org: orgClaim(orgId, "member"), scope: "collab:read" });
      const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
      const url = service.manifest.mcp.url;
      expect((await service.fetch(new Request(url, { method: "POST", headers, body: "{}" }))).status).toBe(401);
      expect(!!(await rest(new Request("https://collab.admetos.org/v1/inbox", { headers })))).toBe(audience === COLLAB_AUDIENCE);
    }
  });
});
