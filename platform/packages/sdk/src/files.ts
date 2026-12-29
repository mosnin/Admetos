/** Files in another Admetos product. The picker runs in a browser at the
 * registered product origin. Keep the API client and its grants server-side. */
import type { PickConstraints } from "@admetos/contracts";
import type {
  DriveFile,
  DriveFolder,
  DriveListing,
  DriveShare,
  DriveSpace,
  DriveUploadTicket,
  DriveUsage,
  FileRecipient,
  FolderReference,
  FileChanges,
  GrantedFile,
  FileReference,
} from "@admetos/contracts";

export type { FileReference } from "@admetos/contracts";
const defaultApp = "https://app.admetos.org";
const defaultApi = "https://drive.admetos.org";
const fileId = /^fil_[a-zA-Z0-9]{16,40}$/;
const folderId = /^fld_[a-zA-Z0-9]{16,40}$/;
const grantId = /^fga_[a-z0-9]{32}$/;
function grantPath(id: string) {
  if (!grantId.test(id)) throw new TypeError("Invalid app selection");
  return "selections/" + id;
}
const versionId = /^ver_[a-zA-Z0-9]{16,40}$/;

function origin(value: string) {
  const u = new URL(value);
  if (u.protocol !== "https:" || u.origin !== value) throw new TypeError("Pass an exact HTTPS origin");
  return value;
}

function id(value: string, type: "file" | "folder") {
  const prefix = "urn:admetos:drive:" + type + ":";
  const raw = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  if (!(type === "file" ? fileId : folderId).test(raw)) throw new TypeError("Invalid " + type + " reference");
  return raw;
}

/** A durable deep link, carrying no access grant. */
export function filesUrl(
  reference: string | Pick<FileReference, "urn" | "versionId" | "tracking" | "workspace"> | FolderReference,
  webOrigin = defaultApp,
): string {
  const urn = typeof reference === "string" ? reference : reference.urn;
  const url = new URL("/files", origin(webOrigin));
  if (urn.startsWith("urn:admetos:drive:folder:") || urn.startsWith("fld_")) url.searchParams.set("folder", id(urn, "folder"));
  else url.searchParams.set("item", "urn:admetos:drive:file:" + id(urn, "file"));
  if (typeof reference !== "string" && reference.workspace) url.searchParams.set("workspace", reference.workspace);
  if (typeof reference !== "string" && "versionId" in reference && reference.tracking !== "latest") {
    if (!versionId.test(reference.versionId)) throw new TypeError("Invalid version id");
    url.searchParams.set("version", reference.versionId);
  }
  return url.toString();
}

// This browser entry also runs as a standalone ES module in products
// without a bundler. The picker server independently checks these limits.
export function validatePickerRules(input: PickConstraints) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(k => !["accept","maxBytes","maxTotalBytes","maxFiles","writable"].includes(k)) ||
      (input.writable !== undefined && typeof input.writable !== "boolean")) throw new TypeError("Invalid file rules");
  if (
    input.accept !== undefined &&
    (!Array.isArray(input.accept) ||
      !input.accept.length ||
      input.accept.length > 32 ||
      input.accept.some(
        (t) => typeof t !== "string" || t.length > 100 || !/^(?:\.[a-zA-Z0-9_-]{1,24}|[a-zA-Z0-9.+-]+\/(?:\*|[a-zA-Z0-9.+-]+))$/.test(t),
      ))
  )
    throw new TypeError("Invalid file types");
  for (const value of [input.maxBytes, input.maxTotalBytes])
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new TypeError("Invalid byte limit");
  if (input.maxFiles !== undefined && (!Number.isInteger(input.maxFiles) || input.maxFiles < 1 || input.maxFiles > 20)) throw new TypeError("Choose up to 20 files");
  return input;
}
export function matchesPicker(file: Pick<FileReference,"name"|"bytes"|"mediaType">, rules: PickConstraints) {
  const type = file.mediaType.split(";")[0]!.trim().toLowerCase();
  return (
    file.bytes <= (rules.maxBytes ?? Infinity) &&
    (!rules.accept ||
      rules.accept.some((value) => {
        const match = value.toLowerCase();
        return match.startsWith(".")
          ? file.name.toLowerCase().endsWith(match)
          : match.endsWith("/*")
            ? type.startsWith(match.slice(0, -1))
            : type === match;
      }))
  );
}
export interface PickerOptions {
  /** The OAuth application's manifest id and the signed-in Admetos workspace id. */
  app: string;
  workspace: string;
  /** reference uses the person's grant. copy targets a drive:app installation. */
  mode?: Exclude<FileRecipient["mode"], "folder">;
  /** Checked in the picker, on confirmation and on receipt. */
  rules?: PickConstraints;
  initialFolder?: string;
  query?: string;
  /** These IDs are suggestions. The user reviews every item before sending. */
  selected?: string[];
  webOrigin?: string;
  signal?: AbortSignal;
}

