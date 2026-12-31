// The Worker's /api/drive routes: every call reaches Drive over the service binding as the signed-in person,
// writes come only from this origin, an upload's credential never leaves the Worker (the page holds a sealed
// handle bound to the person), and Drive's refusals reach the page as the app's closed set of codes.
import type { DriveFile, DriveFolder, DriveResult, DriveService } from "@admetos/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { streamed } from "../../../e2e/files/streamed-body.js";
import worker, { type Env, SESSION_COOKIE } from "../worker/index";
import { seal, sealKey } from "../worker/seal";
import { FORMER_MEMBER, toDriveDetail, toDriveItems, toDriveShare } from "../worker/shapes";
import { memoryStorage, type SessionRecord, Vault } from "../worker/vault";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const ORIGIN = "https://app.admetos.test";
const record: SessionRecord = { sub: "usr_1", sid: "sid_1", name: "Ada", email: "ada@example.com", org: { id: "org_1", slug: "northwind", name: "Northwind", role: "admin", personal: false }, refreshToken: "rt_0", createdAt: 0 };
const FILE = "fil_aaaaaaaaaaaaaaaa";
const FOLDER = "fld_bbbbbbbbbbbbbbbb";
const SHARE = "shr_cccccccccccccccc";
const VER = "ver_dddddddddddddddd";
const ok = <T>(value: T): DriveResult<T> => ({ ok: true, value });
const no = (code: string): DriveResult<never> => ({ ok: false, code, message: "Drive's own words, never shown" });

const at = "2026-12-08T15:00:00.000Z";
const file = (over: Partial<DriveFile> = {}): DriveFile =>
  ({
    id: FILE,
    urn: `urn:admetos:drive:file:${FILE}`,
    space: { kind: "workspace" },
    folderId: null,
    name: "Plan.md",
    mediaType: "text/markdown",
    bytes: 12,
    sha256: "x",
    version: 2,
    versionId: VER,
    scan: "clean",
    excerpt: null,
    createdBy: { type: "user", id: "usr_1" },
    createdAt: at,
    updatedAt: at,
    trashedAt: null,
    ...over,
  }) as DriveFile;
const folder = (over: Partial<DriveFolder> = {}): DriveFolder => ({ id: FOLDER, urn: `urn:admetos:drive:folder:${FOLDER}`, space: { kind: "workspace" }, parentId: null, name: "Reports", createdAt: at, trashedAt: null, ...over }) as DriveFolder;

function setup(over: Partial<Record<keyof DriveService, (...a: never[]) => unknown>> = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const base: Partial<Record<keyof DriveService, (...a: never[]) => unknown>> = {
    list: () => ok({ folder: folder(), path: [folder({ id: "fld_eeeeeeeeeeeeeeee", name: "Top" })], folders: [], files: [file()] }),
    search: () => ok([file()]),
    usage: () => ({ bytes: 12, quota: 100, freeBytes: 0 }),
    get: () => ok({ ...file(), versions: [{ id: VER, version: 2, bytes: 12, createdAt: at }], shares: [] }),
    createFolder: () => ok(folder()),
    startUpload: () => ok({ uploadId: "upl_ffffffffffffffff", url: "https://drive.example/v1/uploads/upl_ffffffffffffffff", token: "dut_secretsecretsecretsecretsecret00", partBytes: 8 * 1024 * 1024, parts: 2, expiresAt: at }),
    putPart: (_id: never, _t: never, n: never, bytes: never) => ok({ n, bytes: (bytes as Uint8Array).length }),
    uploadStatus: () => ok({ status: "open", parts: 2, received: [1], expiresAt: at }),
    completeUpload: () => ok(file()),
    abortUpload: () => ok(null),
    rename: () => ok(null),
    move: () => ok(null),
    trash: () => ok(null),
    restore: () => ok(null),
    purge: () => ok({ lastCopy: true }),
    purgeCheck: () => ok({ lastCopy: false }),
    copy: () => ok(file({ id: "fil_eeeeeeeeeeeeeeee" })),
    planCopy: () => ok({ plan: "bpl_ffffffffffffffff", digest: "a".repeat(64), count: 3, expiresAt: at, folders: 1, files: 2, left: 1 }),
    applyPlan: () => ok({ applied: 2, skipped: 0, reasons: [] }),
    zipUrl: () => ok({ url: "https://drive.example/z/zip_x?exp=1&sig=s", expiresAt: at, files: 2, left: 0 }),
    restoreVersion: () => ok(null),
    share: () => ok({ shareId: SHARE, linkUrl: "https://drive.example/l/dlk_x" }),
    unshare: () => ok(null),
    contentUrl: () => ok({ url: "https://drive.example/c/signed", expiresAt: at }),
    ...over,
  };
  const DRIVE = new Proxy({} as DriveService, {
    get: (_t, method: string) =>
      async (...args: unknown[]) => {
        calls.push({ method, args });
        return (base[method as keyof DriveService] as (...a: unknown[]) => unknown)(...args);
      },
  });
  return { calls, DRIVE };
}

async function harness(drive: DriveService, r: SessionRecord = record) {
  const vault = new Vault(memoryStorage(), async () => ({ accessToken: "at", expiresIn: 300, refreshToken: null }));
  await vault.create(r);
  const env = { APP_ORIGIN: ORIGIN, SESSION_KEY: KEY, VAULT: { idFromName: (s: string) => s, get: () => vault }, DRIVE: drive } as unknown as Env;
  env.FILES_IDENTITY = {
    async resolve(input) {
      if (!r.org || input.session !== r.sid || input.person !== r.sub || input.workspace !== r.org.id || input.email !== r.email) return null;
      const role = r.org.role;
      if (role !== "admin" && role !== "member" && role !== "owner") return null;
      const workspace = { ...r.org, role: role as "member" | "admin" | "owner" };
      return { workspace, verified: true, workspaces: input.list ? [workspace] : [] };
    },
  };
  const cookie = `${SESSION_COOKIE}=${await seal(await sealKey(KEY), SESSION_COOKIE, { sid: r.sid, sub: r.sub }, 600)}`;
  const call = async (method: string, path: string, body?: BodyInit | object, origin = ORIGIN) => {
    const raw = body instanceof Uint8Array || typeof body === "string" ? body : body ? JSON.stringify(body) : undefined;
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers: { cookie, origin, ...(raw && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}) }, body: raw as BodyInit | undefined, redirect: "manual" }), env);
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : null, headers: res.headers };
  };
  return { call, env, cookie };
}

const CALLER = { filesSession:expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),orgId: "org_1", userId: "usr_1", role: "admin", personal: false };

