import { describe, expect, it } from "vitest";
import { canApplyFileChanges, filesClient, startFileChanges } from "@admetos/sdk/files";
import { appMayFinish, selectedUpload, selectedFile, selectionChanges, selectedContent } from "../src/connections.js";
import {
  completeUpload,
  putPart,
  getFile,
  writeFile,
  versionAction,
  trash,
  restore,
  applyAccountsEvent,
  sweep,
  limitedFolder,
} from "../src/drive.js";
import { command } from "../src/commands.js";
import { person, world, ADA, BOB, ORG, OTHER_ORG, appP, text, http } from "./harness.js";
import type { GrantedFile } from "@admetos/contracts";

async function setup() {
  const w = world(),
    d = w.drive;
  const actor = person(ADA, "owner"),
    app = appP("notes");
  const input = { app: { id: "notes", origin: "https://notes.test" } };
  let epoch: string | null = "epoch1";
  d.fileInstallation = async (org, product, site) =>
    epoch && product === "notes" && site === "https://notes.test" && org === ORG ? { name: "Notes", epoch } : null;
  const f = await writeFile(d, actor, { name: "Selected.md", space: { kind: "private", userId: ADA }, bytes: text("First") });
  const other = await writeFile(d, actor, { name: "Hidden.md", space: { kind: "private", userId: ADA }, bytes: text("Hidden") });
  const action = { op: "connect" as const, id: f.id, version: f.versionId, action: "read" as const, tracking: "keep" as const, days: 7 };
  const allow = (access: "read" | "edit" = "read", tracking: "keep" | "latest" = "keep") =>
    command(d, actor, { ...action, action: access, tracking }, input) as Promise<GrantedFile>;
  const revoke = (id: string) => command(d, actor, { op: "disconnect", id });
  return {
    ...w,
    d,
    actor,
    app,
    input,
    f,
    other,
    allow,
    revoke,
    action,
    install: (e: string | null) => {
      epoch = e;
    },
  };
}
// Run a separate action immediately before an operation's final transaction.
function interleave(w: Awaited<ReturnType<typeof setup>>, query: RegExp, run: () => Promise<unknown>) {
  const db = w.d.db;
  w.d.db = {
    prepare: (sql: string) => db.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      if (statements.some((s) => query.test((s as unknown as { sql: string }).sql))) {
        w.d.db = db;
        await run();
      }
      return db.batch(statements);
    },
  } as unknown as D1Database;
}