function validReference(value: unknown): value is FileReference {
  const f = value as FileReference | null;
  return (
    !!f &&
    typeof f.id === "string" &&
    fileId.test(f.id) &&
    f.urn === "urn:admetos:drive:file:" + f.id &&
    typeof f.versionId === "string" &&
    versionId.test(f.versionId) &&
    (f.tracking === undefined || f.tracking === "latest" || f.tracking === "keep") &&
    typeof f.name === "string" &&
    typeof f.mediaType === "string" &&
    Number.isSafeInteger(f.bytes) &&
    f.bytes >= 0
  );
}

/** Call from a click handler. A closed or cancelled picker resolves to null.
 * The opener checks the sending window, target origin and one-use request. */
export interface SelectionResult {
  files: FileReference[];
  failed: { id: string; error: string }[];
}
export async function pickFile(options: PickerOptions): Promise<FileReference | null> {
  return openPicker(options, "file") as Promise<FileReference | null>;
}
export async function pickFiles(options: PickerOptions): Promise<SelectionResult | null> {
  return openPicker(options, "files") as Promise<SelectionResult | null>;
}
export async function pickFolder(options: Omit<PickerOptions, "mode" | "selected">): Promise<FolderReference | null> {
  return openPicker(options, "folder") as Promise<FolderReference | null>;
}
type PickerResult = FileReference | SelectionResult | FolderReference | null;
async function openPicker(options: PickerOptions, kind: "file" | "folder" | "files"): Promise<PickerResult> {
  const { app, workspace, signal } = options;
  const mode = kind === "folder" ? "folder" : (options.mode ?? "reference");
  const rules = validatePickerRules({ ...options.rules, maxFiles: kind === "files" ? (options.rules?.maxFiles ?? 10) : 1 });
  signal?.throwIfAborted();
  const recipient = origin(window.location.origin);
  const webOrigin = origin(options.webOrigin ?? defaultApp);
  if (
    !/^[a-z][a-z0-9-]{1,39}$/.test(app) ||
    !/^org_[a-zA-Z0-9_-]{1,128}$/.test(workspace) ||
    !["copy", "reference", "folder", "grant"].includes(mode)
  )
    throw new TypeError("Invalid Files picker options");
  const request = crypto.randomUUID();
  const url = new URL("/files", webOrigin);
  url.search = new URLSearchParams({ pick: mode, app, workspace, request, origin: recipient }).toString();
  if (kind === "files") url.searchParams.set("multiple", "1");
  if (options.rules || kind !== "file" || mode === "grant") url.searchParams.set("rules", JSON.stringify(rules));
  if (options.initialFolder) url.searchParams.set("folder", id(options.initialFolder, "folder"));
  if (options.query?.trim()) url.searchParams.set("q", options.query.trim().slice(0, 200));
  if (options.selected?.length)
    url.searchParams.set(
      "suggest",
      options.selected
        .slice(0, rules.maxFiles)
        .map((value) => id(value, "file"))
        .join(","),
    );
  const popup = window.open(url.href, "_blank", "popup,width=1050,height=760");
  if (!popup) throw new Error("Allow pop-ups to choose a file");
  return new Promise((resolve, reject) => {
    let finished = false;
    const end = (file: PickerResult, error?: unknown) => {
      if (finished) return;
      finished = true;
      clearInterval(poll);
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      signal?.removeEventListener("abort", abort);
      if (!popup.closed) popup.close();
      if (error) reject(error);
      else resolve(file);
    };
    const receive = (e: MessageEvent) => {
      if (e.origin !== webOrigin || e.source !== popup) return;
      const data = e.data;
      if (
        data?.type !== "admetos.files.selection" ||
        data.request !== request ||
        data.app !== app ||
        data.workspace !== workspace ||
        data.mode !== mode
      )
        return;
      const valid = (value: unknown): value is FileReference => {
        if (!validReference(value) || (value.workspace && value.workspace !== workspace) || !matchesPicker(value, rules)) return false;
        const grant = value.grant;
        return mode === "grant"
          ? !!grant && grantId.test(grant.id) && ["read", "edit"].includes(grant.action) && Number.isFinite(Date.parse(grant.expiresAt))
          : grant === undefined;
      };
      if (data.canceled === true) return end(null);
      if (kind === "folder") {
        const f = data.folder;
        if (
          f &&
          typeof f.name === "string" &&
          folderId.test(f.id) &&
          f.urn === "urn:admetos:drive:folder:" + f.id &&
          f.workspace === workspace &&
          typeof f.writable === "boolean" &&
          (!rules.writable || f.writable)
        )
          end(f);
      } else if (kind === "files") {
        const { files, failed } = data;
        if (
          !Array.isArray(files) ||
          !Array.isArray(failed) ||
          !files.length ||
          files.length + failed.length > rules.maxFiles! ||
          !files.every(valid) ||
          new Set(files.map((f) => f.id)).size !== files.length ||
          !failed.every((f) => f && fileId.test(f.id) && typeof f.error === "string") ||
          files.reduce((n, f) => n + f.bytes, 0) > (rules.maxTotalBytes ?? Infinity)
        )
          return;
        end({ files, failed });
      } else if (data.file === null || (valid(data.file) && data.file.bytes <= (rules.maxTotalBytes ?? Infinity))) end(data.file);
    };
    const abort = () => end(null, signal?.reason ?? new DOMException("Cancelled", "AbortError"));
    const poll = setInterval(() => {
      if (popup.closed) end(null);
    }, 600);
    const timeout = setTimeout(() => end(null, new Error("The Files picker timed out")), 15 * 60 * 1000);
    signal?.addEventListener("abort", abort, { once: true });
    window.addEventListener("message", receive);
  });
}

