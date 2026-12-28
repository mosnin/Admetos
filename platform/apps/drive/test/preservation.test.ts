import { describe, it, expect } from "vitest";
import type { HoldCommand, HoldReplies, HoldRights, FilesContext, HoldCase } from "@admetos/contracts";
import { applyAccountsEvent, createFolder, deleteTrash, purge, renameFile, sweep, trash, versionAction, writeFile } from "../src/drive.js";
import { command } from "../src/commands.js";
import { readHeldArchive } from "../src/preservation-export.js";
import type { Person } from "../src/guest.js";
import { ADA, BOB, CAROL, ORG, OTHER_ORG, text, world, person } from "./harness.js";

const day = 86400000;
const owner = { ...person(ADA, "owner"), filesSession: "a".repeat(43) } as Person;
const admin = { ...person(BOB, "admin"), filesSession: "b".repeat(43) } as Person;
const member = { ...person(CAROL), filesSession: "c".repeat(43) } as Person;
const actor = (p: Person) => ({ person: p.userId, workspace: p.orgId });
const all: HoldRights = { review: true, download: true, audit: true };
const space = { kind: "workspace" as const };
const policy = (p: Person): FilesContext => ({ verifiedEmail: p.userId + "@example.test", memberRole: "admin" });
async function setup() {
  const w = world(),
    d = w.drive;
  d.preservationOrgs = [ORG];
  const root = await createFolder(d, owner, { name: "Bids", parentId: null, space });
  const original = await writeFile(d, owner, { name: "Delivery.txt", bytes: text("winter memorandum"), space, folderId: root.id });
  const write = (value: string) => writeFile(d, owner, { name: original.name, bytes: text(value), replaceFileId: original.id });
  const latest = await write("summer memorandum");
  const secret = await writeFile(d, owner, { name: "Private.txt", bytes: text("private"), space: { kind: "private", userId: ADA } });
  const run = <A extends HoldCommand>(p: Person, a: A, c = policy(p)) => command(d, p, a, c) as Promise<HoldReplies[A["op"]]>;
  const list = (p: Person = owner) => run(p, { op: "caseList", actor: actor(p) });
  const make = (files = [original.id], reference = "Matter 41") => ({ actor: actor(owner), days: 90 as const, files, reference });
  const preview = (input: Omit<Extract<HoldCommand, { op: "casePreview" }>, "op"> = make()) => run(owner, { ...input, op: "casePreview" });
  async function create(files = [original.id], reference = "Matter 41") {
    const a = make(files, reference);
    const { review, expires } = await preview(a);
    return run(owner, { ...a, review, expires, op: "caseCreate" });
  }
  const change = (h: HoldCase) => ({ hold: h.id, revision: h.revision });
  const grant = (h: HoldCase, permissions: HoldRights | null = all, user = BOB, c = policy(owner)) =>
    run(owner, { op: "caseGrant", actor: actor(owner), ...change(h), hours: 1, user, permissions }, c);
  const decide = (h: HoldCase, action: "request" | "release" | "extend" | "keep", p = owner) =>
    run(p, { op: "caseDecision", ...change(h), actor: actor(p), action, ...(action === "extend" ? { days: 365 as const } : {}) });
  const find = (h: HoldCase, p = admin, query = "", body = false) =>
    run(p, { op: "caseFind", actor: actor(p), hold: h.id, query, body, skip: 0 });
  const events = (h: HoldCase, p = owner) => run(p, { op: "caseAudit", actor: actor(p), hold: h.id, skip: 0 });
  const offer = (h: HoldCase, p = admin, versions = [original.versionId]) => run(p, { op: "caseExport", actor: actor(p), hold: h.id, versions });
  const get = (ticket: string, format: "manifest" | "zip" | "item" = "zip", p = admin) => readHeldArchive(d, p, { ticket, format });
  const count = () => Number(w.raw.prepare("SELECT count(*) n FROM file_version WHERE file_id=?").get(original.id)!.n);
  const depart = (p: Person) =>
    applyAccountsEvent(d, {
      id: "evt_leave123",
      source: "adm://accounts",
      type: "com.admetos.accounts.member.removed",
      orgid: ORG,
      data: { org: ORG, memberId: "mem_bob00001", userId: p.userId, role: p.role, reason: "removed", by: ADA },
    });
  const close = () =>
    applyAccountsEvent(d, {
      id: "evt_del00002",
      source: "adm://accounts",
      type: "com.admetos.accounts.organization.deleted",
      orgid: ORG,
      data: { org: ORG, by: ADA },
    });
  return {
    w,
    d,
    root,
    original,
    latest,
    secret,
    run,
    list,
    make,
    preview,
    create,
    grant,
    decide,
    find,
    events,
    offer,
    get,
    count,
    write,
    depart,
    close,
  };
}

