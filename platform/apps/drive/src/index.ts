import {locationFor,namespaceFor,type LocationEnv} from "./location.js";
import { memoryBlobStore, r2BlobStore } from "./blob.js";
import { CoeditSession } from "./coedit-session.js";
import type { Drive } from "./core/context.js";
import type { BlobStore, SemanticIndex } from "./core/ports.js";
import type { CoeditRequest, CoeditResponse, LiveRequest, LiveResponse } from "./core/session-ports.js";
import { MaintenanceError } from "./jobs/maintenance.js";
import { sweep } from "./jobs/sweep.js";
import { TextSession } from "./live-session.js";
import { d1FullText, vectorSemantic } from "./search.js";
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { ADMETOS_ISSUER, DRIVE_AUDIENCE, type DriveCaller, type DriveReadOptions, type ResumeTransfer, type FilesDisplay, type FilePreferenceAction, type FilesCommand, type FilesContext, type VersionAction, type FilesDirectory, type FilesQuery, type DriveRequestAt, type DriveRequestInput, type DriveRoomCaller, type DriveGrantee, type DriveRole, type DriveSpace } from "@admetos/contracts";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { durableObjectLimiter, memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import type { DesktopRequest, DesktopIdentity, DesktopAction, DesktopSetup } from "@admetos/contracts";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import { fileDiagnostic } from "./diagnostics.js";
import { createApp } from "./app.js";
import { billStorage, httpStorageMeter } from "./meter.js";
import { drainOutbox, httpBusPublisher, pruneOutbox } from "./outbox.js";
import { imagesThumbnailer, type ImagesLike } from "./preview.js";
import { privateRenderer } from "./renditions.js";
import { managedScanner } from "./scan.js";
import { ocrService } from "./office-text.js";
import { visitorService, type VisitorEnv } from "./visitor-mail.js";
import { driveService } from "./service.js";

export { RateLimitCounter } from "@admetos/sdk/ratelimit";

const log = createLogger("drive");
const outbound = tracedFetch((i, init) => fetch(i, init));

/**
 * Composition root: the only file that names R2, Vectorize, Workers AI or Images.
 * Without the `FILES` bucket Drive refuses everything (503) unless
 * `DRIVE_ALLOW_MEMORY=1` (local development only) runs it on the in-memory
 * store. Without `DRIVE_URL_SECRET` it refuses too: a signed URL made with
 * no key would be a URL anyone could make. Semantic search is on only with
 * both `VECTORS` and `AI` bound and `DRIVE_EMBEDDING_MODEL` named. Image
 * thumbnails are on only with `IMAGES` (Cloudflare Images) bound; PDF text
 * needs no binding.
 */
// This binding is only available to the authenticated Files service.
export class FilesTextRoom extends DurableObject {
  private session = new TextSession();
  private shared = new CoeditSession();
  async office(input:CoeditRequest):Promise<CoeditResponse>{
    return this.shared.handle(input,Date.now());
  }
  async run(input: LiveRequest):Promise<LiveResponse>{
    return this.session.handle(input,Date.now());
  }
}

export interface Env extends TracingEnv, LocationEnv, VisitorEnv {
  LIVE_TEXT?: DurableObjectNamespace<FilesTextRoom>;
  DB: D1Database;
  FILES?: R2Bucket;
  ISSUER: string;
  PUBLIC_URL: string;
  DRIVE_URL_SECRET?: string;
  DRIVE_ALLOW_MEMORY?: string;
  DRIVE_CLIENT_ID?: string;
  DRIVE_CLIENT_SECRET?: string;
  EVENTS_URL?: string;
  BILLING_URL?: string;
  VECTORS?: { upsert(v: unknown[]): Promise<unknown>; deleteByIds(ids: string[]): Promise<unknown>; query(v: number[], o: unknown): Promise<{ matches: { id: string }[] }> };
  AI?: { run(model: string, input: { text: string[] }): Promise<{ data?: number[][] }> };
  DRIVE_EMBEDDING_MODEL?: string;
  IMAGES?: ImagesLike;
  FILES_OCR?: Fetcher;
  FILES_SPEECH?: Fetcher;
  FILES_VISION?: Fetcher;
  FILES_RENDERER?: Fetcher;
  FILES_SCANNER?: Fetcher;
  FILES_SCAN_LIMIT_MIB?: string;
  FILES_REQUIRE_SCANNER?: string;
  FILES_PRESERVATION_ORGS?: string;
  FILES_ACCOUNTS?: import("@admetos/contracts").FilesAuthorityBinding & {fileTemplates(org:string):Promise<import("@admetos/contracts").FileTemplateOption[]>;fileTarget(org:string,urn:string):Promise<import("@admetos/contracts").FileLinkTarget|null>;fileInstallation(org:string,app:string,origin:string):Promise<import("@admetos/contracts").InstalledFileProduct|null>};
  RATE_LIMITER?: DurableObjectNamespace;
}

let memory: BlobStore | undefined;
function blobsFor(env: Env): BlobStore | null {
  if (env.FILES) return r2BlobStore(env.FILES);
  if (env.DRIVE_ALLOW_MEMORY === "1") return (memory ??= memoryBlobStore());
  return null;
}

function semanticFor(env: Env): SemanticIndex | undefined {
  const model = env.DRIVE_EMBEDDING_MODEL;
  if (!env.VECTORS || !env.AI || !model) return undefined;
  const ai = env.AI;
  return vectorSemantic(env.VECTORS as never, { embed: async (text) => (await ai.run(model, { text })).data ?? [] });
}

function driveFor(env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Drive | null {
  const storageLocation=locationFor(env);
  if(storageLocation===null||(storageLocation&&(!env.LIVE_TEXT||!env.RATE_LIMITER||!env.FILES)))return null;
  const live=env.LIVE_TEXT?namespaceFor(env,env.LIVE_TEXT):undefined;
  const blobs = blobsFor(env);
  if (!blobs || !env.DRIVE_URL_SECRET || (!env.FILES_ACCOUNTS && env.DRIVE_ALLOW_MEMORY !== "1")) return null;
  return {
    db: env.DB,
    storageLocation,
    visitor: visitorService(env),
    coedit: live ? key=>live.get(live.idFromName(key)):undefined,
    live: live ? key=>live.get(live.idFromName(key)):undefined,
    filePrincipal:env.FILES_ACCOUNTS ? input=>env.FILES_ACCOUNTS!.principal(input):undefined,
    fileTemplates:env.FILES_ACCOUNTS ? org=>env.FILES_ACCOUNTS!.fileTemplates(org):undefined,
    fileTarget:env.FILES_ACCOUNTS ? (org,urn)=>env.FILES_ACCOUNTS!.fileTarget(org,urn):undefined,
    fileInstallation:env.FILES_ACCOUNTS ? (org,app,origin)=>env.FILES_ACCOUNTS!.fileInstallation(org,app,origin):undefined,
    blobs,
    text: d1FullText(env.DB),
    semantic: semanticFor(env),
    speech:env.FILES_SPEECH,
    vision: env.FILES_VISION,
    renderer:env.FILES_RENDERER?privateRenderer(env.FILES_RENDERER):undefined,
    scanner: env.FILES_SCANNER ? managedScanner(env.FILES_SCANNER,env.FILES_SCAN_LIMIT_MIB):undefined,
    requireScanner: env.FILES_REQUIRE_SCANNER==="1",
    preservationOrgs:env.FILES_PRESERVATION_ORGS?.split(",").filter(id=>/^org_[A-Za-z0-9_-]{2,80}$/.test(id)),
    ocr: env.FILES_OCR ? ocrService(env.FILES_OCR):undefined,
    thumbnailer: env.IMAGES ? imagesThumbnailer(env.IMAGES) : undefined,
    // Previews are made after the answer is sent; what this misses, the cron makes.
    defer: ctx ? (work) => ctx.waitUntil(work) : undefined,
    publicUrl: env.PUBLIC_URL,
    urlSecret: env.DRIVE_URL_SECRET,
    now: Date.now,
  };
}

let verifier: { issuer: string; v: ReturnType<typeof admetosVerifier> } | undefined;
function accessVerifier(env: Env) {
  if (verifier?.issuer !== env.ISSUER) verifier = { issuer: env.ISSUER, v: admetosVerifier({ issuer: env.ISSUER, audience: DRIVE_AUDIENCE }) };
  return verifier.v;
}
let limiter: { source:Env["RATE_LIMITER"]; area: string|undefined; l: RateLimiter } | undefined;
function limiterFor(env: Env): RateLimiter {
  const source=env.RATE_LIMITER,area=env.FILES_STORAGE_JURISDICTION;
  if(!limiter||limiter.source!==source||limiter.area!==area)
    limiter={source,area,l:source?durableObjectLimiter(namespaceFor(env,source)):memoryLimiter()};
  return limiter.l;
}

const handle = withTrace("drive", (request: Request, env: Env, ctx: ExecutionContext) => {
  const drive = driveFor(env, ctx);
  if (!drive) return Response.json({ error: "unavailable", message: "Files storage is not configured" }, { status: 503 });
  const app = createApp({
    drive,
    verifyAgent: (token) => verifyAgentToken(token, { issuer: env.ISSUER, audience: DRIVE_AUDIENCE }),
    verifyAccess: (token) => accessVerifier(env).verifyAccessToken(token),
    limiter: limiterFor(env),
  });
  return app.fetch(request, env, ctx);
}, { routeOnly: true });

/** Uploads, the trash, deleted workspaces, storage bills and events. */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "drive",
    async () => {
      // Keep unrelated queues moving when one dependency fails. Finish any
      // debit or publish in progress, then yield before the next cron tick.
      const issuer = env.ISSUER || ADMETOS_ISSUER;
      const deadline = AbortSignal.timeout(4 * 60 * 1000);
      const jobs = {
        cleanup: async () => {
          const drive = driveFor(env);
          if (!drive) return;
          const swept = await sweep(drive);
          if (swept.aborted || swept.finished || swept.purged || swept.previews) log.info("swept", swept);
        },
        billing: async () => {
          if (!(env.DRIVE_CLIENT_ID && env.DRIVE_CLIENT_SECRET && env.BILLING_URL)) return;
          const meter = httpStorageMeter({ issuer, clientId: env.DRIVE_CLIENT_ID, clientSecret: env.DRIVE_CLIENT_SECRET, billingUrl: env.BILLING_URL, fetch: outbound });
          const billed = await billStorage(env.DB, meter, Date.now(), 100, deadline);
          if (billed.charged || billed.refused) log.info("billed storage", billed);
        },
        events: async () => {
          if (!(env.DRIVE_CLIENT_ID && env.DRIVE_CLIENT_SECRET && env.EVENTS_URL)) return;
          const publisher = httpBusPublisher({ issuer, clientId: env.DRIVE_CLIENT_ID, clientSecret: env.DRIVE_CLIENT_SECRET, eventsUrl: env.EVENTS_URL, fetch: outbound });
          const sent = await drainOutbox(env.DB, publisher, Date.now(), 200, deadline);
          if (sent) log.info("published events", { events: sent });
          await pruneOutbox(env.DB, Date.now());
        },
      };
      const results = await Promise.allSettled(Object.values(jobs).map((job) => job()));
      const failed = results.flatMap((result, i) => {
        if (result.status !== "rejected") return [];
        const name = Object.keys(jobs)[i]!;
        log.error("scheduled Files task failed", {
          name,
          ...fileDiagnostic(result.reason),
          ...(result.reason instanceof MaintenanceError ? { failures: result.reason.failures } : {}),
        });
        return [name];
      });
      if (failed.length) throw new Error("Files maintenance failed for " + failed.join(", "));
    },
    undefined,
    { name: "drive.scheduled" },
  );
}