describe("file-bound app grants", () => {
  it("does not retain a superseded version or leave events when another write wins before consent", async () => {
    const w = await setup();
    interleave(w, /INSERT INTO files_app_grant/, () =>
      writeFile(w.d, w.actor, { name: w.f.name, replaceFileId: w.f.id, bytes: text("Updated") }),
    );
    await expect(w.allow()).rejects.toThrow(/changed/);
    const history = (await getFile(w.d, w.actor, w.f.id)).versions;
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({ id: w.f.versionId, removable: true });
    expect(history[1]).not.toHaveProperty("retained");
    expect(w.audit().filter((e) => e.action === "app.connected" || e.action === "version.keep")).toEqual([]);
    expect(w.raw.prepare("SELECT count(*) AS n FROM files_app_event").get()).toEqual({ n: 0 });
  });
  it("rolls back the grant, pin and feed event if saving the decision fails", async () => {
    const w = await setup();
    w.raw.exec(`CREATE TRIGGER consent_failure BEFORE INSERT ON audit_log WHEN NEW.action='app.connected'
      BEGIN SELECT RAISE(ABORT,'failed_consent'); END;`);
    await expect(w.allow()).rejects.toThrow("failed_consent");
    expect((await getFile(w.d, w.actor, w.f.id)).versions[0]).not.toHaveProperty("retained");
    expect(w.audit().some((e) => e.action === "version.keep")).toBe(false);
    expect(w.raw.prepare("SELECT count(*) AS n FROM files_app_grant").get()).toEqual({ n: 0 });
    expect(w.raw.prepare("SELECT count(*) AS n FROM files_app_event").get()).toEqual({ n: 0 });
  });
  it("protects a pin issued during release and keeps its exact bytes across 51 changes, trash and revocation", async () => {
    const w = await setup();
    const { d, f, actor, app } = w;
    await versionAction(d, actor, f.id, f.versionId, "keep");
    interleave(w, /UPDATE file_version SET retained_at/, () => w.allow());
    await expect(versionAction(d, actor, f.id, f.versionId, "release")).rejects.toThrow(/changed/);
    const [connection] = (await command(d, actor, { op: "apps" })) as GrantedFile[];
    const id = connection!.grant.id;
    expect((await getFile(d, actor, f.id)).versions[0]?.retained).toMatchObject({ canRelease: false, forApp: "notes" });
    expect(w.audit().filter((e) => e.action === "app.connected")).toHaveLength(1);
    for (let i = 1; i <= 51; i++) await writeFile(d, actor, { name: f.name, replaceFileId: f.id, bytes: text("Update " + i) });
    const read = () => selectedContent(d, app, id, { versionId: f.versionId });
    expect(await (await read()).text()).toBe("First");
    await trash(d, actor, f.id);
    await expect(read()).rejects.toThrow();
    await restore(d, actor, f.id);
    expect(await (await read()).text()).toBe("First");
    await w.revoke(id);
    await expect(read()).rejects.toThrow();
    const prior = w.usageRow()!.used_bytes;
    expect((await getFile(d, actor, f.id)).versions.at(-1)?.retained?.canRelease).toBe(true);
    await versionAction(d, actor, f.id, f.versionId, "release");
    expect((await getFile(d, actor, f.id)).versions).toHaveLength(50);
    expect(w.usageRow()!.used_bytes).toBe(prior - f.bytes);
    expect(w.audit().filter((e) => e.action === "version.release")).toHaveLength(1);
  }, 45_000);
  it("uses a live installation on every range and confines a kept selection to one revision", async () => {
    const { d, actor, app, action, allow, f, other, install } = await setup();
    await expect(command(d, actor, action)).rejects.toThrow();
    const g = await allow(),
      id = g.grant.id;
    await expect(getFile(d, app, f.id)).rejects.toThrow();
    await expect(getFile(d, app, other.id)).rejects.toThrow();
    await expect(selectedFile(d, appP("other"), id)).rejects.toThrow();
    await expect(selectedFile(d, appP("notes", OTHER_ORG), id)).rejects.toThrow();
    await expect(selectedFile(d, actor, id)).rejects.toThrow();
    expect((await selectedFile(d, app, id)).file).toMatchObject({ id: f.id, versionId: f.versionId, tracking: "keep" });
    const second = await writeFile(d, actor, { name: f.name, replaceFileId: f.id, bytes: text("Second") });
    expect(await (await selectedContent(d, app, id, { range: "bytes=1-3" })).text()).toBe("irs");
    await expect(selectedContent(d, app, id, { versionId: second.versionId })).rejects.toThrow();
    await expect(selectedUpload(d, app, id, { version: second.versionId, bytes: 1 })).rejects.toThrow();
    await expect(versionAction(d, actor, f.id, f.versionId, "release")).rejects.toThrow(/app access/);
    install(null);
    await expect(selectedContent(d, app, id, {})).rejects.toThrow();
    install("epoch2");
    await expect(selectedFile(d, app, id)).rejects.toThrow();
    expect((await selectionChanges(d, app, "0")).changes).toEqual([]);
  });
  it("limits save-back to the reviewed version and checks permission at publication", async () => {
    const { d, actor, app, allow, f, revoke, usageRow } = await setup();
    await expect(allow("edit", "keep")).rejects.toThrow();
    const {
      grant: { id },
    } = await allow("edit", "latest");
    const before = await selectionChanges(d, app, "0");
    const start = async (version: string) => {
      const t = await selectedUpload(d, app, id, { version, bytes: 4 });
      await putPart(d, t.uploadId, t.token, 1, text("Next"));
      return () => completeUpload(d, t.uploadId, t.token);
    };
    const complete = await start(f.versionId);
    const next = await complete();
    expect(next.id).toBe(f.id);
    expect(next.versionId).not.toBe(f.versionId);
    expect(await (await selectedContent(d, app, id, {})).text()).toBe("Next");
    await expect(start(f.versionId)).rejects.toThrow(/changed/);
    const changed = await selectionChanges(d, app, before.cursor);
    expect(changed.changes[0]?.kind).toBe("changed");
    expect(await selectionChanges(d, app, before.cursor)).toEqual(changed);
    const later = await start(next.versionId);
    await expect(command(d, person(BOB), { op: "disconnect", id })).rejects.toThrow();
    await revoke(id);
    expect(await appMayFinish(d, id, ORG, "notes", f.id)).toBe(false);
    await expect(later()).rejects.toThrow();
    await expect(complete()).rejects.toThrow();
    expect((await getFile(d, actor, f.id)).file.versionId).toBe(next.versionId);
    expect(usageRow()?.reserved_bytes).toBe(0);
    expect((await selectionChanges(d, app, changed.cursor)).changes).toMatchObject([{ grant: id, kind: "removed" }]);
    await expect(selectedFile(d, app, id)).rejects.toThrow();
  });
  it("serves a minimal selection to a verified machine token over HTTP", async () => {
    const w = await setup(),
      h = await http(w);
    const {
      grant: { id },
    } = await w.allow("edit", "latest");
    const selected = "/v1/selections/" + id;
    const machine = await h.appToken("notes");
    const get = (path: string, token = machine, range?: string) =>
      h.req(path, { headers: { authorization: "Bearer " + token, ...(range ? { range } : {}) } });
    expect((await get(selected, await h.appToken("other"))).status).toBe(404);
    expect((await get(selected, await h.personToken(ADA))).status).toBe(404);
    expect((await get("/v1/files/" + w.f.id)).status).toBe(404);
    const meta = await (await get(selected)).json();
    expect(meta).toMatchObject({ file: { name: w.f.name, grant: { id } } });
    expect(JSON.stringify(meta)).not.toContain("object_key");
    const part = await get(selected + "/content", machine, "bytes=1-3");
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("irs");
    expect((await get("/v1/selections?cursor=0")).status).toBe(200);
    expect((await get("/v1/selections?cursor=-1")).status).toBe(404);
    await w.revoke(id);
    expect((await get(selected + "/content")).status).toBe(404);
  });
  it("hides trash, expires without waiting for a sweep and stops data after departure", async () => {
    const { d, actor, app, f, allow, clock } = await setup();
    const grant = await allow("read", "latest");
    await trash(d, actor, f.id);
    await expect(selectedFile(d, app, grant.grant.id)).rejects.toThrow();
    await restore(d, actor, f.id);
    clock.t += 7 * 86400000;
    await expect(selectedFile(d, app, grant.grant.id)).rejects.toThrow();
    await sweep(d);
    expect(await command(d, actor, { op: "apps" })).toEqual([]);
    const other = await allow("edit", "latest");
    expect(await command(d, actor, { op: "apps" })).toMatchObject([{ grant: { id: other.grant.id } }]);
    await applyAccountsEvent(d, {
      id: "evt_removal",
      source: "adm://accounts",
      type: "com.admetos.accounts.installation.removed",
      orgid: ORG,
      data: { org: ORG, appId: "notes", installationId: "ins_1234567890", by: ADA },
    });
    await expect(selectedFile(d, app, other.grant.id)).rejects.toThrow();
  });
  it("never issues a direct grant to private limited content", async () => {
    const { d, actor, input, action } = await setup();
    const root = await limitedFolder(d, actor, "workspace", "Private");
    const f = await writeFile(d, actor, { folderId: root.id, name: "Limited", bytes: text("x") });
    await expect(command(d, actor, { ...action, id: f.id, version: f.versionId }, input)).rejects.toThrow();
  });
});