describe("Scoped fixed-term preservation", () => {
  it("requires deployment opt-in, verified human owners, managed scope and exact reviewed versions", async () => {
    const { d, list, run, make, secret, preview, create, write } = await setup();
    d.preservationOrgs = [];
    expect(await list()).toMatchObject({ enabled: false, cases: [] });
    await expect(preview()).rejects.toThrow();
    d.preservationOrgs = [ORG];
    for (const who of [member, { ...owner, personal: true }, { ...owner, filesSession: "" }]) await expect(list(who)).rejects.toThrow();
    await expect(run(owner, { op: "caseList", actor: actor(owner) }, {})).rejects.toThrow();
    await expect(run(admin, { op: "casePreview", ...make(), actor: actor(admin) })).rejects.toThrow();
    await expect(preview(make([secret.id]))).rejects.toThrow();
    const { review, expires } = await preview();
    expect((await preview()).versions).toBe(2);
    await write("new");
    await expect(run(owner, { op: "caseCreate", ...make(), review, expires })).rejects.toMatchObject({ code: "conflict" });
    const h = await create();
    expect(h.can).toEqual({ review: false, download: false, audit: true });
    expect((await list(admin)).cases).toEqual([]);
    await expect(create()).rejects.toThrow();
  });
  it("blocks ordinary version deletion, file purge, folder purge and expiry, including direct SQL", async () => {
    const { d, w, original, root, create, count } = await setup();
    await create();
    await expect(versionAction(d, owner, original.id, original.versionId, "delete")).rejects.toMatchObject({ code: "preserved" });
    expect(() => w.raw.prepare("DELETE FROM file_version WHERE file_id=?").run(original.id)).toThrow(/files_preserved/);
    const before = w.usageRow();
    await trash(d, owner, root.id);
    await expect(deleteTrash(d, owner, [{ id: root.id, trashedAt: new Date(d.now()).toISOString() }])).rejects.toMatchObject({
      code: "preserved",
    });
    await expect(purge(d, owner, original.id)).rejects.toMatchObject({ code: "preserved" });
    expect(w.raw.prepare("SELECT count(*) n FROM file_deletion").get()?.n).toBe(0);
    w.clock.t += 40 * day;
    await sweep(d);
    expect(count()).toBe(2);
    expect(w.usageRow()).toEqual(before);
    w.clock.t += 51 * day;
    await sweep(d);
    expect(count()).toBe(0);
    expect(w.audit().map((a) => a.action)).toContain("preservation.expired");
  });
  it("preserves all later versions outside the rolling window and requires two managers for early release", async () => {
    const { d, w, original, create, count, write, decide } = await setup();
    const h = await create();
    for (let i = 0; i < 53; i++) await write("source " + i);
    expect(count()).toBe(55);
    const requested = await decide(h, "request");
    await expect(decide(requested, "release")).rejects.toThrow();
    await expect(decide(requested, "release", member)).rejects.toThrow();
    w.clock.t += day + 1;
    await expect(decide(requested, "release", admin)).rejects.toThrow();
    const renewed = await decide(requested, "extend");
    expect(renewed.request).toBeUndefined();
    const ready = await decide(renewed, "request");
    expect((await decide(ready, "release", admin)).closed).toBeDefined();
    await sweep(d);
    expect(count()).toBe(50);
    await trash(d, owner, original.id);
    await purge(d, owner, original.id);
    expect(count()).toBe(0);
  }, 20000);
  it("keeps overlapping holds and denies a stale decision", async () => {
    const { d, create, decide, original } = await setup();
    const h = await create(),
      second = await create([original.id], "Matter 42");
    const pending = await decide(h, "request");
    await expect(decide(h, "extend")).rejects.toThrow();
    await decide(pending, "release", admin);
    await sweep(d);
    await trash(d, owner, original.id);
    await expect(purge(d, owner, original.id)).rejects.toMatchObject({ code: "preserved" });
    await decide(await decide(second, "request"), "release", admin);
    await purge(d, owner, original.id);
  });
  it("keeps the original after closure without keeping it in Files, then releases the last reference", async () => {
    const { d, w, original, create, grant, close, list, count, secret, offer, get } = await setup();
    const h = await grant(await create());
    const request = await offer(h);
    const key = (file: string) => String(w.raw.prepare("SELECT object_key FROM file_version WHERE file_id=? LIMIT 1").get(file)!.object_key);
    const held = key(original.id),
      gone = key(secret.id);
    expect(await close()).toBe(true);
    await expect(get(request.id)).rejects.toThrow();
    await sweep(d);
    await sweep(d);
    expect(count()).toBe(0);
    expect(w.blobs.objects.has(held)).toBe(true);
    expect(w.blobs.objects.has(gone)).toBe(false);
    expect(w.raw.prepare("SELECT count(*) n FROM files_hold_archive").get()?.n).toBe(2);
    await expect(list()).rejects.toThrow();
    d.preservationOrgs = undefined;
    w.clock.t += 91 * day;
    await sweep(d);
    await sweep(d);
    expect(w.blobs.objects.has(held)).toBe(false);
    expect(w.raw.prepare("SELECT count(*) n FROM files_hold_archive").get()?.n).toBe(0);
  });
});

