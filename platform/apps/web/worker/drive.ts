// Drive's routes for the app's pages (ADR 0053, 0050): every call goes over the `DriveStore` service binding as
// the signed-in person, so no token reaches the browser and the page talks only to this origin. Upload parts
// pass through here too: the page sends each 8 MiB part to /api, and this Worker hands it to Drive with the
// upload's credential, which stays sealed inside an opaque handle bound to the person who started it.
import { TeamId, type DriveCaller, type DriveGrantee, type DriveResult, type DriveService, type DriveShare, type DriveSpace } from "@admetos/contracts";
import type { DriveActivityRow, DriveFolderView, DriveGranteeInput, DriveOpener, DriveUploadState, DriveUploadTicket } from "../src/client/types";
import { open, seal, sealKey, sha256url } from "./seal";
import { driveCallerOf, type PeopleNames, spaceChoice, toDriveDetail, toDriveFileItem, toDriveFolderItem, toDriveItems, toDriveShare } from "./shapes";
import type { SessionRecord } from "./vault";

/** Drive's part size (DRIVE_PART_BYTES); a body over it is refused before it is read. */
const PART_BYTES = 8 * 1024 * 1024;
/** An upload ticket lives 24 hours in Drive (DRIVE_UPLOAD_TTL_SECONDS); its handle no longer. */
const HANDLE_TTL_S = 24 * 3600;
const LINK_DAYS = [1, 7, 30, 90];
/** A file request ends within 30 days (DRIVE_REQUEST.maxDays). */
const REQUEST_DAYS = [1, 7, 30];
const REQUEST_TOKEN = /^(dfr|dle)_[A-Za-z0-9]{32,64}$/;
/** An edit link ends within 7 days (DRIVE_MAX_EDIT_LINK_DAYS). */
const EDIT_LINK_DAYS = [1, 7];
const ID = /^(fil|fld|ver|shr)_[A-Za-z0-9]{16,40}$/;