describe("product selection checkpoints", () => {
  async function account() {
    const w = await setup(),
      h = await http(w);
    const token = await h.appToken("notes");
    const client = filesClient({
      apiOrigin: "https://drive.test",
      accessToken: async () => token,
      fetch: (async (url: string, init: RequestInit) => h.app.request(url, init)) as typeof fetch,
    });
    const start = startFileChanges({ workspace: ORG, app: "notes" });
    return { ...w, client, start };
  }
  it("delivers scoped revisions, coalesces replays and rejects out-of-order or duplicate checkpoints", async () => {
    const w = await account();
    const { client, start, d, f, actor } = w;
    const live = (await w.allow("read", "latest")).grant.id;
    const pin = (await w.allow()).grant.id;
    const first = await client.refreshSelections(start, [live, live]);
    expect(first.updates).toMatchObject([
      { grant: live, kind: "current", versionId: f.versionId },
      { grant: pin, kind: "current", versionId: f.versionId },
    ]);
    expect(await client.refreshSelections(start)).toEqual(first);
    expect(canApplyFileChanges(start, first)).toBe(true);
    expect(canApplyFileChanges(first.next, first)).toBe(false);
    expect(canApplyFileChanges({ ...start, workspace: OTHER_ORG }, first)).toBe(false);
    await writeFile(d, actor, { name: f.name, replaceFileId: f.id, bytes: text("Second") });
    const third = await writeFile(d, actor, { name: f.name, replaceFileId: f.id, bytes: text("Third") });
    const second = await client.refreshSelections(first.next, [pin]);
    expect(second.updates).toMatchObject([
      { grant: pin, versionId: f.versionId },
      { grant: live, versionId: third.versionId },
    ]);
    expect(JSON.stringify(second)).not.toContain(f.name);
    expect(canApplyFileChanges(start, second)).toBe(false);
    expect(canApplyFileChanges(first.next, second)).toBe(true);
    await w.revoke(pin);
    const last = await client.refreshSelections(second.next);
    expect(last.updates).toEqual([{ grant: pin, kind: "removed" }]);
    expect(canApplyFileChanges(last.next, second)).toBe(false);
    await expect(client.refreshSelections({ ...last.next, workspace: OTHER_ORG })).rejects.toMatchObject({ code: "scope_changed" });
  });

  it("rechecks membership on quiet pages, masks old changes, retries outages and separates installations", async () => {
    const w = await account();
    const { client, start, d } = w;
    let status = "active";
    const grant = (await w.allow()).grant.id;
    d.filePrincipal = async (q) => {
      if (q.kind === "app") return { kind: "app", personal: false };
      if (status === "outage") throw new Error("Accounts unavailable");
      return q.id === ADA && status === "active" ? { kind: "person", role: "owner", personal: false } : null;
    };
    const first = await client.refreshSelections(start);
    const prior = await client.refreshSelections(first.next, [grant]);
    expect(prior.updates[0]?.kind).toBe("current");
    status = "removed";
    expect((await client.changes()).changes).toMatchObject([{ grant, kind: "removed" }]);
    const quiet = await client.refreshSelections(first.next, [grant]);
    expect(quiet.updates).toEqual([{ grant, kind: "removed" }]);
    expect(quiet.next.cursor).toBe(first.next.cursor);
    expect(canApplyFileChanges(quiet.next, prior)).toBe(false);
    status = "outage";
    await expect(client.refreshSelections(start)).rejects.toMatchObject({ status: 503 });
    await expect(client.refreshSelections(quiet.next, [grant])).rejects.toMatchObject({ status: 503 });
    status = "active";
    expect(await client.refreshSelections(start)).toEqual(first);
    w.install("replacement");
    expect((await client.refreshSelections(start)).updates).toEqual([]);
    expect((await client.refreshSelections(quiet.next, [grant])).updates).toEqual([{ grant, kind: "removed" }]);
  });
  it("advances past filtered pages, bounds distinct lookups and retains the first event of the next page", async () => {
    const w = await account();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await w.allow()).grant.id);
    let point = w.start;
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      const page = await w.client.refreshSelections(point);
      expect(page.more).toBe(i < 2);
      expect(page.updates.length).toBeLessThanOrEqual(3);
      expect(canApplyFileChanges(point, page)).toBe(true);
      seen.push(...page.updates.map((u) => u.grant));
      point = page.next;
    }
    expect(seen).toEqual(ids);
    w.install("epoch2");
    expect((await w.client.refreshSelections(w.start)).next.cursor).toBe(point.cursor);
    await expect(w.client.refreshSelections(point, Array(17).fill(ids[0]))).rejects.toThrow(/16/);
  });
});

