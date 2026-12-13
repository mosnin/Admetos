import { DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, type DriveCaller, type DriveResult, type DriveRoomAuthority, type DriveService } from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { THUMBNAIL_TYPE } from "./preview.js";
import {
  abortUpload,
  applyAccountsEvent,
  completeUpload,
  createFolder,
  DriveError,
  getFile,
  getFolder,
  listFolder,
  moveFile,
  purge,
  putPart,
  readThumbnail,
  renameFile,
  restore,
  restoreVersion,
  roomAccess,
  search,
  share,
  signedUrl,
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
export function driveService(d: Drive): DriveService & DriveRoomAuthority {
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
    purge: (c, id) => result(() => purge(d, person(c), id).then(done)),
    restoreVersion: (c, id, v) => result(() => restoreVersion(d, person(c), id, v).then(done)),
    share: (c, id, input) => result(() => share(d, person(c), id, input)),
    unshare: (c, id) => result(() => unshare(d, person(c), id).then(done)),
    thumbnail: (c, id) => result(async () => ({ bytes: new Uint8Array(await new Response((await readThumbnail(d, person(c), id)).object.body).arrayBuffer()), mediaType: THUMBNAIL_TYPE })),
    contentUrl: (c, id, opts) => result(() => signedUrl(d, person(c), id, opts ?? {})),
    usage: (c) => usage(d, person(c)),
    // The collab service asks for a file's room (ADR 0073). Read scope only: a room never needs more of Drive.
    roomAccess: (c, id) =>
      result(() => roomAccess(d, c.kind === "agent" ? { kind: "agent", orgId: c.orgId, agentId: c.agentId, scopes: [DRIVE_READ_SCOPE] } : { kind: "person", orgId: c.orgId, userId: c.userId, role: c.role, personal: false, scopes: [DRIVE_READ_SCOPE] }, id)),
    async accountsEvent(envelope) {
      return { applied: await applyAccountsEvent(d, envelope) };
    },
  };
}
