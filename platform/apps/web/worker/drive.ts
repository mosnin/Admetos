// Drive's routes for the app's pages (ADR 0053, 0050): every call goes over the `DriveStore` service binding as
// the signed-in person, so no token reaches the browser and the page talks only to this origin. Upload parts
// pass through here too: the page sends each 8 MiB part to /api, and this Worker hands it to Drive with the
// upload's credential, which stays sealed inside an opaque handle bound to the person who started it.
import { DRIVE_REQUEST, renditionFormat, DropApproval, FilesSelectionInput, SyncUpload, viewerMediaType, FileCreationApproval, ArchivePart, PickerSelection,matchesPicker,type FileReference,type GrantedFile,type DriveFile,type PickedFile,FilesCommand, FilesBrowseInput, TeamId, type DriveCaller, type DriveGrantee, type DriveResult, type DriveService, type FileRecipient, type FilesPickerAnswer, type DriveShare, type DriveSpace, type FilesView, type FilesDisplay, type FolderColor } from "@admetos/contracts";
import type { DriveActivityRow, DriveFolderView, DriveGranteeInput, DriveOpener, DriveUploadState, DriveUploadTicket } from "../src/client/types";
import { open, seal, sealKey, sha256url } from "./seal";
import { clipboardView, readClipboard } from "./files-clipboard";
import { parseSearch } from "../src/lib/files-search";
import { driveCallerOf, type PeopleNames, folderLocation, toDriveDetail, toDriveFileItem, toDriveFolderItem, toDriveItems, toDriveShare } from "./shapes";
import type { SessionRecord } from "./vault";

/** Drive's part size (DRIVE_PART_BYTES); a body over it is refused before it is read. */
const PART_BYTES = 8 * 1024 * 1024;
/** An upload ticket lives 24 hours in Drive (DRIVE_UPLOAD_TTL_SECONDS); its handle no longer. */
const HANDLE_TTL_S = 24 * 3600;
const LINK_DAYS = [1, 7, 30, 90];
/** A file request ends within 30 days (DRIVE_REQUEST.maxDays). */
const REQUEST_DAYS = [1, 7, 30];
const REQUEST_TOKEN = /^(dfr|dle|dfv)_[A-Za-z0-9]{32,64}$/;
/** An edit link ends within 7 days (DRIVE_MAX_EDIT_LINK_DAYS). */
const EDIT_LINK_DAYS = [1, 7];
const ID = /^(fil|fld|ver|shr)_[A-Za-z0-9]{16,40}$/;

