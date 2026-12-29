import { describe, expect, it, vi } from "vitest";
import { draftRefs, linkPath, parseLink, reviewAttachments, sendWithFiles } from "../src/pages/files/attachments";
import type { AdmetosClient } from "../src/client/port";
import type { DriveItem } from "../src/client/types";

const origin = "https://app.test",
  workspace = "org_team",
  person = "usr_owner",
  agent = "agt_writer01";
const version = "ver_" + "v".repeat(32),
  id = "fil_" + "a".repeat(32);
const item = { id, versionId: version, name: "private.md" } as DriveItem;
const path = linkPath({ id, workspace });
const latest = origin + path,
  pinned = origin + linkPath({ id, workspace, version });
function setup() {
  let live = false;
  const grant = vi.fn(async () => {
    live = true;
    return { share: { id: "grant1" } };
  });
  const revoke = vi.fn(async () => {
    live = false;
  });
  const client = {
    viewer: async () => ({ workspace: { id: workspace }, person: { id: person } }),
    agent: async () => ({ agent: { id: agent } }),
    driveFile: async () => ({ item }),
    driveShare: grant,
    driveUnshare: revoke,
    driveVersionAction: vi.fn(async () => {}),
    files: async () => ({ role: live ? "viewer" : "none", versionId: version, canShare: true, canPin: true, canCopy: true }),
  } as unknown as AdmetosClient;
  const ctx = { client, workspace, person, origin, agent };
  return { ctx, grant, revoke, set: (state: boolean) => (live = state) };
}
describe("embedded Files references", () => {
  it("retains safe citation coordinates when a pinned link is reviewed and sent", async () => {
    for (const at of [
      { line: 42 },
      { location: { kind: "worksheet" as const, name: "", number: 2, cell: { row: 13, column: 4 } } },
      { location: { kind: "slide" as const, number: 2 } },
      { location: { kind: "paragraph" as const, number: 3 } },
      { location: { kind: "page" as const, number: 45 } },
      { timeMs: 0, area: { x: 0, y: 13, width: 6725, height: 981 } },
      { timeMs: 1250, language: "en-GB", trackRevision: 2 },
      { timeMs: 1000, language: "fr", trackRevision: 1, trackStamp: "b".repeat(32) },
      { timeMs: 0, language: "zh", trackRevision: 1, trackStamp: "legacy" },
    ]) {
      const href = origin + linkPath({ id, workspace, version, at });
      expect(parseLink(href, origin, workspace)).toEqual({ workspace, id, version, at });
      const { ctx, set } = setup();
      set(true);
      const rows = await reviewAttachments(ctx, draftRefs(href, [], origin, workspace));
      expect(await sendWithFiles(ctx, href, rows, {}, async (s) => s)).toBe(href);
    }
    for (const other of [
      latest + "&area=1.2.3.4",
      latest + "&page=2",
      pinned + "&cell=1.4",
      pinned + "&worksheet=1&cell=0.0",
      pinned + "&worksheet=1&cell=25.16385",
      pinned + "&paragraph=1&time=0",
      pinned + "&slide=2&line=2",
      pinned + "&slide=2&slide=1",
      pinned + "&slide=1&worksheet=2",
      latest + "&line=25",
      pinned + "&line=3&line=5",
      pinned + "&area=5.5.10000.900",
      pinned + "&time=-1",
      pinned + "&time=2&line=4",
      pinned + "&area=1.2.0.6",
      pinned + "&area=8.1.2.9&language=fr",
      pinned + "&time=500&track=1",
      pinned + "&time=500&language=en&trackStamp=legacy",
      pinned + "&time=500&language=en&track=1&trackStamp=x",
      pinned + "&time=500&language=en&track=1&trackStamp=legacy&trackStamp=legacy",
      pinned + "&time=5&language=%20",
      pinned + "&line=two",
      pinned + "&line=0",
    ])
      expect(parseLink(other, origin, workspace)).toBeNull();
  });
  it("parses signed-in references, refusing ambiguous or untrusted metadata", () => {
    expect(parseLink(latest, origin, workspace)).toEqual({ id, workspace });
    expect(parseLink(pinned, origin, workspace)).toEqual({ id, workspace, version });
    for (const s of [
      "https://wrong.test" + path,
      "https://name@app.test" + path,
      latest + "&item=x",
      latest + "&return_to=https://other.test",
      latest + "#hi",
      latest + "&version=x",
      latest.replace("fil_", "fld_"),
    ])
      expect(parseLink(s, origin, workspace)).toBeNull();
  });
  it("preserves punctuation, includes separately picked latest alongside a pin, and sends no name", async () => {
    const { ctx, grant, set } = setup();
    set(true);
    const text = "Review " + pinned + ".";
    const refs = draftRefs(text, [{ item, pin: false }], origin, workspace);
    const rows = await reviewAttachments(ctx, refs);
    const sent = await sendWithFiles(ctx, text, rows, {}, async (s) => s);
    expect(sent).toEqual(text + "\n" + latest);
    expect(sent).not.toContain("private.md");
    expect(grant).not.toHaveBeenCalled();
  });
  it("refuses other workspaces, stale accounts, recipient changes, and stale pins", async () => {
    const { ctx } = setup();
    const refs = draftRefs("", [{ item, pin: true }], origin, workspace);
    for (const changed of [{ workspace: "org_two" }, { agent: "agt_other001" }, { person: "usr_other" }])
      await expect(reviewAttachments({ ...ctx, ...changed }, refs)).rejects.toThrow();
    await expect(reviewAttachments(ctx, [{ ...refs[0]!, pin: "old" }])).rejects.toThrow("changed");
  });
  it("rechecks access before a send, never silently grants, and rolls back a new grant on host failure", async () => {
    const { ctx, grant, revoke, set } = setup();
    set(true);
    const rows = await reviewAttachments(ctx, draftRefs(latest, [], origin, workspace));
    set(false);
    const post = vi.fn(async () => {
      throw new Error();
    });
    await expect(sendWithFiles(ctx, latest, rows, {}, post)).rejects.toThrow("Access changed");
    expect(post).not.toHaveBeenCalled();
    expect(grant).not.toHaveBeenCalled();
    await expect(sendWithFiles(ctx, latest, rows, { [latest]: "share" }, post)).rejects.toThrow("did not send");
    expect(post).toHaveBeenCalledOnce();
    expect(grant).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("grant1");
  });
});
