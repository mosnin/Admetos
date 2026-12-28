// Collaboration through the port, over the real collab service in memory: discussions with mentions of
// people and agents, reactions, resolve, presence, the inbox, and the sheets drawing it. Offline and
// deterministic: the clock is pinned and the service runs in process.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { collabClient, roomIdFor, type Subject, withMentions } from "../src/client/collab";
import { memoryCollab } from "../src/client/collab-memory";
import { FAKE_NOW, fakeClient } from "../src/client/fake";
import { Discussion, InboxBell, PresenceStack } from "../src/components/collab";
import { CollabProvider } from "../src/lib/collab";
import { DataProvider } from "../src/lib/data";

const ME = { id: "usr_ada", name: "Ada Okafor" };
const clock = () => FAKE_NOW;
const deploy: Subject = { kind: "approval", id: "apr_01jq8x2m4n6p8r0t2v4x6z8b0f", title: "Deploy northwind/web" };

describe("collab port", () => {
  it("gives every record a stable room id the service accepts", () => {
    expect(roomIdFor({ kind: "agent", id: "agt_01scout" })).toBe("agent-agt_01scout");
    const work = roomIdFor({ kind: "work", id: "urn:admetos:operate:task:tk_9912" });
    expect(work).toMatch(/^work-[0-9a-f]{16}$/);
    expect(roomIdFor({ kind: "work", id: "urn:admetos:operate:task:tk_9912" })).toBe(work);
    expect(roomIdFor({ kind: "work", id: "urn:admetos:operate:task:tk_9913" })).not.toBe(work);
  });

  it("puts a Drive file in the file's own room, and a thread on the version it was started on", async () => {
    const file: Subject = { kind: "file", id: "fil_Q4updateAbCdEf0123", title: "Q4 update.md", anchor: "version:ver_V1aaaaaaaaaaaaaaaa" };
    expect(roomIdFor(file)).toBe("file-q4updateabcdef0123-10510");
    let readers = 0;
    let canComment = false;
    const m = memoryCollab({ me: ME, clock, files: { access: async () => (readers++, { role: canComment ? "commenter" : "viewer", trashed: false, versionIds: ["ver_V1aaaaaaaaaaaaaaaa", "ver_V2aaaaaaaaaaaaaaaa"] }) } });
    const port = collabClient(m.transport, ME.id);
    await expect(port.start(file,"Restricted comment")).rejects.toMatchObject({status:403});
    canComment = true;
    await port.start(file, "Second paragraph is stale");
    const [t] = await port.threads({ ...file, anchor: "version:ver_V2aaaaaaaaaaaaaaaa" });
    expect(t!.anchor).toBe("version:ver_V1aaaaaaaaaaaaaaaa");
    expect(readers).toBeGreaterThan(0);
    // The inbox takes a mention on a file back to the file.
    const bo = collabClient(m.as(m.principal("usr_bo", "person", "Bo")), "usr_bo");
    await bo.reply(t!.id, "@[Ada Okafor](usr_ada) fixed");
    expect((await port.inbox()).items[0]).toMatchObject({ kind: "mention", subject: { kind: "file", id: file.id } });
  });

  it("turns picked names into mention tokens and leaves typed ones as text", () => {
    const body = withMentions("@Scout and @Ben Ito, and @Nobody", [
      { id: "agt_01scout", kind: "agent", name: "Scout" },
      { id: "usr_ben", kind: "person", name: "Ben Ito" },
    ]);
    expect(body).toBe("@[Scout](agt_01scout) and @[Ben Ito](usr_ben), and @Nobody");
  });

  it("starts, replies, reacts and resolves, and an agent mention reaches the agent", async () => {
    const m = memoryCollab({ me: ME, clock });
    const port = collabClient(m.transport, ME.id);
    let changes = 0;
    port.onChange(() => changes++);
    expect(await port.threads(deploy)).toEqual([]);

    await port.start(deploy, withMentions("@Scout check the canary first", [{ id: "agt_01scout", kind: "agent", name: "Scout" }]));
    const [t] = await port.threads(deploy);
    expect(t!.comments[0]!.author).toEqual({ id: "usr_ada", kind: "person", name: "Ada Okafor" });

    const scout = collabClient(m.as(m.principal("agt_01scout", "agent", "Scout")), "agt_01scout");
    const inbox = await scout.inbox();
    expect(inbox.unread).toBe(1);
    expect(inbox.items[0]).toMatchObject({ kind: "mention", subject: { kind: "approval", id: deploy.id } });
    await scout.reply(t!.id, `${"@[Ada Okafor](usr_ada)"} canary is green.`);

    await port.react(t!.comments[0]!.id, "👍", true);
    await port.resolve(t!.id, true);
    const [after] = await port.threads(deploy);
    expect(after!.resolved).toBe(true);
    expect(after!.comments.map((c) => c.author.name)).toEqual(["Ada Okafor", "Scout"]);
    expect(after!.comments[0]!.reactions).toEqual([{ emoji: "👍", count: 1, mine: true }]);
    expect(changes).toBe(3);

    const mine = await port.inbox();
    expect(mine.unread).toBe(1);
    expect(mine.items[0]).toMatchObject({ kind: "mention", by: { id: "agt_01scout" } });
    await port.markRead("all");
    expect((await port.inbox()).unread).toBe(0);
  });

  it("hears who else is on a record and stops when it leaves", async () => {
    const m = memoryCollab({ me: ME, clock, scenario: "org" });
    const port = collabClient(m.transport, ME.id);
    const peers = await new Promise<string[]>((resolve) => {
      const leave = port.watch(deploy, (p) => {
        leave();
        resolve(p.map((w) => `${w.kind}:${w.name}`).sort());
      });
    });
    expect(peers).toEqual(["agent:Atlas", "person:Ben Ito"]);
  });

  it("the preview inbox carries mentions and an approval a product asked for", async () => {
    const m = memoryCollab({ me: ME, clock, scenario: "org" });
    const { items, unread } = await collabClient(m.transport, ME.id).inbox();
    expect(unread).toBe(items.length);
    expect(items.map((n) => n.kind).sort()).toEqual(["approval", "mention", "mention", "reply"]);
    expect(items.find((n) => n.kind === "approval")!.subject).toMatchObject({ kind: "approval", id: "apr_01jq8x2m4n6p8r0t2v4x6z8b0d" });
  });

  it("a new account has nothing seeded", async () => {
    const m = memoryCollab({ me: ME, clock, scenario: "new" });
    expect((await collabClient(m.transport, ME.id).inbox()).items).toEqual([]);
  });
});

describe("collab components", () => {
  const html = (port: ReturnType<typeof collabClient> | null, node: React.ReactNode) =>
    renderToString(
      <MemoryRouter>
        <DataProvider client={fakeClient("org")}>
          <CollabProvider port={port}>{node}</CollabProvider>
        </DataProvider>
      </MemoryRouter>,
    );

  it("draw nothing when collab is off", () => {
    expect(html(null, <><InboxBell /><PresenceStack subject={deploy} /><Discussion subject={deploy} /></>)).toBe("");
  });

  it("draw the bell, and the discussion with its composer, when it is on", async () => {
    await Discussion.preload();
    const port = collabClient(memoryCollab({ me: ME, clock }).transport, ME.id);
    const out = html(port, <><InboxBell /><Discussion subject={deploy} /></>);
    expect(out).toContain('aria-label="Inbox"');
    expect(out).toContain("Discussion");
    expect(out).toContain("Comment, or @ to mention");
  });
});