export interface FilesClientOptions {
  /** A fresh access token for DRIVE_AUDIENCE. Never pass it to the picker. */
  accessToken: () => Promise<string>;
  apiOrigin?: string;
  fetch?: typeof fetch;
}
type Space = "workspace" | "private" | `team:${string}`;
export interface FolderInput {
  name: string;
  parent?: string | null;
  space?: Space;
}
export interface UploadInput {
  name: string;
  data: Blob;
  folder?: string;
  space?: DriveSpace;
  /** Replacing a picked version fails on a concurrent change. */
  replace?: Pick<FileReference, "id" | "versionId" | "grant">;
  signal?: AbortSignal;
  onProgress?: (sent: number, total: number) => void;
}
export interface FileMetadata {
  file: DriveFile;
  versions: { id: string; version: number; bytes: number; mediaType: string; createdAt: string }[];
  shares: DriveShare[];
}
export class FilesError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super("Files request failed (" + status + ", " + code + ")");
    this.name = "FilesError";
  }
}

/** Store one checkpoint per installation in the product's own transaction.
 * The generation advances even if a permissions-only poll has no new events. */
export interface FileCheckpoint {
  workspace: string;
  app: string;
  cursor: string;
  generation: number;
}
export type SelectionUpdate = { grant: string; kind: "removed" } | { grant: string; kind: "current"; versionId: string; expiresAt: string };
export interface SelectionPage {
  from: FileCheckpoint;
  next: FileCheckpoint;
  more: boolean;
  updates: SelectionUpdate[];
}
const validCursor = (value: string) =>
  typeof value === "string" && /^(0|[1-9][0-9]{0,15})$/.test(value) && Number.isSafeInteger(Number(value));
function validCheckpoint(point: FileCheckpoint) {
  return (
    /^[a-z][a-z0-9-]{1,39}$/.test(point.app) &&
    /^org_[a-zA-Z0-9_-]{1,128}$/.test(point.workspace) &&
    validCursor(point.cursor) &&
    Number.isSafeInteger(point.generation) &&
    point.generation >= 0
  );
}
export function startFileChanges(scope: Pick<FileCheckpoint, "workspace" | "app">): FileCheckpoint {
  const point = { workspace: scope.workspace, app: scope.app, cursor: "0", generation: 0 };
  if (!validCheckpoint(point)) throw new TypeError("Invalid Files change scope");
  return point;
}
/** Evaluate against the current stored checkpoint inside the same write
 * transaction as the updates. Discard an older or out-of-order delivery. */
