// The preview names a person it shares with the way the worker does (toDriveShare, worker/shapes.ts): from the
// members list, so the share sheet shows "Cleo Park" with her access, never her user id.
import { describe, expect, it } from "vitest";
import { fakeClient } from "../src/client/fake";

describe("a share with a person in the preview", () => {
  it("is named from the members list", async () => {
    const c = fakeClient("org", { latencyMs: 0 });
    const { share } = await c.driveShare("fl_q4", { kind: "person", id: "usr_cleo" }, "viewer");
    expect(share.name).toBe("Cleo Park");
    const detail = await c.driveFile("fl_q4");
    expect(detail.shares.map((s) => [s.name, s.role])).toContainEqual(["Cleo Park", "viewer"]);
  });
});
