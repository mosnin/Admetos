import { DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, type DriveCaller, type DriveRequestAt, type DriveResult, type DriveRoomAuthority, type DriveService } from "@admetos/contracts";
import { memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { DEFAULT_REQUEST_LIMITS, takeRequest, type RequestLimits } from "./request-limits.js";
import { THUMBNAIL_TYPE } from "./preview.js";
import {
  abortRequestUpload,
  abortUpload,
  applyAccountsEvent,
  applyBulkPlan,
  copyFile,
  planCopy,
  purgeCheck,
  listActivity,
  setEditLinks,
  editLink,
  startEditUpload,
  rememberFolder,
  zipUrl,
  completeRequestUpload,
  completeUpload,
  createFolder,
  fileRequest,
  DriveError,
  getFile,
  getFolder,
  listFolder,
  moveFile,
  purge,
  putPart,
  readThumbnail,
  renameFile,
  requestFiles,
  requestPutPart,
  requestUploadStatus,
  restore,
  restoreVersion,
  roomAccess,
  search,
  share,
  signedUrl,
  startRequestUpload,
  startUpload,
  trash,
  unshare,
  uploadStatus,
  usage,
  type Drive,
  type Principal,
} from "./drive.js";

const log = createLogger("drive");

/**
 * What the Admetos app (ADR 0050, 0051) calls over the service binding
 * (index.ts `DriveStore`). The app has verified the person and their role in
 * the workspace; Drive checks every node against them again. A refusal comes
 * back as a result the page shows, never a throw.
 */
export function driveService(d: Drive, opts: { limiter?: RateLimiter; requestLimits?: RequestLimits } = {}): DriveService & DriveRoomAuthority {
  const limiter = opts.limiter ?? memoryLimiter({ now: d.now });
  const requestLimits = opts.requestLimits ?? DEFAULT_REQUEST_LIMITS;
  async function result<T>(work: () => Promise<T>): Promise<DriveResult<T>> {
    try {
      return { ok: true, value: await work() };
    } catch (err) {
      if (err instanceof DriveError) return { ok: false, code: err.code, message: err.message };
      log.error("drive call failed", errorFields(err));
      return { ok: false, code: "unavailable", message: "Drive is unavailable right now. Try again." };
    }
  }
  const person = (c: DriveCaller): Principal => ({ kind: "person", orgId: c.orgId, userId: c.userId, role: c.role, personal: c.personal, scopes: [DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE] });
  const done = () => null;
  /** A file request's endpoints: counted against its token and the address the app saw, then answered. */
  const asHolder = <T>(at: DriveRequestAt, work: () => Promise<T>): Promise<DriveResult<T>> =>
    result(async () => {
      const wait = await takeRequest(limiter, requestLimits, at.token, at.address);
      if (wait !== null) throw new DriveError("rate_limited", `Retry after ${wait} seconds`);
      return work();
    });
  return {
    list: (c, at) => result(() => listFolder(d, person(c), at)),
    get: (c, id) => result(async () => {
      const g = await getFile(d, person(c), id);
      return { ...g.file, versions: g.versions, shares: g.shares };
    }),
    getFolder: (c, id) => result(async () => {
      const g = await getFolder(d, person(c), id);
      return { ...g.folder, shares: g.shares };
    }),
    search: (c, q) => result(() => search(d, person(c), q)),
    createFolder: (c, input) => result(() => createFolder(d, person(c), input)),
    startUpload: (c, input) => result(() => startUpload(d, person(c), { ...input, replaceFileId: input.replaceFileId })),
    putPart: (id, token, n, bytes) => result(() => putPart(d, id, token, n, bytes)),
    uploadStatus: (id, token) => result(() => uploadStatus(d, id, token)),
    completeUpload: (id, token) => result(() => completeUpload(d, id, token)),
    abortUpload: (id, token) => result(() => abortUpload(d, id, token).then(done)),
    rename: (c, id, name) => result(() => renameFile(d, person(c), id, name).then(done)),
    move: (c, id, folderId) => result(() => moveFile(d, person(c), id, folderId).then(done)),
    trash: (c, id) => result(() => trash(d, person(c), id).then(done)),
    restore: (c, id) => result(() => restore(d, person(c), id).then(done)),
    purge: (c, id) => result(() => purge(d, person(c), id)),
    restoreVersion: (c, id, v) => result(() => restoreVersion(d, person(c), id, v).then(done)),
    share: (c, id, input) => result(() => share(d, person(c), id, input)),
    unshare: (c, id) => result(() => unshare(d, person(c), id).then(done)),
    thumbnail: (c, id) => result(async () => ({ bytes: new Uint8Array(await new Response((await readThumbnail(d, person(c), id)).object.body).arrayBuffer()), mediaType: THUMBNAIL_TYPE })),
    contentUrl: (c, id, opts) => result(() => signedUrl(d, person(c), id, opts ?? {})),
    requestFiles: (c, folderId, input) => result(() => requestFiles(d, person(c), folderId, input)),
    fileRequest: (at) => asHolder(at, () => fileRequest(d, at.token)),
    startRequestUpload: (at, input) => asHolder(at, () => startRequestUpload(d, at.token, input)),
    requestPutPart: (at, id, token, n, bytes) => asHolder(at, () => requestPutPart(d, at.token, id, token, n, bytes)),
    requestUploadStatus: (at, id, token) => asHolder(at, () => requestUploadStatus(d, at.token, id, token)),
    completeRequestUpload: (at, id, token) => asHolder(at, () => completeRequestUpload(d, at.token, id, token)),
    abortRequestUpload: (at, id, token) => asHolder(at, () => abortRequestUpload(d, at.token, id, token).then(done)),
    usage: (c) => usage(d, person(c)),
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
    roomAccess: (c, id) =>
      result(() => roomAccess(d, c.kind === "agent" ? { kind: "agent", orgId: c.orgId, agentId: c.agentId, scopes: [DRIVE_READ_SCOPE] } : { kind: "person", orgId: c.orgId, userId: c.userId, role: c.role, personal: false, scopes: [DRIVE_READ_SCOPE] }, id)),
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