/**
 * Drive for the Admetos app, Accounts and the collab service, over service bindings (RPC). A
 * named entrypoint with no URL: only a Worker bound to it can call, and that
 * Worker has verified the person first.
 */
export class DriveStore extends WorkerEntrypoint<Env> {
  private service() {
    const drive = driveFor(this.env, this.ctx);
    if (!drive) throw new Error("Files storage is not configured");
    return driveService(drive, { limiter: limiterFor(this.env) });
  }
  searchablePdf(c:DriveCaller,bytes:Uint8Array){return this.service().searchablePdf(c,bytes);}
  desktopManage(c: DriveCaller, action: DesktopAction, setup?: DesktopSetup) {
    return this.service().desktopManage(c,action,setup);
  }
  desktopLookup(identity: DesktopIdentity, source: string) {
    return this.service().desktopLookup(identity,source);
  }
  desktopRead(c: DriveCaller, request: DesktopRequest) {
    return this.service().desktopRead(c,request);
  }
  referenceIndex(c: DriveCaller,input:import("@admetos/contracts").LinkedCommand){return this.service().referenceIndex!(c,input);}
  command(c:DriveCaller,input:FilesCommand,context?:FilesContext) {return this.service().command(c,input,context);}
  list(c: DriveCaller, at: FilesDirectory) {
    return this.service().list(c, at);
  }
  library(c: DriveCaller, at: FilesQuery) {
    return this.service().library(c, at);
  }
  display(c: DriveCaller, settings?: FilesDisplay) {
    return this.service().display(c, settings);
  }
  preference(c: DriveCaller, id: string, action: FilePreferenceAction) {
    return this.service().preference(c, id, action);
  }
  planBulk(c: DriveCaller, input: { op: "move" | "trash" | "restore"; files: string[]; folderId?: string | null }) {
    return this.service().planBulk(c, input);
  }
  archive(c: DriveCaller, files: string[]|import("@admetos/contracts").ArchivePart|import("@admetos/contracts").HeldArchive) {
    return this.service().archive(c, files);
  }
  content(c: DriveCaller, id: string, opts: DriveReadOptions) {
    return this.service().content(c, id, opts);
  }
  get(c: DriveCaller, id: string, purpose?: "picker") {
    return this.service().get(c, id, purpose);
  }
  getFolder(c: DriveCaller, id: string, purpose?: "picker") {
    return this.service().getFolder(c, id, purpose);
  }
  search(c: DriveCaller, q: string) {
    return this.service().search(c, q);
  }
  createFolder(c: DriveCaller, input: { drop?:import("@admetos/contracts").DropApproval; space: DriveSpace; parentId: string | null; name: string }) {
    return this.service().createFolder(c, input);
  }
  startUpload(c: DriveCaller, input: { drop?:import("@admetos/contracts").DropApproval; space: DriveSpace; folderId: string | null; name: string; bytes: number; mediaType?: string; replaceFileId?: string; baseVersionId?: string; checkoutToken?: string; resumable?: boolean; startIntent?: string; sync?: import("@admetos/contracts").SyncUpload; product?: import("@admetos/contracts").FileCreationApproval }) {
    return this.service().startUpload(c, input);
  }
  pendingTransfers(c: DriveCaller) {
    return this.service().pendingTransfers(c);
  }
  confirmLegacyUpload(c: DriveCaller, uploadId: string, token: string) {
    return this.service().confirmLegacyUpload!(c, uploadId, token);
  }
  resumeTransfer(c: DriveCaller, input: ResumeTransfer) {
    return this.service().resumeTransfer(c, input);
  }
  discardTransfer(c: DriveCaller, id: string, revision: number) {
    return this.service().discardTransfer(c, id, revision);
  }
  putPart(uploadId: string, token: string, n: number, bytes: Uint8Array) {
    return this.service().putPart(uploadId, token, n, bytes);
  }
  uploadStatus(uploadId: string, token: string) {
    return this.service().uploadStatus(uploadId, token);
  }
  completeUpload(uploadId: string, token: string) {
    return this.service().completeUpload(uploadId, token);
  }
  abortUpload(uploadId: string, token: string) {
    return this.service().abortUpload(uploadId, token);
  }
  rename(c: DriveCaller, id: string, name: string) {
    return this.service().rename(c, id, name);
  }
  move(c: DriveCaller, id: string, folderId: string | null) {
    return this.service().move(c, id, folderId);
  }
  trash(c: DriveCaller, id: string) {
    return this.service().trash(c, id);
  }
  restore(c: DriveCaller, id: string) {
    return this.service().restore(c, id);
  }
  purge(c: DriveCaller, id: string) {
    return this.service().purge(c, id);
  }
  purgeCheck(c: DriveCaller, id: string) {
    return this.service().purgeCheck(c, id);
  }
  activity(c: DriveCaller, at: { target?: string; cursor?: string }) {
    return this.service().activity(c, at);
  }
  setEditLinks(c: DriveCaller, on: boolean) {
    return this.service().setEditLinks(c, on);
  }
  editLink(at: DriveRequestAt) {
    return this.service().editLink(at);
  }
  startEditUpload(at: DriveRequestAt, input: { bytes: number; mediaType?: string }) {
    return this.service().startEditUpload(at, input);
  }
  rememberFolder(c: DriveCaller, id: string, on: boolean) {
    return this.service().rememberFolder(c, id, on);
  }
  attach(c: DriveCaller, id: string, versionId: string, app: string) {
    return this.service().attach(c, id, versionId, app);
  }
  copy(c: DriveCaller, id: string, into: { drop?:import("@admetos/contracts").DropApproval; space: DriveSpace; folderId: string | null;versionId?:string }) {
    return this.service().copy(c, id, into);
  }
  planCopy(c: DriveCaller, id: string, into: { drop?:import("@admetos/contracts").DropApproval; space: DriveSpace; folderId: string | null }) {
    return this.service().planCopy(c, id, into);
  }
  applyPlan(c: DriveCaller, plan: { plan: string; digest: string; count: number }) {
    return this.service().applyPlan(c, plan);
  }
  zipUrl(c: DriveCaller, id: string) {
    return this.service().zipUrl(c, id);
  }
  versionAction(c: DriveCaller, id: string, versionId: string, action: VersionAction, app?: string) {
    return this.service().versionAction(c,id,versionId,action,app);
  }
  restoreVersion(c: DriveCaller, id: string, versionId: string) {
    return this.service().restoreVersion(c, id, versionId);
  }
  share(c: DriveCaller, id: string, input: { grantee: DriveGrantee; role: DriveRole; expiresAt?: string;message?:string }) {
    return this.service().share(c, id, input);
  }
  unshare(c: DriveCaller, shareId: string) {
    return this.service().unshare(c, shareId);
  }
  thumbnail(c: DriveCaller, id: string, version?:string) {
    return this.service().thumbnail(c, id,version);
  }
  contentUrl(c: DriveCaller, id: string, opts?: { download?: boolean }) {
    return this.service().contentUrl(c, id, opts);
  }
  requestFiles(c: DriveCaller, folderId: string, input: DriveRequestInput) {
    return this.service().requestFiles(c, folderId, input);
  }
  /** A file request's holder, as the app's Worker saw them (the token and their address): ADR 0053 decision 18. */
  folderLink(at: DriveRequestAt, folder?: string, cursor?: string) {
    return this.service().folderLink(at, folder, cursor);
  }
  folderLinkContent(at: DriveRequestAt, id: string, options: DriveReadOptions) {
    return this.service().folderLinkContent(at, id, options);
  }
  fileRequest(at: DriveRequestAt) {
    return this.service().fileRequest(at);
  }
  startRequestUpload(at: DriveRequestAt, input: { name: string; bytes: number; mediaType?: string }) {
    return this.service().startRequestUpload(at, input);
  }
  requestPutPart(at: DriveRequestAt, uploadId: string, token: string, n: number, bytes: Uint8Array) {
    return this.service().requestPutPart(at, uploadId, token, n, bytes);
  }
  requestUploadStatus(at: DriveRequestAt, uploadId: string, token: string) {
    return this.service().requestUploadStatus(at, uploadId, token);
  }
  completeRequestUpload(at: DriveRequestAt, uploadId: string, token: string) {
    return this.service().completeRequestUpload(at, uploadId, token);
  }
  abortRequestUpload(at: DriveRequestAt, uploadId: string, token: string) {
    return this.service().abortRequestUpload(at, uploadId, token);
  }
  deleteTrash(c: DriveCaller, items: { id: string; trashedAt: string }[]) {
    return this.service().deleteTrash(c, items);
  }
  storage(c: DriveCaller) {
    return this.service().storage(c);
  }
  setQuota(c: DriveCaller, bytes: number, expected?: number) {
    return this.service().setQuota(c, bytes, expected);
  }
  usage(c: DriveCaller) {
    return this.service().usage(c);
  }
  /** For the collab service's file rooms (ADR 0073): how far a person or agent reaches one file. */
  roomAccess(c: DriveRoomCaller, id: string) {
    return this.service().roomAccess(c, id);
  }
  roomAccessPage(c: Extract<DriveRoomCaller,{kind:"person"}>, ids: string[]) {
    return this.service().roomAccessPage(c, ids);
  }
  async accountsEvent(envelope: unknown) {
    try {
      return await this.service().accountsEvent(envelope);
    } catch (err) {
      // Accounts keeps the event in its outbox and hands it over again.
      log.error("applying a lifecycle event failed", fileDiagnostic(err));
      throw err;
    }
  }
}

export default {
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
  scheduled(_controller, env) {
    tracingFromEnv(env);
    return scheduled(env).finally(flushSpans);
  },
} satisfies ExportedHandler<Env>;