export function canApplyFileChanges(stored: FileCheckpoint, page: SelectionPage) {
  const { from, next } = page;
  return (
    validCheckpoint(stored) &&
    validCheckpoint(next) &&
    stored.workspace === from.workspace &&
    stored.app === from.app &&
    stored.workspace === next.workspace &&
    stored.app === next.app &&
    stored.cursor === from.cursor &&
    stored.generation === from.generation &&
    next.generation === stored.generation + 1 &&
    Number(next.cursor) >= Number(stored.cursor)
  );
}

/** A scoped server-side client. The API resolves an app token to its own
 * attachment space. A person token resolves to that person's allowed items. */
export function filesClient(options: FilesClientOptions) {
  const base = origin(options.apiOrigin ?? defaultApi);
  const send = options.fetch ?? fetch;
  async function request(path: string, init: RequestInit = {}, uploadToken?: string) {
    const bearer = uploadToken ?? (await options.accessToken());
    if (!bearer) throw new FilesError(401, "unauthenticated");
    const headers = new Headers(init.headers);
    headers.set("authorization", "Bearer " + bearer);
    const r = await send(base + "/v1/" + path, { ...init, headers, redirect: "error", credentials: "omit" });
    if (!r.ok) {
      const body = (await r.json().catch(() => null)) as { error?: string } | null;
      throw new FilesError(r.status, typeof body?.error === "string" ? body.error : "unavailable");
    }
    return r;
  }
  const json = async <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> =>
    (
      await request(
        path,
        body === undefined
          ? { signal }
          : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal },
      )
    ).json() as Promise<T>;
  return {
    list(input: { folder?: string; space?: Space; trash?: boolean; cursor?: string } = {}): Promise<DriveListing> {
      const params = new URLSearchParams();
      if (input.folder !== undefined) params.set("folder", id(input.folder, "folder"));
      if (input.space) params.set("space", input.space);
      if (input.trash) params.set("trash", "1");
      if (input.cursor) params.set("cursor", input.cursor);
      return json("files?" + params);
    },
    search(q: string, cursor?: string): Promise<DriveListing> {
      return json("files?" + new URLSearchParams({ q, ...(cursor ? { cursor } : {}) }));
    },
    createFolder(input: FolderInput): Promise<DriveFolder> {
      return json("folders", { ...input, parent: input.parent == null ? null : id(input.parent, "folder") });
    },
    /** Resolve one already-approved attachment. The ticket itself is not a
     * credential. Pass the person from the signed-in product session. */
    receivedCopy(input: import("@admetos/contracts").FileCopyRequest): Promise<import("@admetos/contracts").ReceivedFileCopy> {
      return json("received-files", input);
    },
    selection(grant: string): Promise<GrantedFile> {
      return json(grantPath(grant));
    },
    /** Resolve an Open with launch against the product's signed-in person
     * and its registered action. Take only the grant from the browser.
     * Keep identity, page URL, action and access mode server-side. */
    openAction(grant: string, input: import("@admetos/contracts").OpenFileAction): Promise<GrantedFile> {
      return json(grantPath(grant) + "/open", input);
    },
    /** Per-installation fields live only as long as this selection. */
    selectionProperties(grant: string): Promise<import("@admetos/contracts").SelectionProperties> {
      return json(grantPath(grant) + "/properties");
    },
    setSelectionProperties(
      grant: string,
      input: import("@admetos/contracts").SetSelectionProperties,
    ): Promise<import("@admetos/contracts").SelectionProperties> {
      return json(grantPath(grant) + "/properties", input);
    },
    findSelectionProperties(input: import("@admetos/contracts").FindSelectionProperties): Promise<string[]> {
      return json("selections/properties/search", input);
    },
    changes(cursor = "0"): Promise<FileChanges> {
      if (!validCursor(cursor)) throw new TypeError("Invalid cursor");
      return json("selections?cursor=" + cursor);
    },
    /** Resolve distinct grants against live authority. Include a rotating
     * set of known IDs to find permission changes without a file edit.
     * The result is an invalidation hint. Always reauthorize actual reads. */
    async refreshSelections(after: FileCheckpoint, recheck: readonly string[] = []): Promise<SelectionPage> {
      if (!validCheckpoint(after) || !Number.isSafeInteger(after.generation + 1)) throw new TypeError("Invalid Files checkpoint");
      if (!Array.isArray(recheck) || recheck.length > 16 || recheck.some((g) => typeof g !== "string" || !grantId.test(g)))
        throw new TypeError("Recheck up to 16 app selections");
      const from: FileCheckpoint = { workspace: after.workspace, app: after.app, cursor: after.cursor, generation: after.generation };
      const grants = new Set<string>(recheck);
      const feed = await json<FileChanges>("selections?cursor=" + from.cursor);
      if (feed.workspace !== from.workspace || feed.app !== from.app) throw new FilesError(409, "scope_changed");
      if (
        !validCursor(feed.cursor) ||
        Number(feed.cursor) < Number(from.cursor) ||
        typeof feed.more !== "boolean" ||
        (feed.more && feed.cursor === from.cursor) ||
        !Array.isArray(feed.changes) ||
        feed.changes.length > 100
      )
        throw new FilesError(502, "invalid_change_page");
      let last = Number(from.cursor);
      for (const event of feed.changes) {
        if (
          !validCursor(event.id) ||
          Number(event.id) <= last ||
          Number(event.id) > Number(feed.cursor) ||
          !grantId.test(event.grant) ||
          !["selected", "changed", "removed"].includes(event.kind)
        )
          throw new FilesError(502, "invalid_change_event");
        last = Number(event.id);
        grants.add(event.grant);
      }
      const updates: SelectionUpdate[] = [];
      // Resolve again even for a removal. A trashed file might already
      // have been restored by the time this page reaches the product.
      for (const grant of grants) {
        try {
          const record = await json<GrantedFile>(grantPath(grant));
          if (
            record.app !== from.app ||
            !validReference(record.file) ||
            record.file.workspace !== from.workspace ||
            record.grant?.id !== grant ||
            record.file.grant?.id !== grant ||
            !Number.isFinite(Date.parse(record.grant.expiresAt))
          )
            throw new FilesError(502, "invalid_selection");
          updates.push({ grant, kind: "current", versionId: record.file.versionId, expiresAt: record.grant.expiresAt });
        } catch (e) {
          if (!(e instanceof FilesError && e.status === 404 && e.code === "not_found")) throw e;
          updates.push({ grant, kind: "removed" });
        }
      }
      return { from, next: { ...from, cursor: feed.cursor, generation: from.generation + 1 }, more: feed.more, updates };
    },
    metadata(file: string): Promise<FileMetadata> {
      return json("files/" + id(file, "file"));
    },
    usage(): Promise<DriveUsage> {
      return json("usage");
    },
    /** The original bytes as a stream. When passed a selection, pin that version. */
    read(
      file: string | Pick<FileReference, "id" | "versionId" | "tracking" | "grant">,
      opts: { range?: string; signal?: AbortSignal } = {},
    ) {
      const key = id(typeof file === "string" ? file : file.id, "file");
      if (typeof file !== "string" && !versionId.test(file.versionId)) throw new TypeError("Invalid version id");
      const query = typeof file === "string" || file.tracking === "latest" ? "" : "?version=" + file.versionId;
      const path = typeof file !== "string" && file.grant ? grantPath(file.grant.id) : "files/" + key;
      return request(path + "/content" + query, { signal: opts.signal, headers: opts.range ? { range: opts.range } : {} });
    },
    async upload(input: UploadInput): Promise<DriveFile> {
      const { name, folder, space, replace, data, signal, onProgress } = input;
      signal?.throwIfAborted();
      if (replace && !versionId.test(replace.versionId)) throw new TypeError("Invalid base version id");
      if (replace?.grant && (replace.grant.action !== "edit" || folder !== undefined || space !== undefined))
        throw new TypeError("An editable selection saves only to its original");
      const ticket = await json<DriveUploadTicket>(
        replace?.grant ? grantPath(replace.grant.id) + "/uploads" : "uploads",
        replace?.grant
          ? { version: replace.versionId, bytes: data.size, mediaType: data.type || undefined }
          : {
              name,
              bytes: data.size,
              mediaType: data.type || undefined,
              space,
              folder: folder === undefined ? undefined : id(folder, "folder"),
              ...(replace ? { replace: id(replace.id, "file"), baseVersionId: replace.versionId } : {}),
            },
        signal,
      );
      // Parts can only go to our configured API origin, even if a ticket
      // crosses environments. The OAuth credential is never used for parts.
      if (
        !/^upl_[a-zA-Z0-9]{16,40}$/.test(ticket.uploadId) ||
        !ticket.token ||
        !Number.isSafeInteger(ticket.partBytes) ||
        ticket.partBytes < 1 ||
        ticket.parts !== Math.max(1, Math.ceil(data.size / ticket.partBytes))
      )
        throw new FilesError(502, "invalid_ticket");
      const path = "uploads/" + ticket.uploadId;
      let completing = false;
      try {
        for (let part = 1; part <= ticket.parts; part++) {
          signal?.throwIfAborted();
          const end = Math.min(data.size, part * ticket.partBytes);
          const chunk = data.slice((part - 1) * ticket.partBytes, end);
          const result = await request(path + "/parts/" + part, { method: "PUT", body: chunk, signal }, ticket.token);
          await result.body?.cancel();
          onProgress?.(end, data.size);
        }
        signal?.throwIfAborted();
        completing = true;
        const r = await request(path + "/complete", { method: "POST", signal }, ticket.token);
        const file = (await r.json()) as DriveFile;
        if (file.scan === "blocked") throw new FilesError(451, "blocked");
        return file;
      } catch (error) {
        if (!completing)
          await request(path, { method: "DELETE" }, ticket.token)
            .then((r) => r.body?.cancel())
            .catch(() => undefined);
        throw error;
      }
    },
  };
}