describe("Separate case review, export and audit", () => {
  it("protects query terms, includes held trash and historical text, and separates each permission", async () => {
    const { d, w, events, run, find, offer, grant, list, create, original, secret } = await setup();
    const h = await create();
    await expect(find(h, owner)).rejects.toThrow();
    await expect(grant(h, all, ADA)).rejects.toThrow();
    await expect(grant(h, all, BOB, { ...policy(owner), memberRole: "member" })).rejects.toThrow();
    await expect(grant(h, { review: false, download: true, audit: false })).rejects.toThrow();
    await expect(events(h, admin)).rejects.toThrow();
    const a = await grant(h, { review: false, audit: true, download: false });
    expect((await events(a, admin)).rows[0]?.action).toBe("granted");
    await expect(find(a)).rejects.toThrow();
    const b = await grant(a, { review: true, audit: false, download: false });
    await expect(events(b, admin)).rejects.toThrow();
    await expect(offer(b)).rejects.toThrow();
    await renameFile(d, owner, original.id, "Renamed.txt");
    await trash(d, owner, original.id);
    expect((await find(b, admin, "winter", true)).rows).toMatchObject([
      { id: original.versionId, initialName: original.name, name: "Renamed.txt", current: false, trashed: true, snippet: "winter memorandum" },
    ]);
    expect((await find(b, admin, original.name)).rows).toHaveLength(2);
    expect((await find(b, admin, secret.name)).rows).toEqual([]);
    await expect(find(b, member)).rejects.toThrow();
    const data = await run(admin, { op: "caseFind", actor: actor(admin), hold: b.id, body: false, query: "", from: "2026-12-09", skip: 0 });
    expect(data.rows).toHaveLength(0);
    expect(JSON.stringify(await events(b))).not.toContain("winter");
    expect((await list(admin)).cases[0]?.can).toEqual({ review: true, download: false, audit: false });
    expect(JSON.stringify(w.audit())).not.toContain("winter");
  });
  it("exports exact old bytes with manifest, enforces the session, revocation, and prevents out-of-scope exports", async () => {
    const { d, offer, grant, create, events, get, secret, original } = await setup();
    const h = await grant(await create());
    await expect(offer(h, admin, [secret.versionId])).rejects.toThrow();
    const t = await offer(h);
    await expect(get(t.id, "item", owner)).rejects.toThrow();
    await expect(get(t.id, "manifest", { ...admin, filesSession: "x".repeat(43) })).rejects.toThrow();
    await expect(get(t.id, "zip", { ...admin, orgId: OTHER_ORG })).rejects.toThrow();
    expect(await (await get(t.id, "item")).text()).toBe("winter memorandum");
    const meta = await (await get(t.id, "manifest")).text();
    expect(JSON.parse(meta).versions).toMatchObject([{ id: original.versionId, sha256: original.sha256 }]);
    expect(meta).not.toMatch(/object_key|session|r2:|uploads\//);
    const zip = await get(t.id);
    expect(zip.headers.get("cache-control")).toContain("no-store");
    const data = Buffer.from(await zip.arrayBuffer());
    expect(data.includes(text("winter memorandum"))).toBe(true);
    expect(data.includes(text("summer memorandum"))).toBe(false);
    expect(data.includes(text("manifest.json"))).toBe(true);
    const stream = await get(t.id);
    await grant(h, null);
    await expect(stream.arrayBuffer()).rejects.toThrow();
    await expect(get(t.id)).rejects.toThrow();
    expect((await events(h)).rows.map((r) => r.action)).toEqual(expect.arrayContaining(["read", "exported", "prepared", "revoked"]));
    expect(await d.db.prepare("SELECT 1 FROM files_hold_export").first()).toBeNull();
  });
  it.each(["expired", "left", "grantor left", "blocked", "device", "disabled", "release"])("checks %s before serving", async (reason) => {
    const { w, d, grant, create, offer, get, depart, find, decide } = await setup();
    const h = await grant(await create());
    const t = await offer(h);
    switch (reason) {
      case "expired":
        w.clock.t += 61 * 60000;
        break;
      case "left":
        await depart(admin);
        break;
      case "grantor left":
        await depart(owner);
        break;
      case "blocked":
        w.raw
          .prepare("INSERT INTO files_data_rule(id,org_id,name,actions,mode,created_by,created_at) VALUES('rule',?,'Test',?,'block',?,?)")
          .run(ORG, '["download"]', ADA, d.now());
        break;
      case "device":
        await command(d, owner, { op: "devicePolicy", revision: 0, exports: "none", offline: "none", transfers: false, actor: actor(owner) });
        break;
      case "disabled":
        d.preservationOrgs = [];
        break;
      case "release":
        await decide(await decide(h, "request"), "release", admin);
        break;
    }
    await expect(get(t.id)).rejects.toThrow();
    if (reason === "device" || reason === "blocked") {
      expect((await find(h, admin, "winter", true)).unsearched).toBe(2);
    } else await expect(find(h)).rejects.toThrow();
  });
  it("adds only the reviewed group and never implicitly covers a newly created sibling", async () => {
    const { w, d, run, find, grant, create, make, preview, original, root } = await setup();
    const h = await create();
    const sibling = await writeFile(d, owner, { name: "Schedule.txt", bytes: text("Deadlines"), folderId: root.id, space });
    const mutation = { ...make([sibling.id]), add: { hold: h.id, revision: h.revision } };
    const { review, expires } = await preview(mutation);
    const updated = await run(owner, { op: "caseCreate", ...mutation, review, expires });
    expect(updated.files).toBe(2);
    const current = await grant(updated);
    await expect(preview({ ...make([original.id]), add: { hold: h.id, revision: current.revision } })).rejects.toThrow();
    expect((await find(current)).rows).toHaveLength(3);
    expect(w.raw.prepare("SELECT count(*) n FROM files_hold_item").get()?.n).toBe(2);
  });
});