const json = (body: unknown, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

/** Drive's refusal codes as the app's closed set (src/client/http.ts reads the status). Drive's message never leaves. */
const STATUS: Record<string, [number, string]> = {
  not_found: [404, "not_found"],
  blocked: [404, "not_found"],
  inspection_held: [503, "inspection_held"],
  invalid: [400, "invalid"],
  forbidden: [403, "forbidden"],
  quota_exceeded: [413, "full"],
  too_large: [413, "too_large"],
  payment_required: [402, "unpaid"],
  conflict: [409, "conflict"],
  preserved:[423,"preserved"],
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
  if (to.kind === "team" && typeof to.id === "string" && /^tem_[0-9a-z]{26}$/.test(to.id) && !c.personal) return { grantee: { kind: "team", teamId: to.id } };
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
  recipient: (input: FileRecipient) => Promise<FilesPickerAnswer | null> = async () => null,
  tasks?:Partial<import("@admetos/contracts").FileWorkBinding>,
  fileCard?: (urn:string)=>Promise<import("@admetos/contracts").FileLinkCard|null>,
): Promise<Response | null> {
  const p = url.pathname;
  if (p !== "/api/drive" && !p.startsWith("/api/drive/")) return null;
  if (!drive) return json({ error: "pending", waitingOn: "Files service binding (ADR 0053)" }, 501);
  const c = driveCallerOf(record);
  if (!c) return req.method === "GET" && p === "/api/drive" ? json({ folder: null, items: [], path: [] } satisfies DriveFolderView) : json({ error: "not_found" }, 404);
  // A person may switch workspaces in another tab. Never resume a sealed
  // upload against a different workspace even if their account id matches.
  const owner = JSON.stringify([c.orgId, c.userId]);
  const signedUpload = async (handle: string) => {
    const current = await openHandle(sessionKey, owner, handle);
    if (current) return current;
    // A tab opened before Files may still be uploading with an unexpired
    // person-bound handle. Never use it from the person match alone. The
    // authenticated storage Worker must confirm this exact workspace, user,
    // credential and destination for each request, including cancellation.
    const previous = await openHandle(sessionKey, record.sub, handle);
    if (!previous) return null;
    // An unavailable binding is retryable. Do not tell an older tab to
    // discard its existing reservation and start another one.
    try {
      const confirmed = await drive.confirmLegacyUpload?.(c, previous.id, previous.token);
      if (!confirmed || (!confirmed.ok && confirmed.code === "unavailable")) return json({ error: "unavailable" }, 503);
      return confirmed.ok && confirmed.value === true ? previous : null;
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  };
  // Never accept the browser's own assertion about device approval. Scope
  // the verified session to this user, workspace and purpose before RPC.
  if (record.sid) c.filesSession = await sha256url(JSON.stringify(["files.session.v1", c.orgId, c.userId, record.sid]));
  const viewer = { id: record.sub, name: record.name };
  const workspace = { id: c.orgId, name: record.org?.name ?? "" };
  const seg = p.slice("/api/drive".length).split("/").filter(Boolean).map(decodeURIComponent);

  const selecting=req.method==="POST"&&seg.length===1&&seg[0]==="selection";
  if (req.method === "GET" || selecting) {
    if (seg.length === 0 || selecting) {
      let selection:FilesSelectionInput|undefined;
      let pasted: Awaited<ReturnType<typeof readClipboard>> = null;
      if (selecting) {
        if (Number(req.headers.get("content-length")??"0")>256000) return json({error:"too_large"},413);
        const raw = await req.json().catch(() => null);
        if (raw && typeof raw === "object" && "op" in raw && raw.op === "paste") {
          pasted = await readClipboard(raw, sessionKey, c.filesSession);
          if (!pasted) return json({ error: "conflict" }, 409);
        }
        const action = FilesSelectionInput.safeParse(pasted?.refs ?? raw);
        if(!action.success || url.searchParams.has("cursor") || url.searchParams.has("highlights")) return json({error:"invalid"},400);
        selection=action.data;
        if(selection.op!=="start" && url.searchParams.size!==0) return json({error:"invalid"},400);
      }
      const folder = url.searchParams.get("folder");
      if (folder && !idOk(folder, "fld_")) return json({ error: "not_found" }, 404);
      const trash = url.searchParams.get("trash") === "1";
      const view = url.searchParams.get("view");
      if (view && (!["recent", "starred", "shared", "apps", "storage", "search","collection"].includes(view) || folder || (trash && view !== "apps"))) return json({ error: "invalid" }, 400);
      const highlights=url.searchParams.get("highlights");
      const collection=url.searchParams.get("collection");
      if ((highlights && (view!=="recent" || !["folders","files"].includes(highlights))) || (view==="collection" && !/^col_[a-zA-Z0-9]{16,40}$/.test(collection??""))) return json({error:"invalid"},400);
      const raw = url.searchParams.get("browse");
      let parsed: unknown;
      try { if (raw) parsed = JSON.parse(raw); } catch { return json({ error: "invalid" },400); }
      const state = FilesBrowseInput.optional().safeParse(parsed);
      if (!state.success) return json({ error: "invalid" },400);
      if(selection?.op==="start"&&!state.data)return json({error:"invalid"},400);
      const browse = { ...(state.data ? { browse: state.data } : {}), ...(selection ? {selection} : {}) };
      const search=view==="search"?parseSearch(url.searchParams.get("q")??"",true):undefined;
      let taskCandidates:string[]|undefined;
      if(search?.filters?.tasks){
        if(!tasks?.taskCandidates)return json({error:"unavailable"},503);
        const candidates=await tasks.taskCandidates(c,search.filters.tasks);
        if(!candidates.ok)return answer(candidates,v=>v);
        taskCandidates=candidates.value;
      }
      const r = view
        ? await drive.library(c, { ...browse, view: view as FilesView, ...(view==="collection" ? {collection:collection!}:{}),...(highlights==="folders" || highlights==="files"?{highlights}:{}), ...(trash ? { trashed: true } : {}), ...search,...(taskCandidates?{taskCandidates}:{}), cursor: url.searchParams.get("cursor") ?? undefined })
        : await drive.list(c, { ...browse, space: spaceOf(url.searchParams.get("space"), c), folderId: folder || null, ...(trash ? { trashed: true } : {}), ...(url.searchParams.has("cursor") ? { cursor: url.searchParams.get("cursor")! } : {}) });
      if (selection?.op === "clipboard") {
        if (!r.ok) return answer(r, () => null);
        if (!c.filesSession) return json({ error: "forbidden" }, 403);
        const view = await clipboardView(r.value, selection, c.filesSession, sessionKey, viewer, pasted);
        return view ? json(view) : json({ error: "conflict" }, 409);
      }
      const names = r.ok && [...(r.value.folder ? [r.value.folder] : []), ...r.value.folders, ...r.value.files].some(f => f.createdBy?.type === "user" && f.createdBy.id !== viewer.id)
        ? await people() : null;
      return answer(r, (l): DriveFolderView => {
        const path = (l.path ?? []).map(({id, name}) => ({id, name}));
        const parent = path.at(-1), f = l.folder;
        return {
          total: l.total, selection:l.selection, suggestion:l.suggestion, cursor:l.cursor, writable:l.writable, path,
          folder: f ? {
            id:f.id, name:f.name, ...(f.meeting ? {meeting:true} : {}), ...(f.limited ? {limited:f.limited} : {}),
            ...folderLocation(f.space, viewer.id),
            current: {
              ...toDriveFolderItem(f, false, viewer, names),
              ...(l.writable !== true ? {readOnly:true} : {}),
              ...(l.libraryRoles?.[f.id] ? {libraryRole:l.libraryRoles[f.id]} : {}),
              ...(parent && parent.id === f.parentId ? {parentName:parent.name} : f.parentId ? {folder:undefined, restrictedParent:true} : {}),
            },
          } : null,
          items: toDriveItems(l, viewer, {trash: l.selection?.trash ?? (trash || search?.filters?.in==="trash"), people:names}),
        };
      });
    }
    if (seg[0] === "search" && seg.length === 1) {
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
      if (!q) return json([]);
      return answer(await drive.search(c, q), (files) => files.map((f) => toDriveFileItem(f, viewer)));
    }
    if (seg[0] === "storage" && seg.length === 1) return answer(await drive.storage(c), (details) => details);
    if (seg[0] === "usage" && seg.length === 1) {
      const u = await drive.usage(c);
      return json({ bytes: u.bytes, storageLocation:u.storageLocation, budgetAlerts:u.budgetAlerts, storageRequests:u.storageRequests, renderer:u.renderer, ocr:u.ocr, peakToday:u.peakToday, quota: u.quota, reservedBytes: u.reservedBytes, freeBytes: u.freeBytes, maxFileBytes: u.maxFileBytes, writesHeld: u.writesHeld, microsPerGiBMonth: u.microsPerGiBMonth, editLinks: u.editLinks ?? false, editLinkCount: u.editLinkCount ?? 0 });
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
      if(r.value.external||r.value.delivery?.denied.includes("apps"))return json([]);
      const media = r.value.mediaType;
      const type = viewerMediaType(r.value.name,media);
      return json(await openers(r.value.urn, type).then((o) => o ?? []).catch(() => []));
    }
    if (seg[0] === "files" && idOk(seg[1], "fil_") && seg.length === 2) {
      const r = await drive.get(c, seg[1]);
      const names = r.ok && !r.value.external && ((r.value.createdBy.type === "user" && r.value.createdBy.id !== viewer.id) || r.value.versions.some(v=>v.editor?.type==="user"&&v.editor.id!==viewer.id))
        ? await people() : r.ok ? await namesFor(r.value.shares, viewer.id, people) : null;
      return answer(r, (f) => toDriveDetail(f, viewer, workspace, names));
    }
    if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg.length === 2) {
      const r = await drive.getFolder(c, seg[1]);
      const names = r.ok ? await namesFor(r.value.shares, viewer.id, people) : null;
      return answer(r, (f) => ({ shares: f.shares.map((s) => toDriveShare(s, workspace, names, viewer)) }));
    }
    if(seg[0]==="preservation"&&seg.length===3){
      const [_,ticket,format]=seg;
      if(!record.emailVerified||!ticket||!/^xpt_[A-Za-z0-9]{24}$/.test(ticket)||(format!=="zip"&&format!=="item"&&format!=="manifest"))
        return json({error:"not_found"},404);
      const r=await drive.archive(c,{ticket,format});
      return r.ok?r.value:answer(r,()=>null);
    }
    if (seg[0] === "archive" && seg.length===3) {
      const ref=ArchivePart.safeParse({plan:seg[1],part:Number(seg[2])});
      if(!ref.success)return json({error:"not_found"},404);
      const result=await drive.archive(c,ref.data);
      return result.ok?result.value:answer(result,()=>null);
    }
    if (seg[0] === "archive" && seg.length === 1) {
      const files = url.searchParams.getAll("file");
      const folders = url.searchParams.getAll("folder");
      if (!files.length && !folders.length || files.length + folders.length > 100 ||
        !files.every((id) => idOk(id, "fil_")) || !folders.every((id) => idOk(id, "fld_"))) return json({ error: "invalid" }, 400);
      const r = await drive.archive(c, [...files, ...folders]);
      if (!r.ok) return answer(r, () => null);
      if (url.searchParams.get("check") === "1") {
        await r.value.body?.cancel();
        return json({ ready: true });
      }
      return r.value;
    }
    // In-app viewers stream a single version through the session. Long videos
    // can keep seeking without an expiring redirect or cross-origin access.
    if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "content" && seg.length === 3) {
      if((req.headers.has("x-files-person")||req.headers.has("x-files-workspace"))&&
        (req.headers.get("x-files-person")!==c.userId||req.headers.get("x-files-workspace")!==c.orgId))return json({error:"forbidden"},403);
      const version = url.searchParams.get("v");
      if (version !== null && !idOk(version, "ver_")) return json({ error: "not_found" }, 404);
      const variant = url.searchParams.get("rendition");
      const rendition = variant === null ? undefined : renditionFormat.safeParse(variant).data;
      if (variant !== null && (!rendition || !version || url.searchParams.getAll("rendition").length !== 1)) return json({error:"invalid"},400);
      const r = await drive.content(c, seg[1], {
        ...(rendition?{rendition}:{}),
        versionId: version ?? undefined,
        range: req.headers.get("range") ?? undefined,
        download: url.searchParams.get("download") === "1",
        ...(url.searchParams.get("offline")==="1"?{offline:true}:{}),
      });
      return r.ok ? r.value : answer(r, () => null);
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
      const r = await drive.thumbnail(c, seg[1], url.searchParams.get("v")??undefined);
      if (!r.ok) return answer(r, () => null);
      return new Response(r.value.bytes.slice(), { headers: { "content-type": r.value.mediaType, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cache-control": "private, no-store" } });
    }
    if (seg[0] === "display" && seg.length === 1) return answer(await drive.display(c), value => value);
    if (seg[0] === "transfers" && seg.length === 1) return answer(await drive.pendingTransfers(c), list => list);
    if (seg[0] === "uploads" && seg.length === 2) {
      const u = await signedUpload(seg[1]!);
      if (u instanceof Response) return u;
      if (!u) return json({ error: "not_found" }, 404);
      const r = await drive.uploadStatus(u.id, u.token);
      if (!r.ok) return answer(r, () => null);
      // Finished, its answer lost on the way back: the page finishes it again (the same file) and resends nothing.
      if (r.value.status === "completed" && r.value.versionId) return json({ state: "completed", received: [], versionId: r.value.versionId } satisfies DriveUploadState);
      if (r.value.status === "open") return json({ state: "open", received: r.value.received, expiresAt: r.value.expiresAt } satisfies DriveUploadState);
      // Being finished right now: the page asks again shortly. Aborted or expired: it starts over.
      return r.value.status === "completing" ? json({ error: "unavailable" }, 503) : json({ error: "conflict" }, 409);
    }
    return json({ error: "not_found" }, 404);
  }

  if (req.method !== "POST") return json({ error: "not_found" }, 404);

  // OCR returns a temporary document to the verified session. Publishing
  // it still requires the ordinary upload, destination and quota checks.
  if(seg[0]==="scans"&&seg.length===1){
    const n=Number(req.headers.get("content-length"));
    if(req.headers.get("x-files-person")!==c.userId||req.headers.get("x-files-workspace")!==c.orgId)return json({error:"forbidden"},403);
    if(req.headers.get("content-type")!=="application/pdf"||!Number.isSafeInteger(n)||n<=0||n>12*1024**2)return json({error:"too_large"},413);
    const input=new Uint8Array(await req.arrayBuffer());
    if(input.byteLength!==n)return json({error:"invalid"},400);
    const result=await drive.searchablePdf(c,input);
    if(!result.ok)return result.code==="blocked"?json({error:"blocked"},451):answer(result,()=>null);
    return new Response(result.value.slice(),{headers:{"content-type":"application/pdf","content-length":String(result.value.length),"content-disposition":"attachment","cache-control":"no-store","x-content-type-options":"nosniff","content-security-policy":"default-src 'none'; sandbox"}});
  }
  // An upload's parts carry bytes, not JSON.
  if (seg[0] === "uploads" && seg.length === 4 && seg[2] === "parts") {
    const u = await signedUpload(seg[1]!);
    if (u instanceof Response) return u;
    const n = Number(seg[3]);
    if (!u || !Number.isInteger(n) || n < 1) return json({ error: "not_found" }, 404);
    if (Number(req.headers.get("content-length") ?? "0") > PART_BYTES) return json({ error: "too_large" }, 413);
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length > PART_BYTES) return json({ error: "too_large" }, 413);
    return answer(await drive.putPart(u.id, u.token, n, bytes), (r) => ({ n: r.n }));
  }
  if (seg[0] === "uploads" && seg.length === 3 && (seg[2] === "complete" || seg[2] === "abort")) {
    const u = await signedUpload(seg[1]!);
    if (u instanceof Response) return u;
    if (!u) return json({ error: "not_found" }, 404);
    if (seg[2] === "abort") return answer(await drive.abortUpload(u.id, u.token), () => ({}));
    const result = await drive.completeUpload(u.id, u.token);
    if (result.ok ? result.value.scan === "blocked" : result.code === "blocked") return json({ error: "blocked" }, 451);
    return answer(result, (f) => toDriveFileItem(f, viewer));
  }

  // Draft text can exceed a normal action envelope. Require a bounded,
  // known-length JSON body on this route and keep other actions small.
  if((seg[0]==="drafts"||seg[0]==="captions"||seg[0]==="live"||seg[0]==="coedit")&&seg.length===1){
    const len=Number(req.headers.get("content-length"));
    const max=seg[0]==="coedit"?13*1024*1024:seg[0]==="drafts"?16*1024*1024:seg[0]==="live"?1024*1024:320*1024;
    if(!Number.isSafeInteger(len)||len<=0||len>max)return json({error:"too_large"},413);
    const action=FilesCommand.safeParse(await req.json().catch(()=>null));
    if(!action.success||action.data.op!==(seg[0]==="coedit"?"coSync":seg[0]==="drafts"?"saveDraft":seg[0]==="live"?"liveSync":"updateTrack"))return json({error:"invalid"},400);
    return answer(await drive.command(c,action.data),v=>v);
  }
  const b = await body(req);
  if (!b) return json({ error: "invalid" }, 400);

  if (seg[0]==="actions" && seg.length===1) {
    const parsed=FilesCommand.safeParse(b);
    if (!parsed.success) return json({error:"invalid"},400);
    const action=parsed.data;
    if(action.op==="saveDraft")return json({error:"invalid"},400);
    if (action.op === "retryUploadCheck") {
      const result = await drive.command(c, action);
      if (!result.ok && result.code === "blocked") return json({error:"blocked"},451);
      return answer(result, v => v);
    }
    if(action.op==="linkedItems"||action.op==="openLinked"||action.op==="pinLinked"||action.op==="previewLinked"){
      if(!drive.referenceIndex||!fileCard)return json({error:"unavailable"},503);
      const ids=await drive.referenceIndex(c,action);
      if(!ids.ok)return answer(ids,()=>null);
      if(ids.value.length>8)return json({error:"invalid"},400);
      const cards=(await Promise.all(ids.value.map(urn=>fileCard(urn).catch(()=>null)))).flatMap(card=>card?[card]:[]);
      return answer(await drive.command(c,action,{cards}),v=>v);
    }
    if(action.op==="fileTasks"||action.op==="taskList"||action.op==="assignTask"||action.op==="unassignTask"){
      if(!tasks?.fileWork)return json({error:"unavailable"},503);
      const role=action.op==="assignTask"&&action.assignee!==c.userId?(await people())?.roles?.get(action.assignee):undefined;
      if(action.op==="assignTask"&&action.assignee!==c.userId&&!role)return json({error:"not_found"},404);
      return answer(await tasks.fileWork(c,action,role),v=>v);
    }
    const user=action.op==="access"||action.op==="setLibraryRole"||action.op==="caseGrant"?action.user:action.op==="offerHandoff"?action.recipient:action.op==="answerHandoff"?action.sender:undefined;
    const memberRole=user ? user===c.userId ? c.role : (await people())?.roles?.get(user) :undefined;
    const participants=action.op==="reviewProject"||action.op==="createProject"?action.project.participants.map(m=>m.userId):action.op==="productShare"||action.op==="sharePeople"?action.recipients.map(r=>r.userId):action.op==="requestApproval"?action.reviewers:action.op==="requestRecord"?action.recipients:undefined;
    const members=participants?.some(id=>id!==c.userId)?await people():undefined;
    return answer(await drive.command(c,action,{...(participants?{members:participants.flatMap(userId=>{
      const role=userId===c.userId?c.role:members?.roles?.get(userId);
      return role?[{userId,role}]:[];
    })}:{}),...(memberRole?{memberRole}:{}),...(record.emailVerified===true?{verifiedEmail:record.email}:{})}),v=>v);
  }

  // A queue may outlive the page that created it. The actor can only narrow
  // the current session. It is never used to determine who is signed in.
  if (b.actor !== undefined) {
    const actor = b.actor as { workspace?: unknown; person?: unknown } | null;
    if (!actor || actor.workspace !== c.orgId || actor.person !== c.userId) return json({ error: "forbidden" }, 403);
  }

  if (seg[0] === "display" && seg.length === 1) {
    const { layout, sort, ascending } = b;
    if ((layout !== "list" && layout !== "grid") || typeof ascending !== "boolean" || typeof sort !== "string" ||
      !["name", "type", "size", "updated", "default"].includes(sort)) return json({ error: "invalid" }, 400);
    return answer(await drive.display(c, { layout, sort: sort as FilesDisplay["sort"], ascending }), value => value);
  }
  if (seg[0] === "transfers" && seg.length === 2) {
    const { id, revision, proof } = b;
    if (typeof id !== "string" || !/^upl_[a-zA-Z0-9]{16,40}$/.test(id) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
      return json({ error: "invalid" }, 400);
    if (seg[1] === "discard") return answer(await drive.discardTransfer(c, id, revision), () => ({}));
    if (seg[1] !== "resume" || typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return json({ error: "invalid" }, 400);
    const review = b.review;
    if (typeof review !== "string" || !/^[a-f0-9]{64}$/.test(review)) return json({ error: "invalid" }, 400);
    const resumed = await drive.resumeTransfer(c, { id, revision, proof, review });
    if (!resumed.ok) return answer(resumed, () => null);
    const t = resumed.value;
    return json({ handle: await sealHandle(sessionKey, owner, { id: t.uploadId, token: t.token }), parts: t.parts, partBytes: t.partBytes, expiresAt: t.expiresAt } satisfies DriveUploadTicket);
  }

  if (seg[0] === "trash" && seg[1] === "delete" && seg.length === 2) {
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 100) return json({ error: "invalid" }, 400);
    const items: { id: string; trashedAt: string }[] = [];
    for (const item of b.items) {
      if (!item || typeof item.id !== "string" || (!idOk(item.id, "fil_") && !idOk(item.id, "fld_")) ||
        typeof item.trashedAt !== "string" || item.trashedAt.length > 30) return json({ error: "invalid" }, 400);
      items.push({ id: item.id, trashedAt: item.trashedAt });
    }
    return answer(await drive.deleteTrash(c, items), result => result);
  }

  if (seg[0] === "quota" && seg.length === 1) {
    if (typeof b.bytes !== "number" || !Number.isSafeInteger(b.bytes) || b.bytes < 0) return json({ error: "invalid" }, 400);
    if(b.expected!==undefined){
      if(typeof b.expected!=="number"||!Number.isSafeInteger(b.expected)||b.expected<0)return json({error:"invalid"},400);
      return answer(await drive.setQuota(c,b.bytes,b.expected),()=>({}));
    }
    return answer(await drive.setQuota(c, b.bytes), () => ({}));
  }

  if (seg[0] === "picker" && seg.length === 1) {
    const { workspace, app, origin, mode } = b;
    if (workspace !== c.orgId || typeof app !== "string" || !/^[a-z][a-z0-9-]{1,39}$/.test(app)
      || (mode !== "reference" && mode !== "copy" && mode!=="folder" && mode!=="grant") || typeof origin !== "string" || origin.length > 512 ||
      !URL.canParse(origin) || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin)
      return json({ error: "forbidden" }, 403);
    const verified = await recipient({ workspace, app, origin, mode });
    if (!verified || verified.app !== app || verified.origin !== origin || verified.workspace !== c.orgId || verified.mode !== mode || typeof verified.name !== "string")
      return json({ error: "forbidden" }, 403);
    const target = { workspace, app, origin, mode, name: verified.name };
    const selection=PickerSelection.safeParse({rules:b.rules,folder:b.folder,file:b.file,files:b.files});
    if(!selection.success)return json({error:"invalid"},400);
    const {folder,file,files,rules={}}=selection.data;
    const inputs=[folder,file,files].filter(x=>x!==undefined);
    if(!inputs.length)return json(target);
    if(inputs.length!==1||!!folder!==(mode==="folder"))return json({error:"invalid"},400);
    if(folder){
      const r=await drive.getFolder(c,folder,"picker");
      if(!r.ok)return answer(r,()=>null);
      const f=r.value;
      if(f.pickerAllowed!==true||f.id!==folder||f.trashedAt||f.limited||f.orgId!==c.orgId||f.space.kind==="app"||rules.writable&&!f.writable)return json({error:"forbidden"},403);
      return json({...target,folder:{id:f.id,urn:f.urn,name:f.name,workspace:c.orgId,writable:!!f.writable}});
    }
    const selected=files??[file!];
    if(selected.length>(rules.maxFiles??1)||new Set(selected.map(f=>f.id)).size!==selected.length||
       selected.some(f=>mode==="copy"&&f.tracking || mode!=="grant"&&(f.days!==undefined||f.action!==undefined) ||
         mode==="grant"&&(!f.days||!f.action||!f.tracking||f.action==="edit"&&f.tracking!=="latest")))return json({error:"invalid"},400);
    const ready:{choice:PickedFile;value:DriveFile}[]=[];
    const failures:{id:string;error:string}[]=[];
    const reject=(id:string,error:string)=>{
      failures.push({id,error});
      const [status,label]=STATUS[error]??[503,"unavailable"];
      return json({error:label},status);
    };
    let total=0;
    // Resolve every source before any copies, version pins or grants.
    for(const choice of selected){
      const r=await drive.get(c,choice.id,"picker");
      if(!r.ok){
        const denied=reject(choice.id,r.code);
        if(!files)return denied;
        continue;
      }
      const f=r.value;
      // A previous deployment may not yet understand a picker-purpose read.
      // Never return a reference or mutate a pin without a positive decision.
      if(f.pickerAllowed!==true||f.delivery?.denied.includes("apps")){
        const denied=reject(choice.id,"forbidden");
        if(!files)return denied;
        continue;
      }
      if(f.external||f.orgId!==c.orgId||f.trashedAt||f.scan!=="clean"||f.versionId!==choice.versionId||f.id!==choice.id){
        const denied=reject(choice.id,"conflict");
        if(!files)return denied;
        continue;
      }
      if(!matchesPicker(f,rules)||rules.writable&&!f.writable){
        const denied=reject(choice.id,"invalid");
        if(!files)return denied;
        continue;
      }
      total+=f.bytes;
      ready.push({choice,value:f});
    }
    if(total>(rules.maxTotalBytes??Infinity))return json({error:"too_large"},413);
    const accepted: FileReference[]=[];
    for(const {choice,value} of ready){
      let f=value;
      if(mode==="grant"){
        const r=await drive.command(c,{op:"connect",id:f.id,version:f.versionId,tracking:choice.tracking!,days:choice.days!,action:choice.action!},{app:{id:app,origin}});
        if(!r.ok){
          const denied=reject(choice.id,r.code);
          if(!files)return denied;
          continue;
        }
        accepted.push((r.value as GrantedFile).file);
        continue;
      }
      if(mode==="copy"){
        const r=await drive.attach(c,f.id,f.versionId,app);
        if(!r.ok){
          const denied=reject(choice.id,r.code);
          if(!files)return denied;
          continue;
        }
        f=r.value;
        if(f.orgId!==c.orgId||f.trashedAt||f.scan!=="clean")return json({error:"conflict"},409);
      }else if(choice.tracking!=="latest"){
        const kept=await drive.versionAction(c,f.id,f.versionId,"keep",app);
        if(!kept.ok){
          const denied=reject(choice.id,kept.code);
          if(!files)return denied;
          continue;
        }
      }
      accepted.push({...(choice.tracking?{tracking:choice.tracking}:{}),...(b.rules||files?{workspace:c.orgId}:{}),id:f.id,urn:f.urn,versionId:f.versionId,name:f.name,mediaType:f.mediaType,bytes:f.bytes});
    }
    return json({...target,...(files?{files:accepted,failed:failures}:{file:accepted[0]})});
  }
  if (seg[0] === "uploads" && seg.length === 1) {
    const name = str(b.name);
    const bytes = b.bytes;
    const folder = b.folder === null || b.folder === undefined ? null : str(b.folder, 64);
    const replace = b.replace === undefined || b.replace === null ? undefined : str(b.replace, 64);
    if (!name || !name.trim() || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0 || (folder !== null && !idOk(folder, "fld_")) || (replace !== undefined && !idOk(replace ?? undefined, "fil_"))) return json({ error: "invalid" }, 400);
    if (b.baseVersionId !== undefined && (!replace || typeof b.baseVersionId !== "string" || !idOk(b.baseVersionId, "ver_"))) return json({ error: "invalid" }, 400);
    if (b.checkoutToken!==undefined && (!b.actor || !b.baseVersionId || b.sync!==undefined || b.product!==undefined ||
       typeof b.checkoutToken!=="string" || !/^lck_[0-9a-f]{32}$/.test(b.checkoutToken)))return json({error:"invalid"},400);
    const drop=b.drop===undefined?null:DropApproval.safeParse(b.drop);
    if(drop&&(!drop.success||!b.actor||b.sync!==undefined||b.product!==undefined||b.checkoutToken!==undefined||!!replace!==!!drop.data.replace||(replace&&!b.baseVersionId)))return json({error:"invalid"},400);
    const sync=b.sync===undefined?null:SyncUpload.safeParse(b.sync);
    if(sync&&(!sync.success||!b.actor||b.product!==undefined))return json({error:"invalid"},400);
    const reviewed = b.product === undefined ? null : FileCreationApproval.safeParse(b.product);
    if(reviewed && (!b.actor || !reviewed.success || replace)) return json({error:"invalid"},400);
    const startIntent=b.startIntent;
    if(startIntent!==undefined&&(!b.actor || replace || b.product!==undefined || b.sync!==undefined || b.mediaType==="application/x-age" ||
      typeof startIntent!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(startIntent)))return json({error:"invalid"},400);
    const r = await drive.startUpload(c, { ...(startIntent ? {startIntent}:{}), ...(drop?{drop:drop.data}:{}), ...(b.checkoutToken ? {checkoutToken:b.checkoutToken}:{}), ...(sync?{sync:sync.data}:reviewed ? {product:reviewed.data}:b.actor && !replace ? { resumable: true } : {}), ...(b.baseVersionId ? { baseVersionId: b.baseVersionId } : {}), space: spaceOf(b.space, c), folderId: folder, name, bytes, ...(typeof b.mediaType === "string" && b.mediaType ? { mediaType: b.mediaType.slice(0, 100) } : {}), ...(replace ? { replaceFileId: replace } : {}) });
    if (!r.ok) return answer(r, () => null);
    const ticket: DriveUploadTicket = { handle: await sealHandle(sessionKey, owner, { id: r.value.uploadId, token: r.value.token }), parts: r.value.parts, partBytes: r.value.partBytes, expiresAt:r.value.expiresAt };
    return json(ticket, 201);
  }
  if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg[2] === "requests" && seg.length === 3) {
    const days = b.days;
    const note = b.note === undefined || b.note === null || b.note === "" ? undefined : str(b.note, 200);
    if (typeof days !== "number" || !REQUEST_DAYS.includes(days) || note === null) return json({ error: "invalid" }, 400);
    const { maxFiles, maxBytes } = b;
    if ((maxFiles !== undefined && (typeof maxFiles !== "number" || !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > DRIVE_REQUEST.files.max)) ||
      (maxBytes !== undefined && (typeof maxBytes !== "number" || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DRIVE_REQUEST.bytes.max)))
      return json({ error: "invalid" }, 400);
    const r = await drive.requestFiles(c, seg[1], {
      expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
      ...(note ? { note } : {}), ...(maxFiles !== undefined ? { maxFiles } : {}), ...(maxBytes !== undefined ? { maxBytes } : {}),
    });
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
    const drop=b.drop===undefined?null:DropApproval.safeParse(b.drop);
    if(drop&&(!drop.success||!b.actor||drop.data.sources||drop.data.replace))return json({error:"invalid"},400);
    return answer(await drive.createFolder(c, { ...(drop?{drop:drop.data}:{}), space: spaceOf(b.space, c), parentId: parent, name }), (f) => toDriveFolderItem(f, false, viewer));
  }
  if (seg[0] === "items" && idOk(seg[1]) && seg.length === 3) {
    const id = seg[1];
    if (!id.startsWith("fil_") && !id.startsWith("fld_")) return json({ error: "not_found" }, 404);
    switch (seg[2]) {
      case "preference": {
        const { action } = b;
        if (action && typeof action === "object" && id.startsWith("fld_") && "color" in action) {
          const { color } = action;
          if (color !== null && (typeof color !== "string" || !["blue", "teal", "green", "amber", "coral", "pink", "violet", "slate"].includes(color)))
            return json({ error: "invalid" }, 400);
          return answer(await drive.preference(c, id, { color: color as FolderColor | null }), () => ({}));
        }
        if (action !== "open" && action !== "star" && action !== "unstar" && action !== "forget") return json({ error: "invalid" }, 400);
        return answer(await drive.preference(c, id, action), () => ({}));
      }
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
        if(b.versionId!==undefined && (typeof b.versionId!=="string"||!idOk(b.versionId,"ver_")))return json({error:"invalid"},400);
        const drop=b.drop===undefined?null:DropApproval.safeParse(b.drop);
        if(drop&&(!drop.success||drop.data.sources||drop.data.replace||drop.data.tree||(id.startsWith("fil_")?!b.versionId:b.versionId!==undefined)))return json({error:"invalid"},400);
        if (id.startsWith("fil_")) return answer(await drive.copy(c, id, {...into,...(drop?{drop:drop.data}:{}),...(typeof b.versionId==="string"?{versionId:b.versionId}:{})}), (f) => ({ id: f.id }));
        return answer(await drive.planCopy(c, id, { ...into, ...(drop ? { drop:drop.data } : {}) }), (p) => ({ plan: p.plan, digest: p.digest, count: p.count, folders: p.folders, files: p.files, left: p.left }));
      }
      case "rename": {
        const name = str(b.name);
        if (!name || !name.trim()) return json({ error: "invalid" }, 400);
        return answer(await drive.rename(c, id, name), () => ({}));
      }
      case "move": {
        const folder = b.folder === null ? null : str(b.folder, 64);
        if ((folder !== null && !idOk(folder, "fld_")) || (folder === null && b.folder !== null)) return json({ error: "invalid" }, 400);
        return answer(await drive.move(c, id, folder), () => ({}));
      }
      case "shares": {
        const g = grantee(b.to as DriveGranteeInput | null, c);
        const role = b.role === "editor" || b.role==="viewer" || b.role==="commenter" ? b.role : null;
        // An edit link (decision 24) ends within 7 days; Drive refuses a longer one too.
        if (g?.grantee.kind === "link" && role === "editor" && !EDIT_LINK_DAYS.includes((b.to as { days?: number }).days ?? 0)) return json({ error: "invalid" }, 400);
        // Only file links allow replacements. A folder has separate view and upload links.
        if (!g || !role || (g.grantee.kind === "link" && role === "editor" && !id.startsWith("fil_"))) return json({ error: "invalid" }, 400);
        if(b.message!==undefined&&(g.grantee.kind!=="person"||typeof b.message!=="string"||b.message.length>500))return json({error:"invalid"},400);
        if(g.grantee.kind==="person" && b.message!==undefined && !(await people())?.has(g.grantee.userId))return json({error:"not_found"},404);
        if(b.expiresAt!==undefined){
          if(!["person","agent","team"].includes(g.grantee.kind)||typeof b.expiresAt!=="string"||b.expiresAt.length>32||!Number.isFinite(Date.parse(b.expiresAt))||Date.parse(b.expiresAt)<=Date.now())return json({error:"invalid"},400);
          g.expiresAt=new Date(b.expiresAt).toISOString();
        }
        const r = await drive.share(c, id, { grantee: g.grantee, role, ...(g.expiresAt ? { expiresAt: g.expiresAt } : {}),...(typeof b.message==="string"?{message:b.message}:{}) });
        const names = r.ok ? await namesFor([g], viewer.id, people) : null;
        return answer(r, (v) => ({
          share: toDriveShare({ id: v.shareId, target: { kind: id.startsWith("fil_") ? "file" : "folder", id }, grantee: g.grantee, role, expiresAt: g.expiresAt ?? null, createdAt: new Date().toISOString() }, workspace, names, viewer),
          // Folder and edit links open on this origin. A file view link uses the content origin.
          linkUrl: v.linkUrl?.startsWith("/r/dfv_") ? url.origin + v.linkUrl : v.linkUrl?.includes("/l/dle_") ? `${url.origin}/r/${v.linkUrl.split("/l/")[1]}` : (v.linkUrl ?? null),
        }));
      }
    }
    return json({ error: "not_found" }, 404);
  }
  if (seg[0]==="files" && idOk(seg[1],"fil_") && seg[2]==="versions" && idOk(seg[3],"ver_") && seg.length===5 &&
    (seg[4]==="keep" || seg[4]==="release" || seg[4]==="delete"))
    return answer(await drive.versionAction(c,seg[1],seg[3],seg[4]),()=>({}));
  if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "versions" && idOk(seg[3], "ver_") && seg[4] === "restore" && seg.length === 5) {
    return answer(await drive.restoreVersion(c, seg[1], seg[3]), () => ({}));
  }
  if (seg[0] === "plans" && seg[1] === "bulk" && seg.length === 2) {
    const { op, files, folder } = b;
    if ((op !== "move" && op !== "trash" && op !== "restore") || !Array.isArray(files) || files.length < 1 || files.length > 100 ||
      !files.every((f) => typeof f === "string" && idOk(f, "fil_"))) return json({ error: "invalid" }, 400);
    if (op === "move" && folder !== null && (typeof folder !== "string" || !idOk(folder, "fld_"))) return json({ error: "invalid" }, 400);
    return answer(await drive.planBulk(c, { op, files, ...(op === "move" ? { folderId: folder as string | null } : {}) }), (v) => v);
  }
  if (seg[0] === "plans" && seg[1] === "apply" && seg.length === 2) {
    const plan = str(b.plan, 64);
    const digest = str(b.digest, 64);
    if (!plan || !/^bpl_[A-Za-z0-9]{16,40}$/.test(plan) || !digest || !/^[0-9a-f]{64}$/.test(digest) || !Number.isInteger(b.count)) return json({ error: "invalid" }, 400);
    return answer(await drive.applyPlan(c, { plan, digest, count: b.count as number }), (v) => v);
  }
  if (seg[0] === "shares" && idOk(seg[1], "shr_") && seg[2] === "revoke" && seg.length === 3) return answer(await drive.unshare(c, seg[1]), () => ({}));
  if (seg[0] === "settings" && seg[1] === "edit-links" && seg.length === 2 && typeof b.on === "boolean") return answer(await drive.setEditLinks(c, b.on), () => ({}));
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
  const headers = { "referrer-policy": "no-referrer", "x-robots-tag": "noindex", "cache-control": "no-store" };
  const out = (r: Response) => {
    for (const [k, v] of Object.entries(headers)) r.headers.set(k, v);
    return r;
  };
  if (!drive) return out(json({ error: "pending", waitingOn: "Files service binding (ADR 0053)" }, 501));
  const seg = p.slice("/api/requests".length).split("/").filter(Boolean).map(decodeURIComponent);
  const token = seg[0] ?? "";
  // A malformed token is refused like an unknown one, and is counted like one by Drive's limiter.
  const at = { token: REQUEST_TOKEN.test(token) ? token : "dfr_" + "0".repeat(32), address };
  const gone = () => out(json({ error: "not_found" }, 404));

  if (at.token.startsWith("dfv_")) {
    if (req.method !== "GET") return gone();
    const q = url.searchParams;
    if (seg.length === 1) {
      return out(answer(await drive.folderLink(at, q.get("folder") ?? undefined, q.get("cursor") ?? undefined), (v) => v));
    }
    const versionId = q.get("v") ?? undefined;
    if (seg.length !== 4 || seg[1] !== "files" || !idOk(seg[2], "fil_") || seg[3] !== "content" || !idOk(versionId, "ver_")) return gone();
    const range = req.headers.get("range");
    const result = await drive.folderLinkContent(at, seg[2], { versionId, download: q.get("download") === "1", ...(range ? { range } : {}) });
    return out(result.ok ? new Response(result.value.body, result.value) : answer(result, () => null));
  }
  const edit = at.token.startsWith("dle_");
  // An edit link (decision 24) answers its file's name and takes new versions of it, through the same routes.
  if (req.method === "GET" && seg.length === 1 && edit) return out(answer(await drive.editLink(at), (v) => ({ folder: v.name, note: null, expiresAt: v.expiresAt, maxFileBytes:v.maxFileBytes, edit: true })));
  if (req.method === "GET" && seg.length === 1) return out(answer(await drive.fileRequest(at), (v) => ({ folder: v.folderName, note: v.note, expiresAt: v.expiresAt, maxFileBytes:v.maxFileBytes })));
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
    return out(answer(await drive.completeRequestUpload(at, u.id, u.token), (v) => ({ name: v.name, bytes: v.bytes, blocked: v.blocked, ...(v.pending?{pending:true}:{}) })));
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