/** Browser actions initiated by a registered drive:app installation. File
 * contents, recipients and person identifiers only cross the authenticated
 * windows, never the URL. Neither action issues a grant to the calling app. */
export interface FilesActionOptions {
 app:string;
 workspace:string;
 person:string;
 webOrigin?:string;
 signal?:AbortSignal;
}
export interface CreateInFilesOptions extends FilesActionOptions{
 /** A registered fileActions.create id. */
 action:string;
 file:File;
 /** Set only for a template opened by Files or a derivative of a pinned tool selection.
  * Response IDs are non-secret resource identifiers, never access tokens. */
 material?:import("@admetos/contracts").FileProductInput;
}
export interface ShareInFilesOptions extends FilesActionOptions{
 fileId:string;
 /** Suggestions only. The person can remove or change every recipient. */
 recipients?:import("@admetos/contracts").ProductRecipient[];
}
export type FilesShareResult="granted"|"unchanged"|"canceled";
export async function createInFiles(options:CreateInFilesOptions):Promise<FileReference|null>{
 if(!/^[a-z][a-z0-9-]{1,39}$/.test(options.action)||!(options.file instanceof File)||options.file.size>5*1024**3)
  throw new TypeError("Supply a supported file and declared creation action");
 const m=options.material;
 if(m&&!(m.kind==="template"?/^tpl_[a-zA-Z0-9]{24}$/.test(m.ticket)&&(m.responseId===undefined||/^[a-zA-Z0-9_-]{1,96}$/.test(m.responseId)):
   m.kind==="derivative"&&/^fga_[a-z0-9]{32}$/.test(m.grant)&&/^ver_[a-zA-Z0-9]{16,40}$/.test(m.version)))
   throw new TypeError("Invalid Files template or derivative");
 return productWindow(options,{product:"create",action:options.action},{file:options.file,...(m?{material:m}:{})}) as Promise<FileReference|null>;
}
export async function shareInFiles(options:ShareInFilesOptions):Promise<FilesShareResult>{
 const recipients=options.recipients??[];
 if(!Array.isArray(recipients)||recipients.length>8||recipients.some(r=>!r||typeof r.userId!=="string"||!r.userId||r.userId.length>100||
   !["viewer","commenter","editor"].includes(r.role))||new Set(recipients.map(r=>r.userId)).size!==recipients.length)
   throw new TypeError("Choose up to eight distinct workspace members");
 return productWindow(options,{product:"share"},{id:id(options.fileId,"file"),recipients:recipients.map(({userId,role})=>({userId,role}))}) as Promise<FilesShareResult>;
}

