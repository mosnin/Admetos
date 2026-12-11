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