const json = (body: unknown, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

/** Drive's refusal codes as the app's closed set (src/client/http.ts reads the status). Drive's message never leaves. */
const STATUS: Record<string, [number, string]> = {
  not_found: [404, "not_found"],
  blocked: [404, "not_found"],
  invalid: [400, "invalid"],
  forbidden: [403, "forbidden"],
  quota_exceeded: [413, "full"],
  too_large: [413, "too_large"],
  payment_required: [402, "unpaid"],
  conflict: [409, "conflict"],
  upload_closed: [409, "conflict"],
  idempotency_conflict: [409, "conflict"],
  rate_limited: [429, "unavailable"],
  copy_widens: [403, "forbidden"],
  link_exhausted: [409, "conflict"],
};

function answer<T>(r: DriveResult<T>, ok: (v: T) => unknown): Response {
  if (r.ok) return json(ok(r.value));
  const [status, error] = STATUS[r.code] ?? [503, "unavailable"];
  return json({ error }, status);
}

/** The space the page names. A personal workspace has only its own; a team space names an Accounts team, and Drive decides who reaches it. */
function spaceOf(choice: unknown, c: DriveCaller): DriveSpace {
  if (c.personal || typeof choice !== "string") return { kind: "workspace" };
  if (choice === "private") return { kind: "private", userId: c.userId };
  const team = choice.startsWith("team:") ? TeamId.safeParse(choice.slice(5)) : null;
  return team?.success ? { kind: "team", teamId: team.data } : { kind: "workspace" };
}
const idOk = (id: string | undefined, prefix?: string): id is string => !!id && ID.test(id) && (!prefix || id.startsWith(prefix));
const str = (v: unknown, max = 255) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

async function body(req: Request): Promise<Record<string, unknown> | null> {
  if (Number(req.headers.get("content-length") ?? "0") > 16_000) return null;
  const v = (await req.json().catch(() => null)) as unknown;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** The handle the page names an upload by: the upload's id and credential, sealed and bound to this person. */
async function sealHandle(secret: string, sub: string, upload: { id: string; token: string }): Promise<string> {
  return seal(await sealKey(secret), `drive-upload:${sub}`, upload, HANDLE_TTL_S);
}
async function openHandle(secret: string, sub: string, handle: string): Promise<{ id: string; token: string } | null> {
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(handle) || handle.length > 1024) return null;
  return open<{ id: string; token: string }>(await sealKey(secret), `drive-upload:${sub}`, handle);
}

function grantee(to: DriveGranteeInput | null, c: DriveCaller): { grantee: DriveGrantee; expiresAt?: string } | null {
  if (!to || typeof to !== "object") return null;
  if (to.kind === "person" && str(to.id, 200)) return { grantee: { kind: "person", userId: to.id } };
  if (to.kind === "agent" && typeof to.id === "string" && /^agt_[A-Za-z0-9_]{8,64}$/.test(to.id)) return { grantee: { kind: "agent", agentId: to.id } };
  if (to.kind === "workspace") return { grantee: { kind: "workspace", orgId: c.orgId } };
  if (to.kind === "link" && LINK_DAYS.includes(to.days)) return { grantee: { kind: "link" }, expiresAt: new Date(Date.now() + to.days * 86_400_000).toISOString() };
  return null;
}

/** Accounts' names for the people shares name, asked only when a share names someone other than the viewer. */
async function namesFor(shares: readonly Pick<DriveShare, "grantee">[], viewerId: string, people: () => Promise<PeopleNames>): Promise<PeopleNames> {
  return shares.some((s) => s.grantee.kind === "person" && s.grantee.userId !== viewerId) ? people() : null;
}

/**
 * /api/drive and below. GETs read; POSTs change (the caller has already checked they came from this origin).
 * Answers null for a path this module does not own. `people` names the people shares are to (Accounts'
 * members); it answers null rather than failing, and then shares are drawn as before, by id.
 */
export async function driveApi(
  req: Request,
  drive: DriveService | undefined,
  record: SessionRecord,
  url: URL,
  sessionKey: string,
  people: () => Promise<PeopleNames> = async () => null,
  openers: (urn: string, mediaType: string) => Promise<DriveOpener[] | null> = async () => null,
): Promise<Response | null> {
  const p = url.pathname;
  if (p !== "/api/drive" && !p.startsWith("/api/drive/")) return null;
  if (!drive) return json({ error: "pending", waitingOn: "Drive service binding (ADR 0053)" }, 501);
  const c = driveCallerOf(record);
  if (!c) return req.method === "GET" && p === "/api/drive" ? json({ folder: null, items: [], path: [] } satisfies DriveFolderView) : json({ error: "not_found" }, 404);
  const viewer = { id: record.sub, name: record.name };
  const workspace = { id: c.orgId, name: record.org?.name ?? "" };
  const seg = p.slice("/api/drive".length).split("/").filter(Boolean).map(decodeURIComponent);

  if (req.method === "GET") {
    if (seg.length === 0) {
      const folder = url.searchParams.get("folder");
      if (folder && !idOk(folder, "fld_")) return json({ error: "not_found" }, 404);
      const trash = url.searchParams.get("trash") === "1";
      const r = await drive.list(c, { space: spaceOf(url.searchParams.get("space"), c), folderId: folder || null, ...(trash ? { trashed: true } : {}) });
      return answer(r, (l): DriveFolderView => ({ folder: l.folder ? { id: l.folder.id, name: l.folder.name, space: l.folder.space.kind === "app" ? "workspace" : spaceChoice(l.folder.space) } : null, items: toDriveItems(l, viewer, { trash }), path: (l.path ?? []).map((f) => ({ id: f.id, name: f.name })) }));
    }
    if (seg[0] === "search" && seg.length === 1) {
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
      if (!q) return json([]);
      return answer(await drive.search(c, q), (files) => files.map((f) => toDriveFileItem(f, viewer)));
    }
    if (seg[0] === "usage" && seg.length === 1) {
      const u = await drive.usage(c);
      return json({ bytes: u.bytes, quota: u.quota, editLinks: u.editLinks ?? false });
    }
    // What happened, from Drive's audit log (ADR 0053 decision 23): a file's, a folder's, or the workspace's for an owner or admin.
    if (seg[0] === "activity" && seg.length === 1) {
      const target = url.searchParams.get("target");
      const cursor = url.searchParams.get("cursor");
      if ((target && !idOk(target)) || (cursor && !/^\d{1,16}\.[a-z]{3}_[A-Za-z0-9]{8,40}$/.test(cursor))) return json({ error: "invalid" }, 400);
      const r = await drive.activity(c, { ...(target ? { target } : {}), ...(cursor ? { cursor } : {}) });
      const names = r.ok && r.value.items.some((i) => i.actor.type === "user" && i.actor.id !== viewer.id) ? await people() : null;
      return answer(r, (page) => ({
        items: page.items.map(
          (i): DriveActivityRow => ({
            id: i.id,
            at: i.at,
            action: i.action,
            by: i.actor.type === "user" ? { kind: "user", name: i.actor.id === viewer.id ? viewer.name : (names?.get(i.actor.id) ?? null) } : { kind: i.actor.type, name: null },
            target: i.target,
            targetName: i.targetName,
          }),
        ),
        cursor: page.cursor,
      }));
    }
    // "Open with" (ADR 0053 decision 25): the apps whose manifests open this file's type, each with its page for it.
    if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "open-with" && seg.length === 3) {
      const r = await drive.get(c, seg[1]);
      if (!r.ok) return answer(r, () => null);
      return json(await openers(r.value.urn, r.value.mediaType).then((o) => o ?? []).catch(() => []));
    }
    if (seg[0] === "files" && idOk(seg[1], "fil_") && seg.length === 2) {
      const r = await drive.get(c, seg[1]);
      const names = r.ok ? await namesFor(r.value.shares, viewer.id, people) : null;
      return answer(r, (f) => toDriveDetail(f, viewer, workspace, names));
    }
    if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg.length === 2) {
      const r = await drive.getFolder(c, seg[1]);
      const names = r.ok ? await namesFor(r.value.shares, viewer.id, people) : null;
      return answer(r, (f) => ({ shares: f.shares.map((s) => toDriveShare(s, workspace, names, viewer)) }));
    }
    // Opening a file is a navigation, not a fetch: a five-minute signed URL on Drive's origin, sandboxed there.
    if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "open" && seg.length === 3) {
      const r = await drive.contentUrl(c, seg[1], { download: url.searchParams.get("download") === "1" });
      if (!r.ok) return answer(r, () => null);
      return new Response(null, { status: 302, headers: { location: r.value.url, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    }
    // A folder as one zip (ADR 0053 decision 21): a navigation to a five-minute signed URL on Drive's origin, as a file's.
    if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg[2] === "zip" && seg.length === 3) {
      const r = await drive.zipUrl(c, seg[1]);
      if (!r.ok) return answer(r, () => null);
      return new Response(null, { status: 302, headers: { location: r.value.url, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    }
    // A thumbnail is fetched, not navigated to: the bytes come through this origin, so the page's img-src stays 'self'.
    if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "thumbnail" && seg.length === 3) {
      const r = await drive.thumbnail(c, seg[1]);
      if (!r.ok) return answer(r, () => null);
      return new Response(r.value.bytes, { headers: { "content-type": r.value.mediaType, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cache-control": "private, max-age=300" } });
    }
    if (seg[0] === "uploads" && seg.length === 2) {
      const u = await openHandle(sessionKey, record.sub, seg[1]!);
      if (!u) return json({ error: "not_found" }, 404);
      const r = await drive.uploadStatus(u.id, u.token);
      if (!r.ok) return answer(r, () => null);
      // Finished, its answer lost on the way back: the page finishes it again (the same file) and resends nothing.
      if (r.value.status === "completed" && r.value.versionId) return json({ state: "completed", received: [], versionId: r.value.versionId } satisfies DriveUploadState);
      if (r.value.status === "open") return json({ state: "open", received: r.value.received } satisfies DriveUploadState);
      // Being finished right now: the page asks again shortly. Aborted or expired: it starts over.
      return r.value.status === "completing" ? json({ error: "unavailable" }, 503) : json({ error: "conflict" }, 409);
    }
    return json({ error: "not_found" }, 404);
  }

  if (req.method !== "POST") return json({ error: "not_found" }, 404);

  // An upload's parts carry bytes, not JSON.
  if (seg[0] === "uploads" && seg.length === 4 && seg[2] === "parts") {
    const u = await openHandle(sessionKey, record.sub, seg[1]!);
    const n = Number(seg[3]);
    if (!u || !Number.isInteger(n) || n < 1) return json({ error: "not_found" }, 404);
    if (Number(req.headers.get("content-length") ?? "0") > PART_BYTES) return json({ error: "too_large" }, 413);
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length > PART_BYTES) return json({ error: "too_large" }, 413);
    return answer(await drive.putPart(u.id, u.token, n, bytes), (r) => ({ n: r.n }));
  }
  if (seg[0] === "uploads" && seg.length === 3 && (seg[2] === "complete" || seg[2] === "abort")) {
    const u = await openHandle(sessionKey, record.sub, seg[1]!);
    if (!u) return json({ error: "not_found" }, 404);
    if (seg[2] === "abort") return answer(await drive.abortUpload(u.id, u.token), () => ({}));
    return answer(await drive.completeUpload(u.id, u.token), (f) => toDriveFileItem(f, viewer));
  }

  const b = await body(req);
  if (!b) return json({ error: "invalid" }, 400);

  if (seg[0] === "uploads" && seg.length === 1) {
    const name = str(b.name);
    const bytes = b.bytes;
    const folder = b.folder === null || b.folder === undefined ? null : str(b.folder, 64);
    const replace = b.replace === undefined || b.replace === null ? undefined : str(b.replace, 64);
    if (!name || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0 || (folder !== null && !idOk(folder, "fld_")) || (replace !== undefined && !idOk(replace ?? undefined, "fil_"))) return json({ error: "invalid" }, 400);
    const r = await drive.startUpload(c, { space: spaceOf(b.space, c), folderId: folder, name, bytes, ...(typeof b.mediaType === "string" && b.mediaType ? { mediaType: b.mediaType.slice(0, 100) } : {}), ...(replace ? { replaceFileId: replace } : {}) });
    if (!r.ok) return answer(r, () => null);
    const ticket: DriveUploadTicket = { handle: await sealHandle(sessionKey, record.sub, { id: r.value.uploadId, token: r.value.token }), parts: r.value.parts, partBytes: r.value.partBytes };
    return json(ticket, 201);
  }
  if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg[2] === "requests" && seg.length === 3) {
    const days = b.days;
    const note = b.note === undefined || b.note === null || b.note === "" ? undefined : str(b.note, 200);
    if (typeof days !== "number" || !REQUEST_DAYS.includes(days) || note === null) return json({ error: "invalid" }, 400);
    const r = await drive.requestFiles(c, seg[1], { expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(), ...(note ? { note } : {}) });
    // The link is the app's own page for it: shown once here, never again.
    return answer(r, (v) => ({
      share: toDriveShare({ id: v.shareId, target: { kind: "folder", id: seg[1]! }, grantee: { kind: "link" }, role: "upload", expiresAt: v.expiresAt, createdAt: new Date().toISOString() }, workspace),
      linkUrl: `${url.origin}/r/${v.token}`,
    }));
  }
  if (seg[0] === "folders" && seg.length === 1) {
    const name = str(b.name);
    const parent = b.parent === null || b.parent === undefined ? null : str(b.parent, 64);
    if (!name || (parent !== null && !idOk(parent, "fld_"))) return json({ error: "invalid" }, 400);
    return answer(await drive.createFolder(c, { space: spaceOf(b.space, c), parentId: parent, name }), (f) => toDriveFolderItem(f));
  }
  if (seg[0] === "items" && idOk(seg[1]) && seg.length === 3) {
    const id = seg[1];
    if (!id.startsWith("fil_") && !id.startsWith("fld_")) return json({ error: "not_found" }, 404);
    switch (seg[2]) {
      case "trash":
        return answer(await drive.trash(c, id), () => ({}));
      case "restore":
        return answer(await drive.restore(c, id), () => ({}));
      case "purge":
        return id.startsWith("fil_") ? answer(await drive.purge(c, id), (v) => ({ lastCopy: v.lastCopy })) : json({ error: "not_found" }, 404);
      case "purge-check":
        return id.startsWith("fil_") ? answer(await drive.purgeCheck(c, id), (v) => ({ lastCopy: v.lastCopy })) : json({ error: "not_found" }, 404);
      case "copy": {
        // A file is copied at once; a folder answers a plan, made only when the page hands it back (decision 20).
        const folder = b.folder === null || b.folder === undefined ? null : str(b.folder, 64);
        if (folder !== null && !idOk(folder, "fld_")) return json({ error: "invalid" }, 400);
        const into = { space: spaceOf(b.space, c), folderId: folder };
        if (id.startsWith("fil_")) return answer(await drive.copy(c, id, into), (f) => ({ id: f.id }));
        return answer(await drive.planCopy(c, id, into), (p) => ({ plan: p.plan, digest: p.digest, count: p.count, folders: p.folders, files: p.files, left: p.left }));
      }
      case "rename": {
        const name = str(b.name);
        if (!name || !id.startsWith("fil_")) return json({ error: "invalid" }, 400);
        return answer(await drive.rename(c, id, name), () => ({}));
      }
      case "move": {
        const folder = b.folder === null ? null : str(b.folder, 64);
        if (!id.startsWith("fil_") || (folder !== null && !idOk(folder, "fld_")) || (folder === null && b.folder !== null)) return json({ error: "invalid" }, 400);
        return answer(await drive.move(c, id, folder), () => ({}));
      }
      case "shares": {
        const g = grantee(b.to as DriveGranteeInput | null, c);
        const role = b.role === "editor" ? "editor" : b.role === "viewer" ? "viewer" : null;
        // An edit link (decision 24) ends within 7 days; Drive refuses a longer one too.
        if (g?.grantee.kind === "link" && role === "editor" && !EDIT_LINK_DAYS.includes((b.to as { days?: number }).days ?? 0)) return json({ error: "invalid" }, 400);
        // A link opens a file only: Drive has no reader for a folder behind one, so it would never open.
        if (!g || !role || (g.grantee.kind === "link" && !id.startsWith("fil_"))) return json({ error: "invalid" }, 400);
        const r = await drive.share(c, id, { grantee: g.grantee, role, ...(g.expiresAt ? { expiresAt: g.expiresAt } : {}) });
        const names = r.ok ? await namesFor([g], viewer.id, people) : null;
        return answer(r, (v) => ({
          share: toDriveShare({ id: v.shareId, target: { kind: id.startsWith("fil_") ? "file" : "folder", id }, grantee: g.grantee, role, expiresAt: g.expiresAt ?? null, createdAt: new Date().toISOString() }, workspace, names, viewer),
          // An edit link opens on this origin's holder page, like a file request; a view link opens on Drive's.
          linkUrl: v.linkUrl?.includes("/l/dle_") ? `${url.origin}/r/${v.linkUrl.split("/l/")[1]}` : (v.linkUrl ?? null),
        }));
      }
    }
    return json({ error: "not_found" }, 404);
  }
  if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "versions" && idOk(seg[3], "ver_") && seg[4] === "restore" && seg.length === 5) {
    return answer(await drive.restoreVersion(c, seg[1], seg[3]), () => ({}));
  }
  if (seg[0] === "plans" && seg[1] === "apply" && seg.length === 2) {
    const plan = str(b.plan, 64);
    const digest = str(b.digest, 64);
    if (!plan || !/^bpl_[A-Za-z0-9]{16,40}$/.test(plan) || !digest || !/^[0-9a-f]{64}$/.test(digest) || !Number.isInteger(b.count)) return json({ error: "invalid" }, 400);
    return answer(await drive.applyPlan(c, { plan, digest, count: b.count as number }), (v) => v);
  }
  if (seg[0] === "shares" && idOk(seg[1], "shr_") && seg[2] === "revoke" && seg.length === 3) return answer(await drive.unshare(c, seg[1]), () => ({}));
  if (seg[0] === "settings" && seg[1] === "edit-links" && seg.length === 2 && typeof b.on === "boolean") return answer(await drive.setEditLinks(c, b.on), () => ({}));
  if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg[2] === "remember" && seg.length === 3 && typeof b.on === "boolean") return answer(await drive.rememberFolder(c, seg[1], b.on), () => ({}));
  return json({ error: "not_found" }, 404);
}

/** The handle a request's holder names an upload by: sealed and bound to that one request, never to a person. */
async function sealRequestHandle(secret: string, token: string, upload: { id: string; token: string }): Promise<string> {
  return seal(await sealKey(secret), `drive-request:${await sha256url(token)}`, upload, HANDLE_TTL_S);
}
async function openRequestHandle(secret: string, token: string, handle: string): Promise<{ id: string; token: string } | null> {
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(handle) || handle.length > 1024) return null;
  return open<{ id: string; token: string }>(await sealKey(secret), `drive-request:${await sha256url(token)}`, handle);
}