function productWindow(options:FilesActionOptions,mode:{product:"create";action:string}|{product:"share"},data:Record<string,unknown>){
 const {signal,app,workspace,person}=options;
 if(!/^[a-z][a-z0-9-]{1,39}$/.test(app)||!/^org_[a-zA-Z0-9_-]{1,96}$/.test(workspace)||typeof person!=="string"||!person||person.length>100)
  throw new TypeError("Use the registered app and current workspace and person");
 signal?.throwIfAborted();
 const request=crypto.randomUUID();
 const site=origin(options.webOrigin??defaultApp);
 const params={...mode,app,workspace,request};
 const url=new URL("/files",site);
 url.search=new URLSearchParams({...params,origin:origin(window.location.origin)}).toString();
 const popup=window.open(url.href,"_blank","popup,width=920,height=800");
 if(!popup)throw new Error("Allow pop-ups to review this Files action");
 type Result=FilesShareResult|FileReference|null;
 return new Promise<Result>((resolve,reject)=>{
  let sent=false,finished=false;
  const cancel=mode.product==="create"?null:"canceled";
  function done(result:Result,error?:unknown){
   if(finished)return;
   finished=true;
   clearInterval(poll);
   clearTimeout(timeout);
   window.removeEventListener("message",receive);
   signal?.removeEventListener("abort",abort);
   if(!popup!.closed)popup!.close();
   if(error)reject(error);
   else resolve(result);
  }
  function receive(e:MessageEvent){
   if(e.origin!==site||e.source!==popup||!e.data||Object.entries(params).some(([key,val])=>e.data[key]!==val))return;
   const answer=e.data;
   if(answer.type==="admetos.files.ready"&&!sent){
    sent=true;
    try{popup!.postMessage({...params,type:"admetos.files.offer",person,...data},site);}
    catch(e){done(cancel,e);}
    return;
   }
   if(!sent||answer.type!=="admetos.files.result")return;
   if(answer.status==="canceled")return done(cancel);
   if(mode.product==="share"){
     if(answer.status==="granted"||answer.status==="unchanged")done(answer.status);
     return;
   }
   const file=answer.file;
   if(answer.status==="saved"&&validReference(file)&&!file.grant&&file.workspace===workspace&&file.tracking==="latest"&&
      data.file instanceof File&&file.bytes===data.file.size){
    const {id,urn,name,bytes,mediaType,tracking,versionId}=file;
    done({id,urn,name,bytes,mediaType,tracking,versionId,workspace});
   }
  }
  const abort=()=>done(cancel,signal?.reason??new DOMException("Files action canceled","AbortError"));
  const poll=setInterval(()=>{if(popup.closed)done(cancel)},400);
  const timeout=setTimeout(()=>done(cancel,new Error("Files action timed out. Check Files before retrying.")),30*60000);
  window.addEventListener("message",receive);
  signal?.addEventListener("abort",abort,{once:true});
 });
}