describe("/api/drive", () => {
  it("sends incomplete escapes and invalid UTF-8 to no member operation", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    for (const path of ["/api/drive/%", "/api/drive/uploads/%ff/complete", "/api/drive/files/%C3%28"]) {
      const r = await call("GET", path);
      expect(r).toMatchObject({ status: 404, body: { error: "not_found" } });
      expect(r.headers.get("cache-control")).toContain("no-store");
    }
    expect(calls).toEqual([]);
  });

  it("uses the current role and stops on a lost session or a missing identity binding", async () => {
    const { calls, DRIVE } = setup();
    const { call, env } = await harness(DRIVE);
    const workspace = { ...record.org!, role: "member" as const, personal: false };
    const resolve = vi.fn(async () => ({ workspace, verified: false, workspaces: [workspace] }));
    env.FILES_IDENTITY = { resolve };
    expect((await call("GET", "/api/drive/workspaces")).body).toEqual({ workspace, workspaces: [workspace] });
    expect(resolve).toHaveBeenCalledWith({ session: record.sid, person: record.sub, workspace: workspace.id, email: record.email, list: true });
    expect((await call("GET", "/api/drive")).status).toBe(200);
    expect(calls.at(-1)?.args[0]).toEqual({ ...CALLER, role: "member" });
    env.FILES_IDENTITY = { resolve: async () => null };
    const ended = await call("POST", `/api/drive/items/${FILE}/rename`, { name: "forbidden" });
    expect(ended.status).toBe(403);
    expect(ended.headers.get("x-files-context")).toBe("ended");
    env.FILES_IDENTITY = { resolve: async () => ({ workspace: { ...workspace, id: "org_2" }, verified: true, workspaces: [] }) };
    expect((await call("GET", "/api/drive")).status).toBe(403);
    delete env.FILES_IDENTITY;
    expect((await call("GET", "/api/drive")).status).toBe(503);
    expect(calls).toHaveLength(1);
  });
  it("rejects a stale tab before reading content or dispatching a change", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    const active = (await call("GET", "/api/session")).body!.filesContext;
    expect((await call("GET", `/api/drive?ctx=${active}`)).status).toBe(200);
    const stale = await call("GET", `/api/drive/files/${FILE}/content?ctx=${active}&ctx=stale`);
    expect(stale.status).toBe(409);
    expect(stale.headers.get("x-files-context")).toBe("changed");
    expect((await call("POST", `/api/drive/items/${FILE}/rename?ctx=wrong`, { name: "forbidden" })).status).toBe(409);
    expect(calls).toHaveLength(1);
  });
  it("binds export approvals to the verified session and never sends that scope back to the page", async () => {
    const { calls, DRIVE } = setup();
    const scopes = [];
    for (const sid of ["same","same","new"]) {
      const { call } = await harness(DRIVE,{...record,sid});
      const r=await call("GET", "/api/drive?filesSession=browser-supplied");
      const caller=calls.at(-1)!.args[0] as {filesSession:string};
      expect(caller.filesSession).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(JSON.stringify(r)).not.toContain(caller.filesSession);
      scopes.push(caller.filesSession);
    }
    expect(scopes[0]).toBe(scopes[1]);
    expect(scopes[0]).not.toBe(scopes[2]);
  });
  it("lists a folder as the person, with the folder's name and the folders above it", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    const r = await call("GET", `/api/drive?folder=${FOLDER}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ folder: { id: FOLDER, name: "Reports", space: "workspace" }, path: [{ id: "fld_eeeeeeeeeeeeeeee", name: "Top" }], items: [{ id: FILE, name: "Plan.md" }] });
    expect(calls[0]).toEqual({ method: "list", args: [CALLER, { space: { kind: "workspace" }, folderId: FOLDER }] });
    await call("GET", "/api/drive?space=private");
    expect(calls[1]!.args[1]).toEqual({ space: { kind: "private", userId: "usr_1" }, folderId: null });
    await call("GET", "/api/drive?trash=1");
    expect(calls[2]!.args[1]).toEqual({ space: { kind: "workspace" }, folderId: null, trashed: true });
    await call("GET", "/api/drive?trash=1&space=private");
    expect(calls[3]!.args[1]).toEqual({ space: { kind: "private", userId: "usr_1" }, folderId: null, trashed: true });
    expect((await call("GET", "/api/drive?folder=../../etc")).status).toBe(404);
  });

  it("names a team's space by the team's id, and Drive decides who reaches it", async () => {
    const TEAM = "tem_0123456789abcdefghijklmnop";
    const { calls, DRIVE } = setup({ list: () => ok({ folder: folder({ space: { kind: "team", teamId: TEAM } }), path: [], folders: [], files: [file({ space: { kind: "team", teamId: TEAM }, folderId: FOLDER })] }) });
    const { call } = await harness(DRIVE);
    const r = await call("GET", `/api/drive?space=team:${TEAM}`);
    expect(calls[0]!.args[1]).toEqual({ space: { kind: "team", teamId: TEAM }, folderId: null });
    expect(r.body).toMatchObject({ folder: { id: FOLDER, space: `team:${TEAM}` }, items: [{ id: FILE, space: `team:${TEAM}`, folder: FOLDER }] });
    await call("POST", "/api/drive/folders", { name: "Q4", parent: null, space: `team:${TEAM}` });
    expect(calls.at(-1)).toEqual({ method: "createFolder", args: [CALLER, { space: { kind: "team", teamId: TEAM }, parentId: null, name: "Q4" }] });
    // Anything that is not a team's id is the workspace's space, never passed on.
    await call("GET", "/api/drive?space=team:../x");
    expect(calls.at(-1)!.args[1]).toEqual({ space: { kind: "workspace" }, folderId: null });
  });

  it.each([
    [{ kind: "private", userId: "usr_other" }, { sharedSpace: true }],
    [{ kind: "private", userId: record.sub }, { space: "private" }],
    [{ kind: "app", appId: "notes" }, { app: "notes" }],
  ] as const)("does not label another person's or a product's folder as a personal destination", async (space, location) => {
    const { DRIVE } = setup({
      list: () => ok({
        folder: folder({ space }), path: [], folders: [], files: [file({ space, folderId: FOLDER })],
      })
    });
    const { call } = await harness(DRIVE);
    const { body } = await call("GET", "/api/drive?folder=" + FOLDER);
    expect(body).toMatchObject({ folder: { id: FOLDER, ...location }, items: [{ id: FILE, ...location }] });
    if (!("space" in location)) {
      expect(body?.folder).not.toHaveProperty("space");
      expect(body).not.toHaveProperty("items.0.space");
    }
  });

  it("names a visible current parent in details without inferring a hidden ancestor", () => {
    const current = folder(), viewer = { id: record.sub, name: record.name };
    const listing = { folder: current, folders: [], files: [file({ folderId: FOLDER })] };
    expect(toDriveItems(listing, viewer)[0]?.parentName).toBe(current.name);
    const protectedItem = toDriveItems({ ...listing, locations: { [FILE]: null } }, viewer)[0]!;
    expect(protectedItem.restrictedParent).toBe(true);
    expect(protectedItem.parentName).toBeUndefined();
    expect(protectedItem.folder).toBeUndefined();
  });

  it("a personal workspace has no private space of its own: its Drive already is one", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE, { ...record, org: { ...record.org!, personal: true, slug: "p-abcdefabcdef", role: "owner" } });
    await call("GET", "/api/drive?space=private");
    expect(calls[0]!.args[1]).toEqual({ space: { kind: "workspace" }, folderId: null });
  });

  it("searches, reads usage, a file's detail, and opens a file by a signed redirect", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    expect((await call("GET", "/api/drive/search?q=plan")).body).toMatchObject([{ id: FILE }]);
    expect(calls.at(-1)).toEqual({ method: "search", args: [CALLER, "plan"] });
    expect((await call("GET", "/api/drive/search?q=")).body).toEqual([]);
    expect((await call("GET", "/api/drive/usage")).body).toEqual({ bytes: 12, quota: 100, freeBytes: 0, editLinks: false, editLinkCount: 0 });
    expect((await call("GET", `/api/drive/files/${FILE}`)).body).toMatchObject({ version: 2, versions: [{ id: VER, current: true }] });
    const open = await call("GET", `/api/drive/files/${FILE}/open?download=1`);
    expect(open.status).toBe(302);
    expect(open.headers.get("location")).toBe("https://drive.example/c/signed");
    expect(calls.at(-1)).toEqual({ method: "contentUrl", args: [CALLER, FILE, { download: true }] });
  });

  it("serves a thumbnail's bytes from this origin, and Drive's not_found as the app's 404", async () => {
    const webp = new Uint8Array([82, 73, 70, 70, 1, 2, 3]);
    const { calls, DRIVE } = setup({ thumbnail: () => ok({ bytes: webp, mediaType: "image/webp" }), list: () => ok({ folder: null, folders: [], files: [file({ thumbnail: true, mediaType: "image/png" })] }) });
    const { call, env } = await harness(DRIVE);
    expect((await call("GET", "/api/drive")).body).toMatchObject({ items: [{ id: FILE, kind: "image", thumbnail: true }] });
    const cookie = `${SESSION_COOKIE}=${await seal(await sealKey(KEY), SESSION_COOKIE, { sid: record.sid, sub: record.sub }, 600)}`;
    const res = await worker.fetch(new Request(`${ORIGIN}/api/drive/files/${FILE}/thumbnail?v=${VER}`, { headers: { cookie } }), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(webp);
    expect(calls.at(-1)).toEqual({ method: "thumbnail", args: [CALLER, FILE, VER] });
    const { DRIVE: none } = setup({ thumbnail: () => no("not_found") });
    const h = await harness(none);
    expect(await h.call("GET", `/api/drive/files/${FILE}/thumbnail`)).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect((await h.call("GET", "/api/drive/files/../thumbnail")).status).toBe(404);
  });

  it("refuses every write from another origin", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    expect((await call("POST", `/api/drive/items/${FILE}/trash`, {}, "https://evil.example")).status).toBe(403);
    expect((await call("POST", "/api/drive/folders", { name: "x", parent: null }, "https://evil.example")).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("only forwards a local check-in with a current actor, check-out and base version", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    const path="/api/drive/uploads", actor={workspace:CALLER.orgId,person:CALLER.userId};
    const checkoutToken="lck_"+"a".repeat(32);
    const target={actor,checkoutToken,replace:FILE,baseVersionId:VER,name:"Report.pdf",bytes:420};
    for(const bad of [{actor:undefined},{checkoutToken:"bad"},{baseVersionId:undefined},{replace:undefined},{sync:{}}])
      expect((await call("POST",path,{...target,...bad})).status).toBe(400);
    expect((await call("POST",path,{...target,actor:{...actor,person:"usr_other"}})).status).toBe(403);
    expect(calls).toEqual([]);
    expect((await call("POST",path,target)).status).toBe(201);
    expect(calls[0]).toMatchObject({method:"startUpload",args:[CALLER,{checkoutToken,baseVersionId:VER,replaceFileId:FILE}]});
  });

  it("accepts start retries only from the current actor for new browser uploads",async()=>{
    const { calls,DRIVE }=setup();
    const { call } = await harness(DRIVE);
    const body={name:"Songbird.ogg",bytes:385,actor:{workspace:CALLER.orgId,person:CALLER.userId},startIntent:crypto.randomUUID()};
    for(const bad of [{actor:undefined},{startIntent:"?"},{startIntent:42},{replace:FILE},{mediaType:"application/x-age"},{sync:{}}])
      expect((await call("POST","/api/drive/uploads",{...body,...bad})).status).toBe(400);
    expect(calls).toEqual([]);
    const result=await call("POST","/api/drive/uploads",body);
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({expiresAt:at});
    expect(calls[0]).toMatchObject({method:"startUpload",args:[CALLER,{startIntent:body.startIntent,resumable:true}]});
    expect(JSON.stringify(result.body)).not.toContain(body.startIntent);
  });

  it("checks the stored workspace on every use of a still-open tab's earlier person-only handle", async () => {
    const ticket = { id: "upl_aaaaaaaaaaaaaaaa", token: "earlier-upload-credential" };
    const handle = await seal(await sealKey(KEY), "drive-upload:" + record.sub, ticket, 600);
    const path = "/api/drive/uploads/" + handle;
    const { DRIVE, calls } = setup({ confirmLegacyUpload: (c: { orgId: string }) => ok(c.orgId === CALLER.orgId) });
    const { call } = await harness(DRIVE);
    const elsewhere = await harness(DRIVE, { ...record, org: { ...record.org!, id: "org_2" } });
    const other = await harness(DRIVE, { ...record, sub: "usr_2" });
    for (const [suffix, action] of [
      ["", "uploadStatus"],
      ["/parts/1", "putPart"],
      ["/complete", "completeUpload"],
      ["/abort", "abortUpload"],
    ] as const) {
      const method = suffix ? "POST" : "GET";
      const bytes = action === "putPart" ? new Uint8Array([1]) : undefined;
      const response = await call(method, path + suffix, bytes);
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.body)).not.toContain(ticket.token);
      expect(calls.shift()).toEqual({ method: "confirmLegacyUpload", args: [CALLER, ticket.id, ticket.token] });
      const operation = calls.shift()!;
      expect(operation.method).toBe(action);
      expect(operation.args.slice(0, 2)).toEqual([ticket.id, ticket.token]);
      expect((await elsewhere.call(method, path + suffix, bytes)).status).toBe(404);
      expect(calls.shift()).toMatchObject({ method: "confirmLegacyUpload", args: [{ orgId: "org_2" }, ticket.id, ticket.token] });
      expect((await other.call(method, path + suffix, bytes)).status).toBe(404);
      expect(calls).toHaveLength(0);
    }
  });

  it("keeps storage outages retryable without forwarding old credentials to upload operations", async () => {
    const ticket = { id: "upl_aaaaaaaaaaaaaaaa", token: "earlier-upload-credential" };
    const path = "/api/drive/uploads/" + (await seal(await sealKey(KEY), "drive-upload:" + record.sub, ticket, 600));
    for (const confirmLegacyUpload of [
      () => undefined,
      () => no("unavailable"),
      () => {
        throw new Error("offline");
      },
    ]) {
      const { DRIVE, calls } = setup({ confirmLegacyUpload });
      const { call } = await harness(DRIVE);
      for (const suffix of ["", "/parts/1", "/complete", "/abort"]) {
        const response = await call(suffix ? "POST" : "GET", path + suffix);
        expect(response).toMatchObject({ status: 503, body: { error: "unavailable" } });
        expect(calls.splice(0).map((entry) => entry.method)).toEqual(["confirmLegacyUpload"]);
      }
    }
  });

  it("an upload's credential stays in the Worker: the page gets a sealed handle bound to the person", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    const start = await call("POST", "/api/drive/uploads", { name: "Big.bin", bytes: 9 * 1024 * 1024, folder: FOLDER });
    expect(start.status).toBe(201);
    expect(start.body).toMatchObject({ parts: 2, partBytes: 8 * 1024 * 1024 });
    expect(JSON.stringify(start.body)).not.toMatch(/dut_|upl_|drive\.example/);
    expect(calls[0]).toEqual({ method: "startUpload", args: [CALLER, { space: { kind: "workspace" }, folderId: FOLDER, name: "Big.bin", bytes: 9 * 1024 * 1024 }] });
    const handle = start.body!.handle as string;
    const part = await call("POST", `/api/drive/uploads/${handle}/parts/1`, new Uint8Array([1, 2, 3]));
    expect(part).toMatchObject({ status: 200, body: { n: 1 } });
    expect(calls[1]!.method).toBe("putPart");
    expect(calls[1]!.args.slice(0, 3)).toEqual(["upl_ffffffffffffffff", "dut_secretsecretsecretsecretsecret00", 1]);
    expect(Array.from(calls[1]!.args[3] as Uint8Array)).toEqual([1, 2, 3]);
    expect((await call("GET", `/api/drive/uploads/${handle}`)).body).toEqual({ state: "open", received: [1], expiresAt: at });
    expect((await call("POST", `/api/drive/uploads/${handle}/complete`)).body).toMatchObject({ id: FILE });
    expect((await call("POST", `/api/drive/uploads/${handle}/abort`)).status).toBe(200);

    // Another person holding the handle reaches nothing; nor does a forged one.
    const other = await harness(DRIVE, { ...record, sub: "usr_2", sid: "sid_2" });
    expect((await other.call("POST", `/api/drive/uploads/${handle}/parts/1`, new Uint8Array([1]))).status).toBe(404);
    expect((await call("POST", `/api/drive/uploads/abc.def/complete`)).status).toBe(404);
    expect(calls.filter((c) => c.method === "putPart")).toHaveLength(1);
  });

  it("says an upload finished, with its version, so a page that lost the answer finishes it again and resends nothing", async () => {
    let status: Record<string, unknown> = { status: "completed", parts: 2, received: [], expiresAt: at, fileId: FILE, versionId: VER };
    const { DRIVE } = setup({ uploadStatus: () => ok(status) });
    const { call } = await harness(DRIVE);
    const handle = (await call("POST", "/api/drive/uploads", { name: "Big.bin", bytes: 9 * 1024 * 1024 })).body!.handle as string;
    expect(await call("GET", `/api/drive/uploads/${handle}`)).toMatchObject({ status: 200, body: { state: "completed", received: [], versionId: VER } });
    status = { status: "completing", parts: 2, received: [], expiresAt: at };
    expect((await call("GET", `/api/drive/uploads/${handle}`)).status).toBe(503);
    status = { status: "aborted", parts: 2, received: [], expiresAt: at };
    expect((await call("GET", `/api/drive/uploads/${handle}`)).status).toBe(409);
  });

  it("cancels oversized streamed actions, selections and parts before calling the service", async () => {
    const { calls, DRIVE } = setup();
    const { call, env, cookie } = await harness(DRIVE);
    const handle = (await call("POST", "/api/drive/uploads", { name: "a", bytes: 1, folder: null })).body!.handle;
    const routes = [
      ["folders", 16_000],
      ["selection", 256_000],
      [`uploads/${handle}/parts/1`, 8 * 1024 * 1024],
    ] as const;
    for (const [path, limit] of routes) {
      const input = streamed([new Uint8Array(limit), Uint8Array.of(1), Uint8Array.of(2)], { cookie, origin: ORIGIN });
      const response = await worker.fetch(new Request(`${ORIGIN}/api/drive/${path}`, input.init), env);
      expect(response.status, path).toBe(413);
      expect(await response.json()).toEqual({ error: "too_large" });
      expect(input.reads()).toBe(2);
      expect(input.cancel).toHaveBeenCalledOnce();
    }
    expect(calls.map((c) => c.method)).toEqual(["startUpload"]);
    expect((await call("POST", `/api/drive/uploads/${handle}/parts/1`, Uint8Array.of(1))).status).toBe(200);
  });

  it("refuses truncated and misdeclared editor writes before the service binding", async () => {
    const { calls, DRIVE } = setup();
    const { env, cookie } = await harness(DRIVE);
    for (const length of ["1", "9"]) {
      const input = streamed([new TextEncoder().encode("{}")], { cookie, origin: ORIGIN, "content-length": length });
      const response = await worker.fetch(new Request(ORIGIN + "/api/drive/drafts", input.init), env);
      expect(response.status).toBe(400);
      if (length === "1") expect(input.cancel).toHaveBeenCalledOnce();
    }
    expect(calls).toEqual([]);
  });

  it("refuses a part larger than Drive's part size before it reaches Drive", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    const handle = (await call("POST", "/api/drive/uploads", { name: "a", bytes: 1, folder: null })).body!.handle as string;
    const big = await call("POST", `/api/drive/uploads/${handle}/parts/1`, new Uint8Array(8 * 1024 * 1024 + 1));
    expect(big).toMatchObject({ status: 413, body: { error: "too_large" } });
    expect(calls.map((c) => c.method)).toEqual(["startUpload"]);
  });

  it("renames, moves, trashes, restores, purges and restores a version, checking each id's shape", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    expect((await call("POST", "/api/drive/folders", { name: "Q4", parent: FOLDER })).body).toMatchObject({ id: FOLDER, kind: "folder" });
    expect(calls.at(-1)).toEqual({ method: "createFolder", args: [CALLER, { space: { kind: "workspace" }, parentId: FOLDER, name: "Q4" }] });
    await call("POST", `/api/drive/items/${FILE}/rename`, { name: "New.md" });
    expect(calls.at(-1)).toEqual({ method: "rename", args: [CALLER, FILE, "New.md"] });
    await call("POST", `/api/drive/items/${FILE}/move`, { folder: null });
    expect(calls.at(-1)).toEqual({ method: "move", args: [CALLER, FILE, null] });
    await call("POST", `/api/drive/items/${FOLDER}/trash`, {});
    expect(calls.at(-1)).toEqual({ method: "trash", args: [CALLER, FOLDER] });
    await call("POST", `/api/drive/items/${FOLDER}/restore`, {});
    await call("POST", `/api/drive/items/${FILE}/purge`, {});
    expect(calls.at(-1)).toEqual({ method: "purge", args: [CALLER, FILE] });
    await call("POST", `/api/drive/files/${FILE}/versions/${VER}/restore`, {});
    expect(calls.at(-1)).toEqual({ method: "restoreVersion", args: [CALLER, FILE, VER] });
    expect((await call("POST", `/api/drive/items/${FOLDER}/rename`, { name: "x" })).status).toBe(200);
    expect(calls.at(-1)).toEqual({ method: "rename", args: [CALLER, FOLDER, "x"] });
    const n = calls.length;
    expect((await call("POST", `/api/drive/items/${FOLDER}/purge`, {})).status).toBe(404);
    expect((await call("POST", `/api/drive/items/${FILE}/move`, { folder: "nope" })).status).toBe(400);
    expect((await call("POST", `/api/drive/items/${FILE}/move`, {})).status).toBe(400);
    expect((await call("POST", `/api/drive/items/${FILE}/rename`, { name: "" })).status).toBe(400);
    expect(calls.length).toBe(n);
  });

  it("copies a file at once, plans a folder's copy and applies only a well-formed plan, asks before purging, and zips a folder", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    expect((await call("POST", `/api/drive/items/${FILE}/copy`, { space: "private", folder: FOLDER })).body).toEqual({ id: "fil_eeeeeeeeeeeeeeee" });
    expect(calls.at(-1)).toEqual({ method: "copy", args: [CALLER, FILE, { space: { kind: "private", userId: "usr_1" }, folderId: FOLDER }] });
    const plan = await call("POST", `/api/drive/items/${FOLDER}/copy`, { folder: null });
    expect(plan.body).toEqual({ plan: "bpl_ffffffffffffffff", digest: "a".repeat(64), count: 3, folders: 1, files: 2, left: 1 });
    expect((await call("POST", "/api/drive/plans/apply", { plan: "bpl_ffffffffffffffff", digest: "a".repeat(64), count: 3 })).body).toEqual({ applied: 2, skipped: 0, reasons: [] });
    expect(calls.at(-1)).toEqual({ method: "applyPlan", args: [CALLER, { plan: "bpl_ffffffffffffffff", digest: "a".repeat(64), count: 3 }] });
    expect((await call("POST", `/api/drive/items/${FILE}/purge-check`, {})).body).toEqual({ lastCopy: false });
    const n = calls.length;
    expect((await call("POST", "/api/drive/plans/apply", { plan: "bpl_x", digest: "a".repeat(64), count: 3 })).status).toBe(400);
    expect((await call("POST", `/api/drive/items/${FILE}/copy`, { folder: "nope" })).status).toBe(400);
    expect((await call("POST", `/api/drive/items/${FOLDER}/purge-check`, {})).status).toBe(404);
    expect(calls.length).toBe(n);
    const zip = await call("GET", `/api/drive/folders/${FOLDER}/zip`);
    expect(zip.status).toBe(302);
    expect(zip.headers.get("location")).toBe("https://drive.example/z/zip_x?exp=1&sig=s");
  });

  it("shares with a person, an agent, the workspace and a link that ends, and revokes", async () => {
    const { calls, DRIVE } = setup();
    const { call } = await harness(DRIVE);
    await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "person", id: "usr_2" }, role: "editor" });
    expect(calls.at(-1)!.args[2]).toEqual({ grantee: { kind: "person", userId: "usr_2" }, role: "editor" });
    await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "agent", id: "agt_01scout00" }, role: "viewer" });
    expect(calls.at(-1)!.args[2]).toEqual({ grantee: { kind: "agent", agentId: "agt_01scout00" }, role: "viewer" });
    const ws = await call("POST", `/api/drive/items/${FOLDER}/shares`, { to: { kind: "workspace" }, role: "viewer" });
    expect(calls.at(-1)!.args[2]).toEqual({ grantee: { kind: "workspace", orgId: "org_1" }, role: "viewer" });
    expect(ws.body).toMatchObject({ share: { id: SHARE, kind: "workspace", name: "Northwind" } });
    const link = await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "link", days: 7 }, role: "viewer" });
    expect(link.body).toMatchObject({ linkUrl: "https://drive.example/l/dlk_x", share: { kind: "link", ref: null } });
    const expiresAt = (calls.at(-1)!.args[2] as { expiresAt: string }).expiresAt;
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    const n = calls.length;
    expect((await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "link", days: 365 }, role: "viewer" })).status).toBe(400);
    expect((await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "agent", id: "x" }, role: "viewer" })).status).toBe(400);
    expect((await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "workspace" }, role: "owner" })).status).toBe(400);
    // Replacement links only apply to files.
    expect((await call("POST", `/api/drive/items/${FOLDER}/shares`, { to: { kind: "link", days: 7 }, role: "editor" })).status).toBe(400);
    expect(calls.length).toBe(n);
    await call("POST", `/api/drive/shares/${SHARE}/revoke`, {});
    expect(calls.at(-1)).toEqual({ method: "unshare", args: [CALLER, SHARE] });
  });

  it("opens read-only folder links on the trusted Web origin", async () => {
    const token = "dfv_" + "k".repeat(40);
    const { DRIVE } = setup({ share: () => ok({ shareId: SHARE, linkUrl: "/r/" + token }) });
    const { call } = await harness(DRIVE);
    const link = await call("POST", `/api/drive/items/${FOLDER}/shares`, { to: { kind: "link", days: 7 }, role: "viewer" });
    expect(link.body).toMatchObject({ linkUrl: ORIGIN + "/r/" + token, share: { kind: "link", role: "viewer" } });
  });

  it("says where each search result lives, so Move opens in its space and folder", async () => {
    const { DRIVE } = setup({ search: () => ok([file({ space: { kind: "private", userId: "usr_1" }, folderId: FOLDER }), file({ id: "fil_bbbbbbbbbbbbbbbb", space: { kind: "app", appId: "operate" } })]) });
    const { call } = await harness(DRIVE);
    const r = await call("GET", "/api/drive/search?q=plan");
    expect(r.body).toMatchObject([{ id: FILE, space: "private", folder: FOLDER }, { id: "fil_bbbbbbbbbbbbbbbb", folder: null }]);
    expect((r.body as unknown as Record<string, unknown>[])[1]).not.toHaveProperty("space");
  });

  it("lists a folder's grants for the share sheet", async () => {
    const { calls, DRIVE } = setup({ getFolder: () => ok({ ...folder(), shares: [{ id: SHARE, target: { kind: "folder", id: FOLDER }, grantee: { kind: "person", userId: "usr_2" }, role: "editor", expiresAt: null, createdAt: at }] }) });
    const { call } = await harness(DRIVE);
    expect(await call("GET", `/api/drive/folders/${FOLDER}`)).toMatchObject({ status: 200, body: { shares: [{ id: SHARE, kind: "person", ref: "usr_2", role: "editor" }] } });
    expect(calls.at(-1)).toEqual({ method: "getFolder", args: [CALLER, FOLDER] });
    expect((await call("GET", "/api/drive/folders/../x")).status).toBe(404);
  });

  it("answers Drive's refusals as the app's codes, never with Drive's words", async () => {
    const codes: [string, number, string][] = [
      ["not_found", 404, "not_found"],
      ["blocked", 404, "not_found"],
      ["invalid", 400, "invalid"],
      ["forbidden", 403, "forbidden"],
      ["quota_exceeded", 413, "full"],
      ["too_large", 413, "too_large"],
      ["payment_required", 402, "unpaid"],
      ["inspection_held", 503, "inspection_held"],
      ["preserved", 423, "preserved"],
      ["conflict", 409, "conflict"],
      ["idempotency_conflict", 409, "conflict"],
      ["link_exhausted", 409, "conflict"],
      ["rate_limited", 429, "unavailable"],
      ["copy_widens", 403, "forbidden"],
      ["upload_closed", 409, "conflict"],
      ["unavailable", 503, "unavailable"],
      ["new_service_reason", 503, "unavailable"],
      ["constructor", 503, "unavailable"],
      ["__proto__", 503, "unavailable"],
    ];
    for (const [code, status, error] of codes) {
      const { DRIVE } = setup({ rename: () => no(code) });
      const { call } = await harness(DRIVE);
      const r = await call("POST", `/api/drive/items/${FILE}/rename`, { name: "x" });
      expect({ status: r.status, body: r.body }).toEqual({ status, body: { error } });
    }
  });

  it("answers pending when Drive is not bound", async () => {
    const { call } = await harness(undefined as unknown as DriveService);
    expect((await call("GET", "/api/drive")).status).toBe(501);
  });
});

describe("Drive's shapes for the page", () => {
  const viewer = { id: "usr_1", name: "Ada" };
  it("the trash keeps only what is trashed, newest first; every other view drops it and blocked files", () => {
    const l = {
      folder: null,
      folders: [folder(), folder({ id: "fld_gone000000000000", name: "Old", trashedAt: "2026-12-07T00:00:00.000Z" })],
      files: [file(), file({ id: "fil_bin0000000000000", trashedAt: "2026-12-08T00:00:00.000Z" }), file({ id: "fil_bad0000000000000", scan: "blocked" })],
    };
    expect(toDriveItems(l, viewer).map((d) => d.id)).toEqual([FOLDER, FILE]);
    const trash = toDriveItems(l, viewer, { trash: true });
    expect(trash.map((d) => [d.id, d.trashedAt])).toEqual([
      ["fld_gone000000000000", "2026-12-07T00:00:00.000Z"],
      ["fil_bin0000000000000", "2026-12-08T00:00:00.000Z"],
    ]);
  });

  it("names the viewer's own workspace on a share, and only that", () => {
    const ws = { id: "org_1", name: "Northwind" };
    const base = { id: SHARE, target: { kind: "file" as const, id: FILE }, role: "viewer" as const, expiresAt: null, createdAt: at };
    expect(toDriveShare({ ...base, grantee: { kind: "workspace", orgId: "org_1" } }, ws)).toMatchObject({ kind: "workspace", ref: "org_1", name: "Northwind" });
    expect(toDriveShare({ ...base, grantee: { kind: "workspace", orgId: "org_2" } }, ws)).toMatchObject({ ref: "org_2", name: null });
    expect(toDriveShare({ ...base, grantee: { kind: "link" } }, ws)).toMatchObject({ kind: "link", ref: null });
  });

  it("names people from Accounts' members, says who left, and names only the viewer when Accounts did not answer", () => {
    const ws = { id: "org_1", name: "Northwind" };
    const base = { id: SHARE, target: { kind: "file" as const, id: FILE }, role: "viewer" as const, expiresAt: null, createdAt: at };
    const people = new Map([["usr_2", "Ben Ito"]]);
    const me = { id: "usr_1", name: "Ada" };
    const person = (userId: string) => ({ ...base, grantee: { kind: "person" as const, userId } });
    expect(toDriveShare(person("usr_2"), ws, people, me)).toMatchObject({ kind: "person", ref: "usr_2", name: "Ben Ito" });
    expect(toDriveShare(person("usr_gone"), ws, people, me)).toMatchObject({ ref: "usr_gone", name: FORMER_MEMBER });
    expect(toDriveShare(person("usr_1"), ws, people, me)).toMatchObject({ name: "Ada" });
    expect(toDriveShare(person("usr_2"), ws, null, me)).toMatchObject({ ref: "usr_2", name: null });
    expect(toDriveShare(person("usr_1"), ws, null, me)).toMatchObject({ name: "Ada" });
    // Agents are not named until the agents surface lands.
    expect(toDriveShare({ ...base, grantee: { kind: "agent", agentId: "agt_01scout" } }, ws, people, me)).toMatchObject({ kind: "agent", name: null });
  });

  it("a file's detail marks its current version", () => {
    const d = toDriveDetail({ ...file(), versions: [{ id: VER, version: 2, bytes: 12, createdAt: at }, { id: "ver_old0000000000000", version: 1, bytes: 4, createdAt: at }], shares: [] }, viewer, { id: "org_1", name: "Northwind" });
    expect(d.versions.map((v) => [v.version, v.current])).toEqual([
      [2, true],
      [1, false],
    ]);
    expect(d.item.by.name).toBe("Ada");
  });
});

describe("/api/drive names the people shares are to", () => {
  const ISSUER = "https://accounts.admetos.test";
  const MEMBERS = {
    members: [
      { userId: "usr_1", name: "Ada", email: "ada@example.com", role: "admin", teams: [] },
      { userId: "usr_2", name: "Ben Ito", email: "ben@example.com", role: "member", teams: [] },
    ],
    teams: [],
  };
  const shares = [
    { id: SHARE, target: { kind: "file", id: FILE }, grantee: { kind: "person", userId: "usr_2" }, role: "editor", expiresAt: null, createdAt: at },
    { id: "shr_dddddddddddddddd", target: { kind: "file", id: FILE }, grantee: { kind: "person", userId: "usr_left" }, role: "viewer", expiresAt: null, createdAt: at },
  ];
  afterEach(() => vi.unstubAllGlobals());

  function accounts(answer: () => Response | Promise<Response>) {
    const asked: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      asked.push({ url, auth: new Headers(init.headers).get("authorization") });
      return answer();
    });
    return asked;
  }

  async function withIssuer(drive: DriveService) {
    const h = await harness(drive);
    (h.env as unknown as { ISSUER: string }).ISSUER = ISSUER;
    return h;
  }

  it("asks Accounts once per request, as the person, and names members and former members", async () => {
    const asked = accounts(() => new Response(JSON.stringify(MEMBERS), { status: 200 }));
    const { DRIVE } = setup({ get: () => ok({ ...file(), versions: [], shares }), getFolder: () => ok({ ...folder(), shares }) });
    const { call } = await withIssuer(DRIVE);
    const f = await call("GET", `/api/drive/files/${FILE}`);
    expect(f.status).toBe(200);
    expect((f.body!.shares as { ref: string; name: string }[]).map((s) => [s.ref, s.name])).toEqual([
      ["usr_2", "Ben Ito"],
      ["usr_left", "Former member"],
    ]);
    expect(asked).toEqual([{ url: `${ISSUER}/v1/orgs/org_1/members`, auth: "Bearer at" }]);
    const d = await call("GET", `/api/drive/folders/${FOLDER}`);
    expect((d.body!.shares as { name: string }[]).map((s) => s.name)).toEqual(["Ben Ito", "Former member"]);
    expect(asked).toHaveLength(2);
    const s = await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "person", id: "usr_2" }, role: "viewer" });
    expect(s.body).toMatchObject({ share: { kind: "person", ref: "usr_2", name: "Ben Ito" } });
    expect(asked).toHaveLength(3);
  });

  it("does not ask Accounts when no share names someone else, nor for a listing", async () => {
    const asked = accounts(() => new Response(JSON.stringify(MEMBERS), { status: 200 }));
    const { DRIVE } = setup({ get: () => ok({ ...file(), versions: [], shares: [{ ...shares[0]!, grantee: { kind: "person", userId: "usr_1" } }] }) });
    const { call } = await withIssuer(DRIVE);
    const f = await call("GET", `/api/drive/files/${FILE}`);
    expect((f.body!.shares as { name: string }[])[0]!.name).toBe("Ada");
    await call("GET", "/api/drive");
    await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "workspace" }, role: "viewer" });
    expect(asked).toEqual([]);
  });

  it("still answers, by id as before, when Accounts fails, refuses, or answers nonsense", async () => {
    for (const answer of [() => Promise.reject(new Error("down")), () => new Response("{}", { status: 503 }), () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }), () => new Response(JSON.stringify({ members: "nope" }), { status: 200 })]) {
      accounts(answer as () => Promise<Response>);
      const { DRIVE } = setup({ get: () => ok({ ...file(), versions: [], shares }) });
      const { call } = await withIssuer(DRIVE);
      const f = await call("GET", `/api/drive/files/${FILE}`);
      expect(f.status).toBe(200);
      expect((f.body!.shares as { name: string | null }[]).map((s) => s.name)).toEqual([null, null]);
    }
  });
});

describe("file requests (ADR 0053 decision 18)", () => {
  const TOKEN = `dfr_${"r".repeat(40)}`;
  const anon = (env: Env) => async (method: string, path: string, body?: BodyInit | object, headers: Record<string, string> = {}) => {
    const raw = body instanceof Uint8Array || typeof body === "string" ? body : body ? JSON.stringify(body) : undefined;
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, "cf-connecting-ip": "203.0.113.9", ...(raw && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}), ...headers }, body: raw as BodyInit | undefined }), env);
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : null, headers: res.headers };
  };
  const holder = { fileRequest: () => ok({ folderName: "Receipts", note: "Q4", expiresAt: at }), startRequestUpload: () => ok({ uploadId: "upl_ffffffffffffffff", url: "https://drive.example/r/x/uploads/upl_ffffffffffffffff", token: "dut_secretsecretsecretsecretsecret00", partBytes: 8 * 1024 * 1024, parts: 1, expiresAt: at }), requestPutPart: (_a: never, _id: never, _t: never, n: never) => ok({ n, bytes: 2 }), requestUploadStatus: () => ok({ status: "open", parts: 1, received: [], expiresAt: at }), completeRequestUpload: () => ok({ name: "a.txt", bytes: 2, blocked: false }), abortRequestUpload: () => ok(null) };

  it("makes one on a folder as the person, shows its link once, and refuses an end past 30 days", async () => {
    const { calls, DRIVE } = setup({ requestFiles: () => ok({ shareId: SHARE, token: TOKEN, expiresAt: at }) });
    const { call } = await harness(DRIVE);
    const r = await call("POST", `/api/drive/folders/${FOLDER}/requests`, { days: 7, note: "Q4 receipts" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ share: { id: SHARE, kind: "link", ref: null, name: null, role: "upload", expiresAt: at }, linkUrl: `${ORIGIN}/r/${TOKEN}` });
    expect(calls.at(-1)).toMatchObject({ method: "requestFiles", args: [CALLER, FOLDER, { note: "Q4 receipts" }] });
    expect((await call("POST", `/api/drive/folders/${FOLDER}/requests`, { days: 90 })).status).toBe(400);
    expect((await call("POST", `/api/drive/folders/${FOLDER}/requests`, { days: 7, note: "x".repeat(201) })).status).toBe(400);
    expect((await call("POST", `/api/drive/folders/${FILE}/requests`, { days: 7 })).status).toBe(404);
    expect(calls.filter((c) => c.method === "requestFiles")).toHaveLength(1);
    // A cross-site form cannot make one.
    expect((await call("POST", `/api/drive/folders/${FOLDER}/requests`, { days: 7 }, "https://evil.test")).status).toBe(403);
  });

  it("passes reviewed upload caps and rejects invalid values before contacting storage", async () => {
    const { calls, DRIVE } = setup({ requestFiles: () => ok({ shareId: SHARE, token: TOKEN, expiresAt: at }) });
    const { call } = await harness(DRIVE);
    const path = "/api/drive/folders/" + FOLDER + "/requests";
    for (const bad of [{maxFiles:0},{maxFiles:1.1},{maxFiles:1001},{maxBytes:"1"},{maxBytes:-1},{maxBytes:10 * 1024 ** 3+1}]) {
      expect((await call("POST", path, {days:1,...bad})).status).toBe(400);
    }
    const caps={maxFiles:2,maxBytes:1024**2};
    expect((await call("POST",path,{days:7,...caps})).status).toBe(200);
    expect(calls.filter(c=>c.method==="requestFiles")).toHaveLength(1);
    expect(calls.at(-1)).toMatchObject({method:"requestFiles", args:[CALLER,FOLDER,caps]});
  });

  it("cancels streamed file requests without disclosing the upload credential", async () => {
    const { calls, DRIVE } = setup(holder);
    const { env } = await harness(DRIVE);
    const prefix = `/api/requests/${TOKEN}/uploads`;
    const start = await anon(env)("POST", prefix, { name: "a.txt", bytes: 2 });
    const path = `${prefix}/${start.body!.handle}/parts/1`;
    const input = streamed([new Uint8Array(8 * 1024 * 1024 + 1), Uint8Array.of(1)], {
      origin: ORIGIN, "cf-connecting-ip": "203.0.113.9",
    });
    const response = await worker.fetch(new Request(ORIGIN + path, input.init), env);
    expect(response.status).toBe(413);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.json()).toEqual({ error: "too_large" });
    expect(input.cancel).toHaveBeenCalledOnce();
    expect(calls.map((c) => c.method)).toEqual(["startRequestUpload"]);
    expect((await anon(env)("POST", path, Uint8Array.of(1, 2))).status).toBe(200);
  });

  it("serves the holder without a session, through a handle bound to the request, and nothing else", async () => {
    const { calls, DRIVE } = setup(holder);
    const { env } = await harness(DRIVE);
    const req = anon(env);
    const info = await req("GET", `/api/requests/${TOKEN}`);
    expect(info.status).toBe(200);
    expect(info.body).toEqual({ folder: "Receipts", note: "Q4", expiresAt: at });
    expect(info.headers.get("referrer-policy")).toBe("no-referrer");
    expect(calls.at(-1)).toEqual({ method: "fileRequest", args: [{ token: TOKEN, address: "203.0.113.9" }] });
    const start = await req("POST", `/api/requests/${TOKEN}/uploads`, { name: "a.txt", bytes: 2 });
    expect(start.status).toBe(201);
    const handle = start.body!.handle as string;
    expect(JSON.stringify(start.body)).not.toContain("dut_");
    expect((await req("POST", `/api/requests/${TOKEN}/uploads/${handle}/parts/1`, new Uint8Array([1, 2]))).body).toEqual({ n: 1 });
    expect(calls.at(-1)).toMatchObject({ method: "requestPutPart", args: [{ token: TOKEN, address: "203.0.113.9" }, "upl_ffffffffffffffff", "dut_secretsecretsecretsecretsecret00", 1, new Uint8Array([1, 2])] });
    expect((await req("GET", `/api/requests/${TOKEN}/uploads/${handle}`)).body).toEqual({ state: "open", received: [] });
    expect((await req("POST", `/api/requests/${TOKEN}/uploads/${handle}/complete`)).body).toEqual({ name: "a.txt", bytes: 2, blocked: false });
    // The handle opens nothing under another request, nor on the person's own upload routes.
    const other = `dfr_${"o".repeat(40)}`;
    expect((await req("POST", `/api/requests/${other}/uploads/${handle}/complete`)).status).toBe(404);
    expect((await req("POST", `/api/drive/uploads/${handle}/complete`)).status).toBe(401);
    // Writes come only from this origin.
    expect((await req("POST", `/api/requests/${TOKEN}/uploads`, { name: "a", bytes: 1 }, { origin: "https://evil.test" })).status).toBe(403);
  });

  it("answers every dead or malformed token with the same 404, and a spent limit with 429", async () => {
    const { calls, DRIVE } = setup({ ...holder, fileRequest: (a: never) => ((a as { token: string }).token === TOKEN ? no("rate_limited") : no("not_found")) });
    const { env } = await harness(DRIVE);
    const req = anon(env);
    const bodies = new Set<string>();
    for (const t of [`dfr_${"x".repeat(40)}`, "nonsense", "dfr_short", "%ff", "dfr_%"]) {
      const r = await req("GET", `/api/requests/${t}`);
      expect(r.status).toBe(404);
      bodies.add(JSON.stringify(r.body));
    }
    expect(bodies).toEqual(new Set([JSON.stringify({ error: "not_found" })]));
    expect(calls.filter((c) => c.method === "fileRequest")).toHaveLength(5);
    const subpath = await req("GET", `/api/requests/${TOKEN}/uploads/%`);
    expect(subpath).toMatchObject({ status: 404, body: { error: "not_found" } });
    expect(subpath.headers.get("referrer-policy")).toBe("no-referrer");
    expect(subpath.headers.get("x-robots-tag")).toBe("noindex");
    expect(subpath.headers.get("cache-control")).toContain("no-store");
    expect(calls).toHaveLength(5);
    // A malformed token never reaches Drive as itself.
    expect(calls.map((c) => (c.args[0] as { token: string }).token)).not.toContain("nonsense");
    expect((await req("GET", `/api/requests/${TOKEN}`)).status).toBe(429);
  });

  it("serves the request page without a referrer, uncached and unindexed", async () => {
    const { DRIVE } = setup();
    const { env } = await harness(DRIVE);
    const page = await worker.fetch(new Request(`${ORIGIN}/r/${TOKEN}`), { ...env, ASSETS: { fetch: async () => new Response("<html></html>", { headers: { "content-type": "text/html" } }) } } as unknown as Env);
    expect(page.status).toBe(200);
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("cache-control")).toBe("no-store");
  });

  it("marks only a matching signed-in actor as You across files and folders", () => {
    const viewer = { id: "usr_1", name: "Ada" };
    const listing = {
      folder: null,
      folders: [folder({ createdBy: { type: "user", id: viewer.id } })],
      files: [
        file(),
        file({ id: "fil_zzzzzzzzzzzzzzzz", createdBy: { type: "user", id: "usr_2" } }),
        file({ id: "fil_yyyyyyyyyyyyyyyy", createdBy: { type: "agent", id: viewer.id } }),
      ],
    };
    const authors = toDriveItems(listing, viewer, { people: new Map([["usr_2", viewer.name]]) }).map((i) => i.by);
    expect(authors).toEqual([
      { kind: "user", name: "Ada", self: true },
      { kind: "user", name: "Ada", self: true },
      { kind: "user", name: "Ada" },
      { kind: "agent", name: null },
    ]);
  });

  it("names a file a request brought in, and a request among a folder's grants", () => {
    const item = toDriveItems({ folder: null, folders: [], files: [file({ createdBy: { type: "link", id: SHARE } })] }, { id: "usr_1", name: "Ada" });
    expect(item[0]!.by).toEqual({ kind: "link", name: null });
    expect(toDriveShare({ id: SHARE, target: { kind: "folder", id: FOLDER }, grantee: { kind: "link" }, role: "upload", expiresAt: at, createdAt: at }, { id: "org_1", name: "Northwind" })).toMatchObject({ kind: "link", role: "upload" });
  });
});

describe("activity, edit links, Stored and open with (ADR 0053 decisions 23 to 26)", () => {
  const EDIT = `dle_${"e".repeat(40)}`;
  afterEach(() => vi.unstubAllGlobals());
  const anon = (env: Env) => async (method: string, path: string, body?: object) => {
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, "cf-connecting-ip": "203.0.113.9", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }), env);
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
  };

  it("reads activity with names, and refuses a malformed target or cursor before Drive", async () => {
    const { calls, DRIVE } = setup({
      activity: () => ok({ items: [{ id: "aud_1", at, action: "file.renamed", actor: { type: "user", id: "usr_1" }, target: FILE, targetName: "Plan.md" }, { id: "aud_2", at, action: "file.created", actor: { type: "agent", id: "agt_x" }, target: FILE, targetName: "Plan.md" }], cursor: null }),
    });
    const { call } = await harness(DRIVE);
    const r = await call("GET", `/api/drive/activity?target=${FILE}`);
    expect(r.body).toEqual({
      items: [
        { id: "aud_1", at, action: "file.renamed", by: { kind: "user", name: "Ada" }, target: FILE, targetName: "Plan.md" },
        { id: "aud_2", at, action: "file.created", by: { kind: "agent", name: null }, target: FILE, targetName: "Plan.md" },
      ],
      cursor: null,
    });
    expect(calls.at(-1)).toEqual({ method: "activity", args: [CALLER, { target: FILE }] });
    const n = calls.length;
    expect((await call("GET", "/api/drive/activity?target=nope")).status).toBe(400);
    expect((await call("GET", "/api/drive/activity?cursor=1;drop")).status).toBe(400);
    expect(calls.length).toBe(n);
  });

  it("makes an edit link that opens on this origin, a week at most, and turns them on, and has no web path to remember a folder", async () => {
    const { calls, DRIVE } = setup({ share: () => ok({ shareId: SHARE, linkUrl: `https://drive.example/l/${EDIT}` }), setEditLinks: () => ok(null) });
    const { call } = await harness(DRIVE);
    const r = await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "link", days: 7 }, role: "editor" });
    expect(r.body!.linkUrl).toBe(`${ORIGIN}/r/${EDIT}`);
    expect((await call("POST", `/api/drive/items/${FILE}/shares`, { to: { kind: "link", days: 30 }, role: "editor" })).status).toBe(400);
    await call("POST", "/api/drive/settings/edit-links", { on: true });
    expect(calls.at(-1)).toEqual({ method: "setEditLinks", args: [CALLER, true] });
    const n = calls.length;
    expect((await call("POST", `/api/drive/folders/${FOLDER}/remember`, { on: false })).status).toBe(404);
    expect(calls.length).toBe(n);
    expect((await call("POST", "/api/drive/settings/edit-links", { on: "yes" })).status).toBe(404);
  });

  it("asks Accounts, as the person, which apps installed in the workspace open the file, and answers none when it cannot", async () => {
    const { DRIVE } = setup();
    const { call, env } = await harness(DRIVE);
    (env as unknown as { ISSUER: string }).ISSUER = "https://accounts.test";
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
      seen.push(String(u), new Headers(init?.headers).get("authorization") ?? "");
      return new Response(JSON.stringify({ openers: [{ app: "operate", label: "Operate", url: "https://operate.test/open?f=x" }, { app: "bad", label: "Bad", url: "javascript:alert(1)" }] }));
    });
    expect((await call("GET", `/api/drive/files/${FILE}/open-with`)).body).toEqual([{ app: "operate", label: "Operate", url: "https://operate.test/open?f=x" }]);
    expect(seen.slice(0, 2)).toEqual([`https://accounts.test/v1/orgs/org_1/openers?urn=${encodeURIComponent(`urn:admetos:drive:file:${FILE}`)}&type=text%2Fmarkdown`, "Bearer at"]);
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 403 }));
    expect((await call("GET", `/api/drive/files/${FILE}/open-with`)).body).toEqual([]);
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    expect((await call("GET", `/api/drive/files/${FILE}/open-with`)).body).toEqual([]);
  });

  it("serves an edit link's holder the file's name and takes a new version", async () => {
    const { calls, DRIVE } = setup({
      editLink: () => ok({ name: "Plan.md", bytes: 12, mediaType: "text/markdown", expiresAt: at }),
      startEditUpload: () => ok({ uploadId: "upl_ffffffffffffffff", url: "x", token: "dut_secretsecretsecretsecretsecret00", partBytes: 8 * 1024 * 1024, parts: 1, expiresAt: at }),
    });
    const { env } = await harness(DRIVE);
    const req = anon(env);
    expect((await req("GET", `/api/requests/${EDIT}`)).body).toEqual({ folder: "Plan.md", note: null, expiresAt: at, edit: true });
    const start = await req("POST", `/api/requests/${EDIT}/uploads`, { name: "Plan v2.md", bytes: 2 });
    expect(start.status).toBe(201);
    expect(calls.at(-1)).toEqual({ method: "startEditUpload", args: [{ token: EDIT, address: "203.0.113.9" }, { bytes: 2 }] });
  });
});

