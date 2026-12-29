import { describe, it, expect } from "vitest";
import type { CoeditReplies, CoeditKind } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { share, unshare, writeFile, type Principal } from "../src/drive.js";
import { CoeditSession } from "../src/coedit-session.js";
import { ADA, BOB, CAROL, agent, person, text, world } from "./harness.js";

const step = JSON.stringify([{ stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: "A" }] } }]);
const base = "f".repeat(64);
async function setup(ext = "docx") {
  const w = world(),
    d = w.drive;
  const owner = person(ADA, "owner"),
    peer = person(BOB);
  const rooms = new Map<string, CoeditSession>();
  d.coedit = (key) => {
    if (!rooms.has(key)) rooms.set(key, new CoeditSession());
    return { office: async (req) => rooms.get(key)!.handle(req, d.now()) };
  };
  const input = { space: { kind: "private" as const, userId: ADA }, name: "Ideas." + ext, bytes: text("PK\u0003\u0004source") };
  const file = await writeFile(d, owner, input);
  const { shareId } = await share(d, owner, file.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
  const ref = { id: file.id, version: file.versionId };
  const join = (p: Principal = owner, kind: CoeditKind = "document", hash = base) =>
    command(d, p, { op: "coJoin", ...ref, kind, base: hash }) as Promise<CoeditReplies["coJoin"]>;
  const sync = (ticket: string, at = 0, edit?: string, p: Principal = owner, pending = false) =>
    command(d, p, {
      op: "coSync",
      ...ref,
      ticket,
      at,
      pending,
      ...(edit ? { edit } : {}),
      place: { kind: "document", anchor: 2, head: 2 },
    }) as Promise<CoeditReplies["coSync"]>;
  const freeze = (ticket: string, at = 1, p: Principal = owner) =>
    command(d, p, { op: "coFreeze", ...ref, ticket, at }) as Promise<CoeditReplies["coFreeze"]>;
  const finish = (ticket: string, lease: string, published?: string, p: Principal = owner) =>
    command(d, p, { op: "coFinish", ...ref, ticket, lease, ...(published ? { published } : {}) });
  const replace = (p: Principal = owner) => writeFile(d, p, { ...input, replaceFileId: file.id, bytes: text("PK\u0003\u0004next") });
  return { ...w, d, ref, owner, peer, join, sync, freeze, finish, replace, shareId };
}
describe("shared Office sessions", () => {
  it("orders racing updates, recovers the acknowledgement, hides tickets and paginates the suffix", async () => {
    const { join, sync, peer } = await setup();
    const a = await join(),
      b = await join(peer);
    const pushes = await Promise.all([sync(a.ticket, 0, step), sync(b.ticket, 0, step, peer)]);
    expect(pushes[0]).toMatchObject({ at: 1, batches: pushes[1]!.state === "open" ? pushes[1].batches : [] });
    expect(JSON.stringify(pushes)).not.toContain(a.ticket);
    expect(await sync(a.ticket, 0, step)).toMatchObject({ at: 1 });
    expect(await sync(b.ticket, 1, step, peer)).toMatchObject({ at: 2, batches: [{ tab: b.tab }] });
    const cursor = await sync(a.ticket, 2);
    expect(cursor).toMatchObject({ peers: [{ user: BOB, tab: b.tab, place: { kind: "document", anchor: 2, head: 2 } }] });
    const large = step.replace('"A"', JSON.stringify("A".repeat(135000)));
    for (let i = 2; i <= 3; i++) await sync(a.ticket, i, large);
    const late = await join();
    expect(await sync(late.ticket)).toMatchObject({ more: true, at: 3 });
    expect(await sync(late.ticket, 3)).toMatchObject({ more: false, at: 4 });
  });
  it("checks the base, editor, ticket, policy, revision and membership before disclosing edits", async () => {
    const { join, sync, peer, d, owner, ref, shareId } = await setup();
    const b = await join(peer);
    await expect(join(owner, "workbook")).rejects.toMatchObject({ code: "invalid" });
    await expect(join(owner, "document", "e".repeat(64))).rejects.toMatchObject({ code: "conflict" });
    await expect(join(person(CAROL))).rejects.toThrow();
    await expect(join(agent())).rejects.toThrow();
    await expect(sync(b.ticket)).rejects.toMatchObject({ code: "forbidden" });
    await command(d, owner, { op: "delivery", id: ref.id, set: { scope: "nonManagers", actions: ["copy"], revision: 0 } });
    await expect(sync(b.ticket, 0, step, peer)).rejects.toMatchObject({ code: "forbidden" });
    await command(d, owner, { op: "delivery", id: ref.id, set: { scope: "nonManagers", actions: [], revision: 1 } });
    await unshare(d, owner, shareId);
    await expect(sync(b.ticket, 0, step, peer)).rejects.toMatchObject({ code: "forbidden" });
    expect(await sync((await join()).ticket)).toMatchObject({ at: 0, batches: [] });
  });
  it("rejects a stale service principal during sync and safely retries leaving a closed room", async () => {
    const { d, join, sync, ref, peer } = await setup();
    const { ticket } = await join(peer);
    d.filePrincipal = async () => null;
    await expect(sync(ticket, 0, step, peer)).rejects.toMatchObject({ code: "forbidden" });
    for (let n = 0; n < 2; n++) expect(await command(d, peer, { op: "coLeave", ...ref, ticket })).toEqual({ ok: true });
  });
  it("freezes only a reviewed head, blocks edits until release and credits just a matching upload", async () => {
    const { join, sync, freeze, finish, peer, replace, audit, ref } = await setup();
    const a = await join(),
      b = await join(peer);
    await sync(a.ticket, 0, step);
    await sync(b.ticket, 0, undefined, peer, true);
    await expect(freeze(a.ticket)).rejects.toMatchObject({ code: "conflict" });
    await sync(b.ticket, 1, undefined, peer);
    await expect(freeze(a.ticket, 0)).rejects.toThrow();
    const lock = await freeze(a.ticket);
    await expect(freeze(b.ticket, 1, peer)).rejects.toThrow();
    expect(await sync(b.ticket, 1, step, peer)).toMatchObject({ at: 1, publishing: true, batches: [] });
    await expect(finish(b.ticket, lock.lease, undefined, peer)).rejects.toThrow();
    await expect(finish(a.ticket, lock.lease, ref.version)).rejects.toThrow();
    await finish(a.ticket, lock.lease);
    expect(await sync(b.ticket, 1, step, peer)).toMatchObject({ at: 2, publishing: false });
    const { lease } = await freeze(a.ticket, 2);
    const next = await replace();
    expect(await sync(b.ticket, 2, step, peer)).toEqual({ state: "changed" });
    await finish(a.ticket, lease, next.versionId);
    expect(audit().filter((e) => e.action === "live.published")).toMatchObject([{ actor_id: ADA, target: ref.id }]);
  });
  it("rejects invalid batches, expires abandoned locks and forgets sessions after inactivity", async () => {
    const { join, sync, freeze, clock } = await setup();
    const a = await join();
    for (const edit of [
      "{[]}",
      "[{}]",
      '[[["slides"],[]]]',
      '[{"stepType":"replace","__proto__":{}}]',
      '[{"stepType":"replace","content":' + "[".repeat(60) + "]".repeat(60) + "}]",
    ]) {
      await expect(sync(a.ticket, 0, edit)).rejects.toThrow();
    }
    expect(await sync(a.ticket, 0, step)).toMatchObject({ at: 1 });
    await freeze(a.ticket);
    clock.t += 120001;
    expect(await sync(a.ticket, 1, step)).toMatchObject({ at: 2, publishing: false });
    clock.t += 180000;
    expect(await sync(a.ticket)).toEqual({ state: "closed" });
    expect(await sync((await join()).ticket)).toMatchObject({ at: 0 });
  });
  it.each([
    ["xlsx", "workbook", "tabs"],
    ["pptx", "presentation", "slides"],
  ] as const)("keeps %s sessions format specific", async (ext, kind, key) => {
    const { join, d, owner, ref } = await setup(ext);
    const { ticket } = await join(owner, kind);
    const send = (edit: string) => command(d, owner, { op: "coSync", ...ref, ticket, at: 0, edit, pending: false });
    await expect(send(step)).rejects.toThrow();
    expect(await send(JSON.stringify([[[key, 0], {}]]))).toMatchObject({ at: 1 });
  });
});
