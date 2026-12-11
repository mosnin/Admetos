import { describe, expect, it } from "vitest";
import { RoomPermissions, accessFor, roomChannel } from "../src/rooms.js";
import { ada, bo, mallory, owner, scout, ORG } from "./helpers.js";

const room = (p: unknown) => ({ orgId: ORG, permissions: RoomPermissions.parse(p) });

describe("accessFor", () => {
  it("gives another org nothing, whatever the room says", () => {
    expect(accessFor(mallory, room({ defaultAccess: "write", principals: { usr_mal: "write" } }))).toBe("none");
  });
  it("uses the default, raised by a team, overridden by an explicit grant", () => {
    const r = room({ defaultAccess: "read", teams: { tm_design: "write" }, principals: { usr_bo: "none" } });
    expect(accessFor(ada, r)).toBe("write");
    expect(accessFor(bo, r)).toBe("none");
    expect(accessFor({ ...bo, id: "usr_cy" }, r)).toBe("read");
  });
  it("lets an explicit grant lower a team grant", () => {
    expect(accessFor(ada, room({ teams: { tm_design: "write" }, principals: { usr_ada: "read" } }))).toBe("read");
  });
  it("gives owners and admins write", () => {
    expect(accessFor(owner, room({ defaultAccess: "none", principals: { usr_own: "none" } }))).toBe("write");
  });
  it("caps agents at the room's agent ceiling", () => {
    expect(accessFor(scout, room({ defaultAccess: "write" }))).toBe("comment");
    expect(accessFor(scout, room({ defaultAccess: "write", agentCeiling: "write" }))).toBe("write");
    expect(accessFor(scout, room({ defaultAccess: "write", agentCeiling: "none" }))).toBe("none");
    expect(accessFor({ ...scout, role: "owner" } as never, room({ defaultAccess: "read" }))).toBe("read");
  });
  it("names an org-scoped realtime channel", () => {
    expect(roomChannel(ORG, "doc-1")).toBe("org:org_acme:collab:doc-1");
  });
});

describe("mentions and agent URNs", () => {
  it("splits a body into text and mentions, and names agents by URN", async () => {
    const { splitMentions, mentionToken } = await import("../src/mentions.js");
    const { principalUrn } = await import("../src/rooms.js");
    expect(splitMentions(`Hi ${mentionToken("Scout", "agt_scout")}, see this`)).toEqual([{ text: "Hi " }, { name: "Scout", id: "agt_scout" }, { text: ", see this" }]);
    expect(splitMentions("plain")).toEqual([{ text: "plain" }]);
    expect(principalUrn("agt_scout")).toBe("urn:admetos:govern:agent:agt_scout");
    expect(principalUrn("res_0123456789abcdefghijklmnop")).toBe("urn:admetos:agents:resident:res_0123456789abcdefghijklmnop");
    expect(principalUrn("usr_ada")).toBeNull();
  });
});