describe("Files web routes", () => {
  it("only accepts known folder colors and complete layout settings", async () => {
    const settings = { layout: "grid", sort: "size", ascending: false } as const;
    const { DRIVE, calls } = setup({ preference: () => ok(null), display: () => ok(settings) });
    const { call } = await harness(DRIVE);
    const color = (id: string, color: unknown) => call("POST", "/api/drive/items/" + id + "/preference", { action: { color } });
    expect((await color(FOLDER, "teal")).status).toBe(200);
    expect(calls.at(-1)).toEqual({ method: "preference", args: [CALLER, FOLDER, { color: "teal" }] });
    expect((await color(FOLDER, null)).status).toBe(200);
    expect((await call("GET", "/api/drive/display")).body).toEqual(settings);
    expect((await call("POST", "/api/drive/display", settings)).body).toEqual(settings);
    expect(calls.at(-1)).toEqual({ method: "display", args: [CALLER, settings] });
    const n = calls.length;
    expect((await color(FOLDER, "#777")).status).toBe(400);
    expect((await color(FILE, "blue")).status).toBe(400);
    for (const changes of [{ sort: "other" }, { layout: "tiles" }, { ascending: 1 }])
      expect((await call("POST", "/api/drive/display", { ...settings, ...changes })).status).toBe(400);
    expect(calls).toHaveLength(n);
  });

  it("maps collections, per-user preferences, limits, versions and plans", async () => {
    const { DRIVE, calls } = setup({
      library: () => ok({ folder: null, folders: [], files: [file()], readOnly: [FILE], preferences: { [FILE]: { starred: true } }, cursor: "100" }),
      preference: () => ok(null),
      usage: () => ({ bytes: 10, quota: 100, reservedBytes: 20, maxFileBytes: 40, freeBytes: 5, microsPerGiBMonth: 20000, writesHeld: false }),
      planBulk: () => ok({ count: 1, plan: "p", digest: "abc", unchanged: 0, refused: 0 }),
    });
    const { call } = await harness(DRIVE);
    const listing = await call("GET", "/api/drive?view=search&q=plan&cursor=10");
    expect(listing.body).toMatchObject({ items: [{ id: FILE, versionId: VER, mediaType: "text/markdown", starred: true, readOnly: true }], cursor: "100" });
    expect(calls[0]).toMatchObject({ method: "library", args: [CALLER, { view: "search", query: "plan", cursor: "10" }] });
    expect((await call("POST", "/api/drive/items/" + FILE + "/preference", { action: "star" })).status).toBe(200);
    expect(calls.at(-1)).toEqual({ method: "preference", args: [CALLER, FILE, "star"] });
    expect((await call("GET", "/api/drive/usage")).body).toMatchObject({ reservedBytes: 20, freeBytes: 5, maxFileBytes: 40, writesHeld: false });
    expect((await call("POST", "/api/drive/plans/bulk", { op: "move", files: [FILE], folder: FOLDER })).status).toBe(200);
    expect(calls.at(-1)).toEqual({ method: "planBulk", args: [CALLER, { op: "move", files: [FILE], folderId: FOLDER }] });
    const n = calls.length;
    for (const url of ["?view=home", "?view=trash&folder=" + FOLDER, "?view=recent&trash=1", "/archive?file=" + FOLDER])
      expect((await call("GET", "/api/drive" + url)).status).toBe(400);
    expect((await call("POST", "/api/drive/plans/bulk", { op: "trash", files: Array(101).fill(FILE) })).status).toBe(400);
    expect((await call("POST", "/api/drive/items/" + FILE + "/preference", { action: "all" })).status).toBe(400);
    expect((await call("POST", "/api/drive/uploads", { name: "x", bytes: 1, baseVersionId: VER })).status).toBe(400);
    expect(calls).toHaveLength(n);
  });
  it("passes a media response and a batch ZIP through RPC without JSON buffering", async () => {
    const { DRIVE, calls } = setup({
      content: () => ok(new Response("234", { status: 206, headers: { "content-range": "bytes 2-4/12" } })),
      archive: () => ok(new Response("archive", { headers: { "content-type": "application/zip" } })),
    });
    const { env } = await harness(DRIVE);
    const cookie = SESSION_COOKIE + "=" + await seal(await sealKey(KEY), SESSION_COOKIE, { sid: record.sid, sub: record.sub }, 600);
    const get = (url: string) => worker.fetch(new Request(ORIGIN + "/api/drive/" + url, { headers: { cookie, range: "bytes=2-4" } }), env);
    const media = await get("files/" + FILE + "/content?v=" + VER + "&download=1");
    expect(media.status).toBe(206);
    expect(media.headers.get("content-range")).toBe("bytes 2-4/12");
    expect(await media.text()).toBe("234");
    expect(calls.at(-1)).toEqual({ method: "content", args: [CALLER, FILE, { versionId: VER, range: "bytes=2-4", download: true }] });
    expect((await get("files/" + FILE + "/content?v=" + VER + "&offline=1")).status).toBe(206);
    expect(calls.at(-1)).toMatchObject({ method: "content", args: [CALLER, FILE, { versionId: VER, offline:true }] });
    expect((await get("archive?file=" + FILE)).headers.get("content-type")).toBe("application/zip");
    expect(calls.at(-1)).toEqual({ method: "archive", args: [CALLER, [FILE]] });
    expect(await (await get("archive?file=" + FILE + "&folder=" + FOLDER + "&check=1")).json()).toEqual({ ready: true });
    expect(calls.at(-1)).toEqual({ method: "archive", args: [CALLER, [FILE, FOLDER]] });
  });
  it("prevents a transfer from following a person to a different workspace", async () => {
    const { DRIVE } = setup();
    const original = await harness(DRIVE);
    const other = await harness(DRIVE, { ...record, org: { ...record.org!, id: "org_two" } });
    const t = await original.call("POST", "/api/drive/uploads", { name: "notes", bytes: 10 });
    expect((await other.call("GET", "/api/drive/uploads/" + t.body!.handle)).status).toBe(404);
  });
  it("verifies picker target twice and releases only minimal, pinned metadata", async () => {
    const { driveApi } = await import("../worker/drive");
    const source = file({ orgId: "org_1" });
    const { DRIVE, calls } = setup({ get: (_c,_id,purpose) => ok({...source,pickerAllowed:purpose==="picker"}), versionAction: () => ok(null), attach: () => ok({ ...source, name: "Attached copy" }) });
    const target = { app: "notes", origin: "https://notes.example.com", workspace: "org_1", mode: "reference" as const };
    const selected = { id: FILE, versionId: VER };
    const url = new URL(ORIGIN + "/api/drive/picker");
    let connected = true;
    const ask = (input: unknown) => driveApi(new Request(url, { method: "POST", body: JSON.stringify(input) }), DRIVE, record, url, KEY, undefined, undefined,
      async (v) => connected ? { ...v, name: "Notes" } : null);
    expect(await (await ask(target))!.json()).toEqual({ ...target, name: "Notes" });
    expect(calls).toHaveLength(0);
    connected = false;
    expect((await ask({ ...target, file: selected }))!.status).toBe(403);
    connected = true;
    for (const bad of [{ origin: target.origin + "/redirect" }, { workspace: "unrelated" }, { mode: "full" }, { origin: "*" }])
      expect((await ask({ ...target, file: selected, ...bad }))!.status).toBe(403);
    expect(calls).toHaveLength(0);
    const ref = await (await ask({ ...target, file: selected }))!.json();
    expect(calls.at(-1)).toEqual({method:"versionAction",args:[CALLER,FILE,VER,"keep",target.app]});
    const latest=await (await ask({...target,file:{...selected,tracking:"latest"}}))!.json();
    expect(latest).toMatchObject({file:{tracking:"latest"}});
    expect(calls.at(-1)?.method).toBe("get");
    expect(ref).toEqual({ ...target, name: "Notes", file: { ...selected, urn: source.urn, name: source.name, bytes: source.bytes, mediaType: source.mediaType } });
    expect((await ask({ ...target, file: { ...selected, versionId: "ver_xxxxxxxxxxxxxxxx" } }))!.status).toBe(409);
    expect((await ask({ ...target, mode: "copy", file: selected }))!.status).toBe(200);
    expect(calls.at(-1)).toEqual({ method: "attach", args: [CALLER, FILE, VER, target.app] });
  });
});

