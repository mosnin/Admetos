import { DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, type DriveCaller, type DriveRequestAt, type DriveResult, type DriveRoomAuthority, type DriveService } from "@admetos/contracts";
import { memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { currentActor } from "./current.js";
import type { DesktopAuthority } from "@admetos/contracts";
import { desktopLookup, manageDesktop } from "./desktop-store.js";
import { readDesktop } from "./desktop.js";
import { createLogger } from "@admetos/sdk/trace";
import { fileDiagnostic } from "./diagnostics.js";
import { DEFAULT_REQUEST_LIMITS, takeRequest, type RequestLimits } from "./request-limits.js";
import {searchable} from "./capture.js";
import { directory, display, library, personalize, preference } from "./library.js";
import { referenceIndex } from "./linked.js";
import { command } from "./commands.js";
import { readHeldArchive } from "./preservation-export.js";
import { readPart } from "./archive-parts.js";
import { browseLink, linkedContent } from "./folder-links.js";
import { THUMBNAIL_TYPE } from "./preview.js";
import { enforce, forRecipient, permissions } from "./access/delivery.js";
import { CONTRIBUTE, libraryHint } from "./access/roles.js";
import { DriveError, type Drive } from "./core/context.js";
import type { Principal } from "./core/identity.js";
import { listActivity } from "./items/activity.js";
import { applyBulkPlan, planBulk } from "./items/bulk.js";
import { signedUrl, streamContent } from "./items/content.js";
import { attachFile, copyFile, planCopy } from "./items/copy.js";
import { createFolder } from "./items/folders.js";
import { listFolder, search } from "./items/list.js";
import { getFile, getFolder, roomAccess, roomAccessPage } from "./items/metadata.js";
import { moveFile, moveFolder, renameFile, renameFolder } from "./items/moves.js";
import { purge, restore, trash } from "./items/trash.js";
import { restoreVersion, versionAction } from "./items/versions.js";
import { streamSelection, zipUrl } from "./items/zip.js";
import { applyAccountsEvent } from "./jobs/accounts.js";
import { deleteTrash, purgeCheck } from "./jobs/deletions.js";
import { rememberFolder } from "./jobs/memory.js";
import { editLink, setEditLinks, startEditUpload } from "./sharing/edits.js";
import { share, unshare } from "./sharing/grants.js";
import { abortRequestUpload, completeRequestUpload, fileRequest, requestFiles, requestPutPart, requestUploadStatus, startRequestUpload } from "./sharing/requests.js";
import { readThumbnail } from "./storage/previews.js";
import { setQuota, storageBreakdown, usage } from "./storage/usage.js";
import { startUpload } from "./uploads/begin.js";
import { completeUpload } from "./uploads/complete.js";
import { abortUpload, putPart, uploadStatus } from "./uploads/parts.js";
import { confirmLegacyUpload, discardTransfer, pendingTransfers, resumeTransfer } from "./uploads/recovery.js";

import {withGuest} from "./guest.js";

const log = createLogger("drive");

/**
 * What the Admetos app (ADR 0050, 0051) calls over the service binding
 * (index.ts `DriveStore`). The app has verified the person and their role in
 * the workspace; Drive checks every node against them again. A refusal comes
 * back as a result the page shows, never a throw.
 */
export function driveService(d: Drive, opts: { limiter?: RateLimiter; requestLimits?: RequestLimits } = {}): DriveService & Required<DriveRoomAuthority> & DesktopAuthority {
  const limiter = opts.limiter ?? memoryLimiter({ now: d.now });
  const requestLimits = opts.requestLimits ?? DEFAULT_REQUEST_LIMITS;
  async function result<T>(work: () => Promise<T>): Promise<DriveResult<T>> {
    try {
      return { ok: true, value: await work() };
    } catch (err) {
      if (err instanceof DriveError) return { ok: false, code: err.code, message: err.message };
      log.error("drive call failed", fileDiagnostic(err));
      return { ok: false, code: "unavailable", message: "Files is unavailable right now. Try again." };
    }
  }
  const person = (c: DriveCaller): Extract<Principal,{kind:"person"}> => ({ kind: "person", orgId: c.orgId, userId: c.userId, role: c.role, personal: c.personal, scopes: [DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE], ...(c.filesSession?{filesSession:c.filesSession}:{}) });
  const done = () => null;
  /** A file request's endpoints: counted against its token and the address the app saw, then answered. */
  const asHolder = <T>(at: DriveRequestAt, work: () => Promise<T>): Promise<DriveResult<T>> =>
    result(async () => {
      const wait = await takeRequest(limiter, requestLimits, at.token, at.address);
      if (wait !== null) throw new DriveError("rate_limited", `Retry after ${wait} seconds`);
      return work();
    });
  return {
    searchablePdf:(c,bytes)=>result(()=>searchable(d,person(c),bytes)),
    desktopManage: (c,action,setup) => result(() => manageDesktop(d,person(c),action,setup)),
    desktopLookup: (identity,source) => result(() => desktopLookup(d,limiter,identity,source)),
    desktopRead: (c,request) => result(() => readDesktop(d,person(c),request)),
    referenceIndex:(c,input)=>result(()=>referenceIndex(d,person(c),input)),
    command:(c,input,context)=>result(()=>command(d,person(c),input,context)),
    list: (c, at) => result(async () => {
      if (!at.browse && !at.selection) return personalize(d,c,await listFolder(d,person(c),at,{cursor:at.cursor}));
      const current=await directory(d,person(c),at);
      return at.selection?.op==="page" ? personalize(d,c,current) : current;
    }),
    library: (c, at) => result(() => library(d, person(c), at)),
    display: (c, settings) => result(() => display(d, c, settings)),
    preference: (c, id, action) => result(() => preference(d, person(c), id, action).then(done)),
    planBulk: (c, input) => result(async () => {
      const { plan, digest, count, refused, unchanged } = await planBulk(d, person(c), input);
      return { plan, digest, count, refused: refused.length, unchanged: unchanged.length };
    }),
    get: (c,id,purpose)=>result(()=>withGuest(d,person(c),id,async p=>{
      const g=await getFile(d,p,id);
      const external=p.kind==="person"?p.guest:undefined;
      if (purpose === "picker") {
        if (external || g.file.orgId !== p.orgId) throw new DriveError("forbidden","Choose an item in this workspace");
        await enforce(d, forRecipient(p), g.file.orgId, id, ["apps"]);
      }
      return {...g.file,...(purpose === "picker" ? {pickerAllowed:true as const} : {}),...libraryHint(g.file.space.kind,g.level),delivery:await permissions(d,p,id,g.file.orgId),writable:g.level>=CONTRIBUTE,versions:g.versions,shares:g.shares,...(external?{external:{invitation:external.invitation,role:external.role,expiresAt:external.expiresAt,sender:external.sender}}:{})};
    })),
    getFolder: (c, id, purpose) => result(async () => {
      const p = person(c);
      const g = await getFolder(d, p, id);
      if (purpose === "picker") await enforce(d, forRecipient(p), g.folder.orgId, id, ["apps"]);
      return {
        ...g.folder, ...(purpose === "picker" ? { pickerAllowed: true as const } : {}),
        ...libraryHint(g.folder.space.kind, g.level), writable: g.level >= CONTRIBUTE, shares: g.shares,
      };
    }),
    search: (c, q) => result(() => search(d, person(c), q)),
    createFolder: (c, input) => result(() => createFolder(d, person(c), input)),
    startUpload: (c, input) => result(() => input.replaceFileId?withGuest(d,person(c),input.replaceFileId,p=>startUpload(d,p,input)):startUpload(d,person(c),input)),
    pendingTransfers: (c) => result(() => pendingTransfers(d, person(c))),
    confirmLegacyUpload: (c, id, token) => result(() => confirmLegacyUpload(d, person(c), id, token)),
    resumeTransfer: (c, input) => result(() => resumeTransfer(d, person(c), input)),
    discardTransfer: (c, id, revision) => result(() => discardTransfer(d, person(c), id, revision).then(done)),
    putPart: (id, token, n, bytes) => result(() => putPart(d, id, token, n, bytes)),
    uploadStatus: (id, token) => result(() => uploadStatus(d, id, token)),
    completeUpload: (id, token) => result(() => completeUpload(d, id, token, "reject", "web")),
    abortUpload: (id, token) => result(() => abortUpload(d, id, token).then(done)),
    rename: (c, id, name) => result(() => (id.startsWith("fld_") ? renameFolder : renameFile)(d, person(c), id, name).then(done)),
    move: (c, id, folderId) => result(() => (id.startsWith("fld_") ? moveFolder : moveFile)(d, person(c), id, folderId).then(done)),
    trash: (c, id) => result(() => trash(d, person(c), id).then(done)),
    restore: (c, id) => result(() => restore(d, person(c), id).then(done)),
    deleteTrash: (c, items) => result(() => deleteTrash(d, person(c), items)),
    purge: (c, id) => result(() => purge(d, person(c), id)),
    versionAction: (c,id,v,action,app)=>result(()=>versionAction(d,person(c),id,v,action,app).then(done)),
    restoreVersion: (c, id, v) => result(() => restoreVersion(d, person(c), id, v).then(done)),
    share: (c, id, input) => result(() => share(d, person(c), id, input)),
    unshare: (c, id) => result(() => unshare(d, person(c), id).then(done)),
    thumbnail: (c, id, version) => result(() => withGuest(d,person(c),id,async p=>({ bytes: new Uint8Array(await new Response((await readThumbnail(d,p,id,version)).object.body).arrayBuffer()), mediaType: THUMBNAIL_TYPE }))),
    archive: (c, ids) => result(() => Array.isArray(ids)?streamSelection(d, person(c), ids):"ticket" in ids?readHeldArchive(d,person(c),ids):readPart(d,person(c),ids)),
    content: (c, id, opts) => result(() => withGuest(d,person(c),id,p=>streamContent(d,p,id,opts))),
    contentUrl: (c, id, opts) => result(() => signedUrl(d, person(c), id, opts ?? {})),
    requestFiles: (c, folderId, input) => result(() => requestFiles(d, person(c), folderId, input)),
    folderLink: (at, folder, cursor) => asHolder(at, () => browseLink(d, at.token, folder, cursor)),
    folderLinkContent: (at, id, options) => asHolder(at, () => linkedContent(d, at.token, id, options)),
    fileRequest: (at) => asHolder(at, () => fileRequest(d, at.token)),
    startRequestUpload: (at, input) => asHolder(at, () => startRequestUpload(d, at.token, input)),
    requestPutPart: (at, id, token, n, bytes) => asHolder(at, () => requestPutPart(d, at.token, id, token, n, bytes)),
    requestUploadStatus: (at, id, token) => asHolder(at, () => requestUploadStatus(d, at.token, id, token)),
    completeRequestUpload: (at, id, token) => asHolder(at, () => completeRequestUpload(d, at.token, id, token)),
    abortRequestUpload: (at, id, token) => asHolder(at, () => abortRequestUpload(d, at.token, id, token).then(done)),
    usage: (c) => usage(d, person(c)),
    storage: (c) => result(() => storageBreakdown(d, person(c))),
    setQuota: (c, bytes, expected) => result(() => setQuota(d, person(c), bytes, expected).then(done)),
    attach: (c, id, versionId, app) => result(() => attachFile(d, person(c), id, versionId, app)),
    copy: (c, id, into) => result(() => copyFile(d, person(c), id, into)),
    planCopy: (c, id, into) => result(() => planCopy(d, person(c), { folderId: id, into })),
    applyPlan: (c, plan) => result(async () => {
      const r = await applyBulkPlan(d, person(c), plan);
      return { applied: r.applied.length, skipped: r.skipped.length, reasons: [...new Set(r.skipped.map((s) => s.reason))].sort(), undo: r.undo };
    }),
    zipUrl: (c, id) => result(() => zipUrl(d, person(c), id)),
    purgeCheck: (c, id) => result(() => purgeCheck(d, person(c), id)),
    activity: (c, at) => result(() => listActivity(d, person(c), { target: activityTarget(at.target), cursor: at.cursor })),
    setEditLinks: (c, on) => result(() => setEditLinks(d, person(c), on).then(done)),
    editLink: (at) => asHolder(at, () => editLink(d, at.token)),
    startEditUpload: (at, input) => asHolder(at, () => startEditUpload(d, at.token, input)),
    rememberFolder: (c, id, on) => result(() => rememberFolder(d, person(c), id, on).then(done)),
    // The collab service asks for a file's room (ADR 0073). Read scope only: a room never needs more of Drive.
    roomAccessPage: (c, ids) => result(async () => {
      if (c.kind !== "person") throw new DriveError("forbidden","Account required");
      const live=await currentActor(d,{kind:"person",orgId:c.orgId,userId:c.userId,role:c.role,personal:false,scopes:[DRIVE_READ_SCOPE]});
      return live?.kind==="person" ? roomAccessPage(d,live,ids) : [];
    }),
    roomAccess: (c, id) =>
      result(async () => {
        const live=await currentActor(d,c.kind === "agent"
          ? {kind:"agent",orgId:c.orgId,agentId:c.agentId,scopes:[DRIVE_READ_SCOPE]}
          : {kind:"person",orgId:c.orgId,userId:c.userId,role:c.role,personal:false,scopes:[DRIVE_READ_SCOPE]});
        if(!live)throw new DriveError("not_found","No such file");
        return roomAccess(d,live,id);
      }),
    async accountsEvent(envelope) {
      return { applied: await applyAccountsEvent(d, envelope) };
    },
  };
}

/** A file or folder named by its Drive URN or its id; anything else is refused. */
export function activityTarget(target: string | undefined): { kind: "file" | "folder"; id: string } | undefined {
  if (target === undefined) return undefined;
  const id = target.replace(/^urn:admetos:drive:(file|folder):/, "");
  if (/^fil_[A-Za-z0-9]{8,40}$/.test(id)) return { kind: "file", id };
  if (/^fld_[A-Za-z0-9]{8,40}$/.test(id)) return { kind: "folder", id };
  throw new DriveError("invalid", "Name a file or a folder");
}
