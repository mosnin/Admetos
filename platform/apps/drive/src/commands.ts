import { handleShortcut } from "./shortcuts.js";
import { groupStars } from "./selection.js";
import { recognitionSettings, requestRecognition, recognizedText } from "./recognition.js";
import { FilesCommand, type FilesContext, type FilesReply } from "@admetos/contracts";
import { accessReport, agentAccess, sharingControls } from "./access/review.js";
import { roleFor } from "./access/roles.js";
import { visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import type { Principal } from "./core/identity.js";
import { limitedFolder } from "./items/folders.js";
import { updateGrant } from "./sharing/grants.js";
import { indexStatus } from "./storage/previews.js";
import { preflight } from "./uploads/begin.js";
import { inspectUpload, quarantine, retryUploadCheck } from "./uploads/review.js";

import { apps, connect, disconnect } from "./connections.js";
import { planArchive } from "./archive-parts.js";
import { handleDelivery } from "./delivery.js";
import { handleDigest } from "./digest.js";
import { handleRecords } from "./records.js";
import { handleAssist } from "./assist.js";
import { handleLibraryRoles } from "./library-roles.js";
import { handleBudgets } from "./budgets.js";
import { handleImports } from "./imports.js";
import { handleProducts } from "./products.js";
import { ownerDetails } from "./properties.js";
import { handleLinked } from "./linked.js";
import { handleViewerTool } from "./viewer-actions.js";
import { handleProjects } from "./projects.js";
import { plays } from "./plays.js";
import { handleDevices } from "./devices.js";
import { handleSync } from "./sync.js";
import { handleTransfers } from "./transfers.js";
import { handlePreservation } from "./preservation.js";
import { reviewDrop } from "./drop.js";
import { handleTrash } from "./trash.js";
import { handleTeamMove } from "./team-move.js";
import { handleReceipts } from "./receipts.js";
import { handleCapacity } from "./capacity.js";
import { handleCoedit } from "./coedit.js";
import { handleTreeTransfer } from "./tree-transfer.js";
import { handleRelocation } from "./relocation.js";
import { handleSharePeople } from "./share-people.js";
import { handleLive } from "./live.js";
import { handleHandoff } from "./handoff.js";
import { handleAdmin } from "./admin.js";
import { handleSources } from "./sources.js";
import { handleRecovery } from "./recovery.js";
import { handleChanges } from "./changes.js";
import { handleApprovals } from "./approvals.js";
import { handleInbox } from "./inbox.js";
import { handleDrafts } from "./drafts.js";
import { rendition } from "./renditions.js";
import { storageHistory } from "./storage-history.js";
import {handleSpeech} from "./speech.js";
import { handleReader } from "./reader.js";
import { verifyBytes } from "./verify-bytes.js";
import { organize } from "./organize.js";

export async function command(d: Drive, p: Principal, input: FilesCommand, context: FilesContext = {}): Promise<FilesReply> {
  const parsed = FilesCommand.safeParse(input);
  if (p.kind !== "person" || !parsed.success) throw new DriveError("invalid", "Invalid Files action");
  const request = parsed.data;
  switch (request.op) {
    case "sharePeople":
      return handleSharePeople(d,p,request,context);
    case "reviewMove":
    case "applyMove":
      return handleRelocation(d,p,request);
    case "startFolderTransfer":
    case "folderTransfers":
    case "reviewFolderTransfer":
    case "resumeFolderTransfer":
    case "cancelFolderEntries":
    case "forgetFolderTransfer":
      return handleTreeTransfer(d,p,request);
    case "coJoin":
    case "coSync":
    case "coFreeze":
    case "coFinish":
    case "coLeave":
      return handleCoedit(d,p,request);
    case "capacityRequests":
    case "askCapacity":
    case "withdrawCapacity":
    case "decideCapacity":
    case "readCapacity":
      return handleCapacity(d,p,request);
    case "uploadLinks":
    case "uploadReceipts":
      return handleReceipts(d,p,request);
    case "teamMoveReview":
    case "teamMove":
      return handleTeamMove(d,p,request);
    case "trashReview":
    case "trashConfirm":
    case "trashProgress":
    case "trashContinue":
      return handleTrash(d,p,request);
    case "reviewDrop":
      return reviewDrop(d,p,request);
    case "caseList":
    case "casePick":
    case "casePreview":
    case "caseCreate":
    case "caseGrant":
    case "caseDecision":
    case "caseFind":
    case "caseAudit":
    case "caseExport":
      return handlePreservation(d,p,request,context);
    case "accountCopies":
    case "offerCopy":
    case "cancelCopy":
    case "reviewCopy":
    case "receiveCopy":
      return handleTransfers(d,p,request,context);
    case "syncPairs":
    case "pairFolder":
    case "syncState":
    case "syncCheck":
    case "syncFiles":
    case "syncComplete":
      return handleSync(d,p,request);
    case "encryptionCheck":
    case "deviceStatus":
    case "devicePolicy":
    case "requestDevice":
    case "approveDevice":
    case "forgetDevice":
      return handleDevices(d,p,request);
    case "playInfo":
    case "playConsent":
    case "playSettings":
      return plays(d,p,request);
    case "reviewProject":
    case "createProject":
    case "projectLinks":
    case "addProjectLinks":
    case "removeProjectLink":
      return handleProjects(d,p,request,context);
    case "reviewFileAction":
    case "approveFileAction":
    case "sendFileCopy":
      return handleViewerTool(d,p,request);
    case "previewLinked":
    case "pinLinked":
    case "linkedItems":
    case "openLinked":
    case "removeLinked":
      return handleLinked(d,p,request,context);
    case "appDetails":
      return ownerDetails(d,p,request);
    case "templateCatalog":
    case "startTemplate":
    case "productOrigin":
    case "productPreset":
    case "productInfo":
    case "productDestination":
    case "productCreated":
    case "productShare":
      return handleProducts(d,p,request,context);
    case "compareImport":
    case "verifyImport":
    case "importShortcut":
      return handleImports(d,p,request);
    case "storageBudgets":
    case "allowance":
    case "setBudget":
      return handleBudgets(d,p,request);
    case "libraryRoles":
    case "setLibraryRole":
      return handleLibraryRoles(d,p,request,context);
    case "startLabelChecks":
    case "stopLabelChecks":
    case "checkLabels":
    case "suggestMoves":
    case "suggestLabels":
    case "reviewLabel":
    case "classificationReview":
    case "closeClassification":
      return handleAssist(d,p,request);
    case "recordQueue":
    case "documentRecords":
    case "requestRecord":
    case "prepareRecord":
    case "answerRecord":
    case "cancelRecord":
    case "exportRecord":
    case "verifyRecord":
      return handleRecords(d,p,request,context);
    case "digest":
    case "digestSettings":
    case "digestRead":
      return handleDigest(d,p,request,context);
    case "archivePlan":return planArchive(d,p,request.ids,request.mib);
    case "delivery":
    case "deliveryFlags":
    case "protectedView":
    case "print":
    case "dataRules":
    case "createRule":
    case "removeRule":
    case "exception":return handleDelivery(d,p,request);
    case "liveJoin":
    case "liveSync":
    case "livePublish":
    case "liveLeave":return handleLive(d,p,request);
    case "handoffPreview":
    case "offerHandoff":
    case "handoffs":
    case "answerHandoff":
    case "exitReview":
    case "exitItems":
    case "exitSignoff":return handleHandoff(d,p,request,context);
    case "audit":
    case "register":
    case "closeExposure":
    case "exposure":return handleAdmin(d,p,request);
    case "sourceAccess":
    case "sourceCheck":
    case "seen":
    case "visualInfo":
    case "evidence":
    case "catchUp": return handleSources(d,p,request);
    case "retention":
    case "reviewVersions":
    case "versionStorage":
    case "previewRecovery":
    case "runRecovery":
    case "undoRecovery":
    case "operations": return handleRecovery(d,p,request);
    case "suggestions":
    case "suggest":
    case "resolveSuggestion":
    case "versionNote": return handleChanges(d,p,request);
    case "approvals":
    case "approvalQueue":
    case "requestApproval":
    case "decideApproval":
    case "cancelApproval":
    case "lockContent":
    case "unlockContent": return handleApprovals(d,p,context,request);
    case "storageHistory": return storageHistory(d,p,request.before);
    case "rendition": return rendition(d,p,request);
    case "speechInfo":
    case "transcribe": return handleSpeech(d,p,request);
    case "exportPreview":
    case "captions":
    case "updateTrack":
    case "position":
      return handleReader(d,p,request);
    case "draftStorage":
    case "drafts":
    case "readDraft":
    case "discardDraft":
    case "saveDraft":
      return handleDrafts(d,p,request);
    case "agentAccess": return agentAccess(d,p,request.id,request.agent,request.version);
    case "connect": return connect(d,p,context,request);
    case "disconnect": return disconnect(d,p,request.id);
    case "apps": return apps(d,p,request.file);
    case "limited": return limitedFolder(d,p,request.location,request.name);
    case "sharing": return sharingControls(d,p,request.id,request.editorsCanShare);
    case "policy":
    case "invite":
    case "inbox":
    case "invitations":
    case "inviteUpdate":
    case "spamInvitations":
    case "inviteDecision":
    case "inviteFolder":
    case "unblock":
    case "acknowledge":
    case "askAccess":
    case "decideAccess":
    case "review":
      return handleInbox(d, p, context, request);
    case "quarantine":
      return quarantine(d, p);
    case "retryUploadCheck":
      return retryUploadCheck(d, p, request);
    case "inspectUpload":
      return inspectUpload(d, p, request.id, request.action);
    case "index":
      return indexStatus(d, p, request.id, request.retry);
    case "verifyBytes":
      return verifyBytes(d, p, request);
    case "recognition":
      return recognitionSettings(d,p,request.set);
    case "recognizedText":
      return recognizedText(d, p, request.id, request.version);
    case "recognize":
      return requestRecognition(d,p,request.id,request.version);
    case "preflight":
      return preflight(d, p, request);
    case "fileTasks":
    case "assignTask":
    case "unassignTask":
    case "taskList":
      throw new DriveError("unavailable","Assignments require the Collab binding");
    case "taskFiles": {
      const levels=new Map<string,number>();
      const visible=await visiblePage(d,p,request.ids,false,levels);
      return [...visible].flatMap(([id,v])=>{
        const role=roleFor(levels.get(id)??0);
        return v.file&&role!=="none"?[{id,name:v.file.name,role}]:[];
      });
    }
    case "recentPeople": {
      if (p.personal||p.guest)return {users:[]};
      const recent=await d.db.prepare(`SELECT grantee_id,target_id FROM share
        WHERE org_id=? AND created_by_type='user' AND created_by=? AND grantee_kind='person' AND grantee_id<>?
          AND (expires_at IS NULL OR expires_at>?) AND NOT EXISTS (SELECT 1 FROM departed WHERE org_id=share.org_id AND user_id=share.grantee_id)
        ORDER BY created_at DESC,id LIMIT 40`).bind(p.orgId,p.userId,p.userId,d.now()).all<{target_id:string;grantee_id:string}>();
      const visible=await visiblePage(d,p,[...new Set(recent.results.map(r=>r.target_id))]);
      return {users:[...new Set(recent.results.filter(r=>visible.has(r.target_id)).map(r=>r.grantee_id))].slice(0,8)};
    }
    case "shortcuts":
    case "publishShortcut":
    case "openShortcut":
    case "changeShortcut":
      return handleShortcut(d,p,request);
    case "setStars":
      return groupStars(d,p,request.ids,request.starred);
    case "access":
      if (request.user && request.user !== p.userId && !context.memberRole) throw new DriveError("not_found", "Member unavailable");
      return accessReport(d, p, request.id, request.user && context.memberRole ? { userId: request.user, role: context.memberRole } : undefined,request.explain,request.agent);
    case "updateShare":
      return updateGrant(d, p, request.id, request.role, request.expiresAt,request.expected);
    default:
      return organize(d, p, request);
  }
}