describe("bounded Files selections",()=>{
  it.each([
    ["blocked", 404, "not_found"],
    ["copy_widens", 403, "forbidden"],
    ["quota_exceeded", 413, "full"],
    ["new_service_reason", 503, "unavailable"],
    ["constructor", 503, "unavailable"],
  ] as const)("exposes the same public refusal for one choice and a batch (%s)", async (code, status, error) => {
    const { driveApi } = await import("../worker/drive");
    const { DRIVE, calls } = setup({ get: () => no(code) });
    const url = new URL(ORIGIN + "/api/drive/picker");
    const ask = async (choice: object) => {
      const input = { mode: "copy", app: "notes", origin: "https://notes.example.com", workspace: "org_1", ...choice };
      const request = new Request(url, { method: "POST", body: JSON.stringify(input) });
      return (await driveApi(request, DRIVE, record, url, KEY, undefined, undefined, async (v) => ({ ...v, name: "Notes" })))!;
    };
    const choice = { id: FILE, versionId: VER };
    const single = await ask({ file: choice });
    expect(single.status).toBe(status);
    expect(await single.json()).toEqual({ error });
    const multiple = await ask({ files: [choice], rules: { maxFiles: 2 } });
    expect(multiple.status).toBe(200);
    expect(await multiple.json()).toMatchObject({ files: [], failed: [{ id: FILE, error }] });
    expect(calls.map((c) => c.method)).toEqual(["get", "get"]);
  });

  it("requires a recipient decision before returning any metadata or issuing pins, grants or copies", async () => {
    const { driveApi } = await import("../worker/drive");
    let allowed = false;
    const { DRIVE, calls } = setup({
      get: () => ok(file({ orgId: "org_1" })),
      getFolder: (_caller, _id, purpose) =>
        ok({ ...folder({ orgId: "org_1" }), ...(allowed && purpose === "picker" ? { pickerAllowed: true } : {}) }),
    });
    const url = new URL(ORIGIN + "/api/drive/picker");
    const ask = async (data: object) => {
      const input = { app: "notes", origin: "https://notes.example.com", workspace: "org_1", ...data };
      const request = new Request(url, { method: "POST", body: JSON.stringify(input) });
      return (await driveApi(request, DRIVE, record, url, KEY, undefined, undefined, async (v) => ({ ...v, name: "Notes" })))!;
    };
    const selected = { id: FILE, versionId: VER };
    for (const body of [
      { mode: "reference", file: { ...selected, tracking: "latest" } },
      { mode: "reference", file: { ...selected, tracking: "keep" } },
      { mode: "copy", file: selected },
      { mode: "grant", file: { ...selected, action: "read", tracking: "keep", days: 1 } },
      { mode: "folder", folder: FOLDER },
    ]) {
      const response = await ask(body);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toMatch(/Plan\.md|Reports/);
    }
    expect(calls.map((c) => c.method)).toEqual(["get", "get", "get", "get", "getFolder"]);
    expect(calls.every((c) => c.args[2] === "picker")).toBe(true);
    allowed = true;
    const response = await ask({ mode: "folder", folder: FOLDER });
    expect(await response.json()).toMatchObject({ folder: { id: FOLDER, name: "Reports" } });
  });
 it("checks every source before copying, reports partial failures and binds grants to a verified target",async()=>{
    const { driveApi }=await import("../worker/drive");
    const second="fil_bbbbbbbbbbbbbbbb";
    const source=(id:string)=>file({id,orgId:"org_1",urn:("urn:admetos:drive:file:"+id) as DriveFile["urn"]});
    const { DRIVE,calls }=setup({get:(_c,id,purpose)=>ok({...source(id),pickerAllowed:purpose==="picker"}), attach:(_c,id)=>ok(source(id)), command:()=>no("forbidden")});
    const target={app:"notes",origin:"https://notes.example.com",workspace:"org_1",mode:"copy"};
    const url=new URL(ORIGIN+"/api/drive/picker");
    const ask=async (data:object)=>(await driveApi(new Request(url,{method:"POST",body:JSON.stringify({...target,...data})}),DRIVE,record,url,KEY,undefined,undefined,async v=>({...v,name:"Notes"})))!;
    const one={id:FILE,versionId:VER},two={id:second,versionId:VER};
    expect((await ask({files:[one,two],rules:{maxFiles:1}})).status).toBe(400);
    expect((await ask({files:[one,one],rules:{maxFiles:3}})).status).toBe(400);
    expect((await ask({files:[one,two],rules:{maxFiles:3,maxTotalBytes:13}})).status).toBe(413);
    expect((await ask({file:one,rules:{accept:["image/*"]}})).status).toBe(400);
    expect(calls.filter(c=>c.method==="attach")).toHaveLength(0);
    const result=await (await ask({files:[one,{...two,versionId:"ver_aaaaaaaaaaaaaaaa"}],rules:{maxFiles:2}})).json();
    expect(result).toMatchObject({files:[{id:FILE}],failed:[{id:second,error:"conflict"}]});
    expect((await ask({mode:"grant",file:{...one,action:"edit",tracking:"keep",days:4}})).status).toBe(400);
    expect((await ask({mode:"grant",file:{...one,action:"edit",tracking:"latest",days:4}})).status).toBe(403);
    expect(calls.at(-1)).toMatchObject({method:"command",args:[CALLER,{op:"connect",action:"edit",id:FILE},{app:{id:"notes",origin:target.origin}}]});
 });
});

