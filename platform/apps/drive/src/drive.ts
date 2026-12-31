/**
 * Compatibility surface for in-process consumers of the original Drive module.
 * Production modules import the owners directly. See docs/design/files.md.
 */

import { DRIVE_APP_SCOPE, DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { levelOn } from "./access/authority.js";
import { mayLink } from "./access/policy.js";
import { EDITOR, KEEPER, MANAGER, VIEWER } from "./access/roles.js";
import { requestsLostSql } from "./sharing/link-policy.js";

export { deliveryLevel, fileFor } from "./access/authority.js";
export { placeFor, shortcutDestination } from "./access/destinations.js";
export { isLimited, requireShare } from "./access/policy.js";
export { accessReport, agentAccess, sharingControls } from "./access/review.js";
export { CONTRIBUTE, EDITOR, libraryHint, libraryRoleOf, roleFor, VIEWER } from "./access/roles.js";
export { visibleItem, visiblePage } from "./access/visibility.js";
export { DriveError, type Drive } from "./core/context.js";
export { actorOf, canRead, canWrite, type Principal } from "./core/identity.js";
export { auditStmt, eventStmt } from "./core/journal.js";
export { fileView, spaceKey } from "./core/rows.js";
export { listActivity } from "./items/activity.js";
export { applyBulkPlan, planBulk } from "./items/bulk.js";
export { readContent, readSigned, signedUrl, streamContent, streamVersion } from "./items/content.js";
export { attachFile, copyFile, copyStmts, planCopy, type CopyPlan } from "./items/copy.js";
export { createFolder, limitedFolder } from "./items/folders.js";
export { listFolder, search, sharedWith } from "./items/list.js";
export { getFile, getFolder, roomAccess, roomAccessPage } from "./items/metadata.js";
export { moveFile, moveFolder, prepareMove, renameFile, renameFolder } from "./items/moves.js";
export { getBulkPlan, type BulkOp, type BulkPlan, type BulkResult, type PlanOp } from "./items/plans.js";
export { purge, restore, trash } from "./items/trash.js";
export { restoreVersion, versionAction } from "./items/versions.js";
export { archiveTree, readZip, streamSelection, ZIP_NOTE, zipUrl } from "./items/zip.js";
export { applyAccountsEvent } from "./jobs/accounts.js";
export { deleteTrash, detachDeleted, drainDeletions, purgeCheck } from "./jobs/deletions.js";
export { memoryAddStmts, memoryChangeStmts, memoryFiles, memoryFileText, rememberFolder, syncFolder, syncMemory } from "./jobs/memory.js";
export { sweep } from "./jobs/sweep.js";
export { editLink, setEditLinks, startEditUpload } from "./sharing/edits.js";
export { share, unshare, updateGrant } from "./sharing/grants.js";
export { liveFolderLink, uploadLinkScope } from "./sharing/link-policy.js";
export {
  abortRequestUpload,
  completeRequestUpload,
  fileRequest,
  readLink,
  requestFiles,
  requestPutPart,
  requestUploadStatus,
  startRequestUpload,
} from "./sharing/requests.js";
export { budgetError, ensureOrg } from "./storage/capacity.js";
export { indexFile, indexSaved, indexStatus, makePreviews, readFileText, readThumbnail } from "./storage/previews.js";
export { SEARCH_TEXT_BYTES, textOf } from "./storage/text.js";
export { setQuota, storageBreakdown, usage } from "./storage/usage.js";
export { abortCopy, advanceCopy } from "./uploads/account-copy.js";
export { preflight, startUpload, writeFile } from "./uploads/begin.js";
export { completeUpload } from "./uploads/complete.js";
export { abortUpload, putPart, uploadStatus } from "./uploads/parts.js";
export { confirmLegacyUpload, discardTransfer, pendingTransfers, resumeTransfer } from "./uploads/recovery.js";
export { inspectUpload, quarantine, retryUploadCheck } from "./uploads/review.js";

export const _test = {
  levelOn,
  mayLink,
  requestsLostSql,
  MANAGER,
  EDITOR,
  KEEPER,
  VIEWER,
  scopes: [DRIVE_READ_SCOPE, DRIVE_WRITE_SCOPE, DRIVE_APP_SCOPE],
};