/**
 * /api/requests/<token> and below: a file request's holder, who need not be signed in (ADR 0053 decision 18).
 * They read the folder's name and the note, and send files in through the same resumable upload; nothing
 * else answers here. Drive asks afresh on every call whether the request still stands, and counts every call
 * against the token and the address it came from. Answers null for a path this module does not own.
 */
export async function requestApi(req: Request, drive: DriveService | undefined, url: URL, sessionKey: string, address: string): Promise<Response | null> {
  const p = url.pathname;
  if (!p.startsWith("/api/requests/")) return null;
  const headers = { "referrer-policy": "no-referrer", "x-robots-tag": "noindex" };
  const out = (r: Response) => {
    for (const [k, v] of Object.entries(headers)) r.headers.set(k, v);
    return r;
  };
  if (!drive) return out(json({ error: "pending", waitingOn: "Drive service binding (ADR 0053)" }, 501));
  const seg = p.slice("/api/requests".length).split("/").filter(Boolean).map(decodeURIComponent);
  const token = seg[0] ?? "";
  // A malformed token is refused like an unknown one, and is counted like one by Drive's limiter.
  const at = { token: REQUEST_TOKEN.test(token) ? token : "dfr_" + "0".repeat(32), address };
  const gone = () => out(json({ error: "not_found" }, 404));

  const edit = at.token.startsWith("dle_");
  // An edit link (decision 24) answers its file's name and takes new versions of it, through the same routes.
  if (req.method === "GET" && seg.length === 1 && edit) return out(answer(await drive.editLink(at), (v) => ({ folder: v.name, note: null, expiresAt: v.expiresAt, edit: true })));
  if (req.method === "GET" && seg.length === 1) return out(answer(await drive.fileRequest(at), (v) => ({ folder: v.folderName, note: v.note, expiresAt: v.expiresAt })));
  if (req.method === "GET" && seg[1] === "uploads" && seg.length === 3) {
    const u = await openRequestHandle(sessionKey, token, seg[2]!);
    if (!u) return gone();
    const r = await drive.requestUploadStatus(at, u.id, u.token);
    if (!r.ok) return out(answer(r, () => null));
    if (r.value.status === "completed") return out(json({ state: "completed", received: [] }));
    if (r.value.status === "open") return out(json({ state: "open", received: r.value.received }));
    return out(r.value.status === "completing" ? json({ error: "unavailable" }, 503) : json({ error: "conflict" }, 409));
  }
  if (req.method !== "POST") return gone();

  if (seg[1] === "uploads" && seg.length === 5 && seg[3] === "parts") {
    const u = await openRequestHandle(sessionKey, token, seg[2]!);
    const n = Number(seg[4]);
    if (!u || !Number.isInteger(n) || n < 1) return gone();
    if (Number(req.headers.get("content-length") ?? "0") > PART_BYTES) return out(json({ error: "too_large" }, 413));
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length > PART_BYTES) return out(json({ error: "too_large" }, 413));
    return out(answer(await drive.requestPutPart(at, u.id, u.token, n, bytes), (r) => ({ n: r.n })));
  }
  if (seg[1] === "uploads" && seg.length === 4 && (seg[3] === "complete" || seg[3] === "abort")) {
    const u = await openRequestHandle(sessionKey, token, seg[2]!);
    if (!u) return gone();
    if (seg[3] === "abort") return out(answer(await drive.abortRequestUpload(at, u.id, u.token), () => ({})));
    return out(answer(await drive.completeRequestUpload(at, u.id, u.token), (v) => ({ name: v.name, bytes: v.bytes, blocked: v.blocked })));
  }
  if (seg[1] === "uploads" && seg.length === 2) {
    const b = await body(req);
    const name = b ? str(b.name) : null;
    const bytes = b?.bytes;
    if (!b || !name || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) return out(json({ error: "invalid" }, 400));
    const mediaType = typeof b.mediaType === "string" && b.mediaType ? { mediaType: b.mediaType.slice(0, 100) } : {};
    const r = edit ? await drive.startEditUpload(at, { bytes, ...mediaType }) : await drive.startRequestUpload(at, { name, bytes, ...mediaType });
    if (!r.ok) return out(answer(r, () => null));
    const ticket: DriveUploadTicket = { handle: await sealRequestHandle(sessionKey, token, { id: r.value.uploadId, token: r.value.token }), parts: r.value.parts, partBytes: r.value.partBytes };
    return out(json(ticket, 201));
  }
  return gone();
}