describe("Files clipboard between tabs", () => {
  const path = "/api/drive/selection";
  const input = { op: "clipboard", cut: true, items: [{ id: FILE, modified: Date.parse(at), version: VER }] };
  it("returns no source metadata until a second live read, with no file text in the handoff", async () => {
    let authorized = true;
    const { DRIVE, calls } = setup({
      list: () => (authorized ? ok({ folder: null, folders: [], files: [file({ excerpt: "private sample text" })] }) : no("forbidden")),
    });
    const { call } = await harness(DRIVE);
    const create = await call("POST", path, input);
    expect(create.status).toBe(200);
    expect(create.body).toMatchObject({ items: [], clipboard: { count: 1, cut: true } });
    expect(create.headers.get("cache-control")).toContain("no-store");
    for (const value of [FILE, "Plan.md", "private sample text", VER]) expect(JSON.stringify(create.body)).not.toContain(value);
    const { ticket } = create.body!.clipboard as { ticket: string };
    const result = await call("POST", path, { op: "paste", ticket });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ items: [{ id: FILE, name: "Plan.md" }], clipboard: { count: 1, cut: true, ticket } });
    expect(JSON.stringify(result.body)).not.toContain("private sample text");
    expect(calls.filter((c) => c.method === "list")).toHaveLength(2);
    authorized = false;
    expect((await call("POST", path, { op: "paste", ticket })).status).toBe(403);
  });
  it("requires the same session, workspace, user, expiry and unmodified transfer data", async () => {
    const { DRIVE, calls } = setup();
    const { call } = await harness(DRIVE);
    const result = await call("POST", path, input);
    const { ticket } = result.body!.clipboard as { ticket: string };
    const body = { op: "paste", ticket };
    expect((await call("POST", path + "?space=private", body)).status).toBe(400);
    expect((await call("POST", path, { ...body, extra: true })).status).toBe(409);
    expect((await call("POST", path, { ...body, ticket: ticket + ".extra" })).status).toBe(409);
    expect((await call("POST", path, { ...input, name: "unnecessary" })).status).toBe(400);
    for (const r of [
      { ...record, sid: "second" },
      { ...record, sub: "usr_2" },
      { ...record, org: { ...record.org!, id: "org_2" } },
    ]) {
      const other = await harness(DRIVE, r);
      expect((await other.call("POST", path, body)).status).toBe(409);
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 601000);
      const later = await harness(DRIVE);
      expect((await later.call("POST", path, body)).status).toBe(409);
    } finally {
      vi.useRealTimers();
    }
    expect(calls.filter((c) => c.method === "list")).toHaveLength(1);
  });
});