describe("Selection properties", () => {
  async function propertyFixture() {
    const w = await setup(),
      h = await http(w);
    const client = (token: string) =>
      filesClient({
        apiOrigin: "https://drive.test",
        accessToken: async () => token,
        fetch: (async (url: string, init: RequestInit) => h.app.request(url, init)) as typeof fetch,
      });
    const id = (await w.allow("read", "latest")).grant.id;
    const other = (await w.allow()).grant.id;
    const app = client(await h.appToken("notes"));
    const input = {
      revision: 0,
      versionId: w.f.versionId,
      fields: [
        { key: "local", value: "hidden-work-token", visibility: "app" as const },
        { key: "Project code", value: "Wintergreen", visibility: "owner" as const },
      ],
    };
    return { w, id, other, h, client, app, input };
  }
  it("keeps queries, changes and owner-visible fields scoped to the live installation", async () => {
    const { w, h, id, other, client, app, input } = await propertyFixture();
    const cursor = (await app.changes()).cursor;
    expect(await app.selectionProperties(id)).toEqual({ versionId: w.f.versionId, revision: 0, fields: [], previousVersion: false });
    const saved = await app.setSelectionProperties(id, input);
    expect(saved).toEqual({ ...input, revision: 1, previousVersion: false });
    expect(await app.selectionProperties(id)).toEqual(saved);
    expect((await app.selectionProperties(other)).fields).toEqual([]);
    const query = { grants: [other, id, id], key: "local", value: "hidden-work-token" };
    expect(await app.findSelectionProperties(query)).toEqual([id]);
    expect(await app.findSelectionProperties({ ...query, key: "Local" })).toEqual([]);
    const stranger = client(await h.appToken("other"));
    expect(await stranger.findSelectionProperties(query)).toEqual([]);
    await expect(stranger.selectionProperties(id)).rejects.toMatchObject({ status: 404 });
    await expect(client(await h.personToken(ADA)).selectionProperties(id)).rejects.toMatchObject({ status: 404 });
    expect((await app.changes(cursor)).changes).toMatchObject([{ grant: id, kind: "changed" }]);
    const details = { op: "appDetails" as const, grant: id };
    expect(await command(w.d, w.actor, details)).toEqual({
      previousVersion: false,
      fields: [{ key: "Project code", value: "Wintergreen" }],
    });
    await expect(command(w.d, person(BOB, "admin"), details)).rejects.toThrow();
    const general = JSON.stringify([
      await getFile(w.d, w.actor, w.f.id),
      await app.selection(id),
      await command(w.d, w.actor, { op: "apps" }),
      w.outbox(),
      w.raw.prepare("SELECT detail FROM audit_log").all(),
    ]);
    expect(general).not.toMatch(/Wintergreen|hidden-work-token/);
    await w.revoke(id);
    expect(w.raw.prepare("SELECT properties,property_version FROM files_app_grant WHERE id=?").get(id)).toMatchObject({
      properties: "[]",
      property_version: null,
    });
    expect(await app.findSelectionProperties(query)).toEqual([]);
    await expect(app.selectionProperties(id)).rejects.toMatchObject({ status: 404 });
  });
  it("checks property revision, file revision, expiry, exact grant and request limits", async () => {
    const { w, id, other, app, input } = await propertyFixture();
    for (const fields of [
      [input.fields[0]!, input.fields[0]!],
      [{ ...input.fields[0]!, key: "_private" }],
    ]) {
      await expect(app.setSelectionProperties(id, { ...input, fields })).rejects.toMatchObject({ status: 400 });
    }
    // Count encoded bytes at both boundaries. Six fields reach the 4 KiB
    // schema check. Nine overflow the 6 KiB request before JSON parsing.
    const fields = Array.from({ length: 9 }, (_, i) => ({ ...input.fields[0]!, key: "x" + i, value: "湖".repeat(255) }));
    const compact = { ...input, fields: fields.slice(0, 6) };
    const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
    expect(bytes(compact.fields)).toBeGreaterThan(4096);
    expect(bytes(compact)).toBeLessThan(6144);
    await expect(app.setSelectionProperties(id, compact)).rejects.toMatchObject({ status: 400 });
    expect(bytes({ ...input, fields })).toBeGreaterThan(6144);
    await expect(app.setSelectionProperties(id, { ...input, fields })).rejects.toMatchObject({ status: 413 });
    const results = await Promise.allSettled([
      app.setSelectionProperties(id, input),
      app.setSelectionProperties(id, { ...input, fields: [input.fields[1]!] }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(app.setSelectionProperties(id, input)).rejects.toMatchObject({ status: 409 });
    const version = await writeFile(w.d, w.actor, { name: w.f.name, replaceFileId: w.f.id, bytes: text("new") });
    await expect(app.setSelectionProperties(id, { ...input, revision: 1 })).rejects.toMatchObject({ status: 409 });
    expect(await app.selectionProperties(id)).toMatchObject({ previousVersion: true, versionId: version.versionId });
    expect(await app.setSelectionProperties(id, { ...input, revision: 1, versionId: version.versionId, fields: [] })).toMatchObject({
      revision: 2,
      fields: [],
      previousVersion: false,
    });
    expect(await app.setSelectionProperties(other, input)).toMatchObject({ versionId: w.f.versionId, revision: 1 });
    w.install("reinstalled");
    await expect(app.selectionProperties(id)).rejects.toMatchObject({ status: 404 });
    w.install("epoch1");
    w.clock.t += 8 * 86400000;
    await expect(app.selectionProperties(other)).rejects.toMatchObject({ status: 404 });
    await sweep(w.d);
    expect(w.raw.prepare("SELECT count(*) c FROM files_app_grant WHERE properties<>'[]'").get()).toMatchObject({ c: 0 });
  });
});

it("checks the granting member before an app can read or complete an edit, even before removal events", async () => {
  const { d, app, allow, actor, f, usageRow } = await setup();
  const permit = await allow("edit", "latest");
  let current = true;
  d.filePrincipal = async (q) => (q.id === ADA && q.org === ORG && current ? { kind: "person", role: "owner", personal: false } : null);
  const grant = permit.grant.id;
  expect(await selectedFile(d, app, grant)).toMatchObject({ file: { id: f.id } });
  const ticket = await selectedUpload(d, app, grant, { version: f.versionId, bytes: 3, mediaType: "text/markdown" });
  await putPart(d, ticket.uploadId, ticket.token, 1, text("New"));
  current = false;
  await expect(selectedContent(d, app, grant, {})).rejects.toMatchObject({ code: "not_found" });
  await expect(completeUpload(d, ticket.uploadId, ticket.token)).rejects.toMatchObject({ code: "forbidden" });
  expect((await getFile(d, actor, f.id)).file.versionId).toBe(f.versionId);
  expect(usageRow()?.reserved_bytes).toBe(0);
});