/** A consent screen to pin an installed app's record in the person's own
 * library. The app must already publish an audience-aware card to Events. */
export function filesReferenceUrl(urn:string,workspace:string,webOrigin=defaultApp){
 if(!/^urn:admetos:[a-z][a-z0-9-]{1,39}:[a-z][a-z0-9_]{0,39}:[A-Za-z0-9._~-]{1,128}$/.test(urn)||
  urn.startsWith("urn:admetos:drive:")||!/^org_[a-zA-Z0-9_-]{1,100}$/.test(workspace))throw new TypeError("Supply an Admetos record URN and workspace");
 const url=new URL("/files",origin(webOrigin));
 url.search=new URLSearchParams({reference:urn,workspace}).toString();
 return url.href;
}

/** Remove the identifier from the fragment. Use openAction on the
 * product server to verify the person, workspace and registered action.
 * The identifier is never a bearer credential. */
export function takeFileAction():string|null{
 const url=new URL(window.location.href);
 const match=/^#admetosFile=(fga_[a-z0-9]{32})$/.exec(url.hash);
 if(!match)return null;
 url.hash="";
 window.history.replaceState(window.history.state,"",url.href);
 return match[1]!;
}

/** Read a two-hour, single-use suggestion for a template or form. Strip it
 * before loading analytics or navigating. The app receives no file access or
 * identifying information about the destination. */
export function takeFileTemplate():{action:string;ticket:string}|null{
 const url=new URL(window.location.href);
 const match=/^#admetosTemplate=([a-z][a-z0-9-]{1,39})\.(tpl_[A-Za-z0-9]{24})$/.exec(url.hash);
 if(!match)return null;
 url.hash="";
 window.history.replaceState(window.history.state,"",url.href);
 return {action:match[1]!,ticket:match[2]!};
}

export { launcherName, portableDeviceName, privateDeviceName } from "./file-device-names.js";
