/** Files in another Admetos product. The picker runs in a browser at the
 * registered product origin. Keep the API client and its grants server-side. */
import type {
  DriveFile,
  DriveFolder,
  DriveListing,
  DriveShare,
  DriveSpace,
  DriveUploadTicket,
  DriveUsage,
  FileRecipient,
  FileReference,
} from "@admetos/contracts";

export type { FileReference } from "@admetos/contracts";
const defaultApp = "https://app.admetos.org";
const defaultApi = "https://drive.admetos.org";
const fileId = /^fil_[a-zA-Z0-9]{16,40}$/;
const folderId = /^fld_[a-zA-Z0-9]{16,40}$/;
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
export function filesUrl(reference: string | Pick<FileReference,"urn"|"versionId"|"tracking">, webOrigin = defaultApp): string {
  const urn=typeof reference==="string"?reference:reference.urn;
  const url = new URL("/files", origin(webOrigin));
  if (urn.startsWith("urn:admetos:drive:folder:") || urn.startsWith("fld_")) url.searchParams.set("folder", id(urn, "folder"));
  else url.searchParams.set("item", "urn:admetos:drive:file:" + id(urn, "file"));
  if (typeof reference!=="string" && reference.tracking!=="latest") {
    if (!versionId.test(reference.versionId)) throw new TypeError("Invalid version id");
    url.searchParams.set("version",reference.versionId);
  }
  return url.toString();
}

export interface PickerOptions {
  /** The OAuth application's manifest id and the signed-in Admetos workspace id. */
  app: string;
  workspace: string;
  /** reference uses the person's grant. copy targets a drive:app installation. */
  mode?: FileRecipient["mode"];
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
    versionId.test(f.versionId) && (f.tracking===undefined || f.tracking==="latest" || f.tracking==="keep") &&
    typeof f.name === "string" &&
    typeof f.mediaType === "string" &&
    Number.isSafeInteger(f.bytes) &&
    f.bytes >= 0
  );
}

/** Call from a click handler. A closed or cancelled picker resolves to null.
 * The opener checks the sending window, target origin and one-use request. */
export async function pickFile(options: PickerOptions): Promise<FileReference | null> {
  const { app, workspace, mode = "reference", signal } = options;
  signal?.throwIfAborted();
  const recipient = origin(window.location.origin);
  const webOrigin = origin(options.webOrigin ?? defaultApp);
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(app) || !workspace || (mode !== "copy" && mode !== "reference"))
    throw new TypeError("Invalid Files picker options");
  const request = crypto.randomUUID();
  const url = new URL("/files", webOrigin);
  url.search = new URLSearchParams({ pick: mode, app, workspace, request, origin: recipient }).toString();
  const popup = window.open(url.href, "_blank", "popup,width=1050,height=760");
  if (!popup) throw new Error("Allow pop-ups to choose a file");
  return new Promise((resolve, reject) => {
    let finished = false;
    const end = (file: FileReference | null, error?: unknown) => {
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
      if (data.file === null || validReference(data.file)) end(data.file);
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
  replace?: Pick<FileReference, "id" | "versionId">;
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
        body === undefined ? { signal } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal },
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
    metadata(file: string): Promise<FileMetadata> {
      return json("files/" + id(file, "file"));
    },
    usage(): Promise<DriveUsage> {
      return json("usage");
    },
    /** The original bytes as a stream. When passed a selection, pin that version. */
    read(file: string | Pick<FileReference, "id" | "versionId" | "tracking">, opts: { range?: string; signal?: AbortSignal } = {}) {
      const key = id(typeof file === "string" ? file : file.id, "file");
      if (typeof file !== "string" && !versionId.test(file.versionId)) throw new TypeError("Invalid version id");
      const query = typeof file === "string" || file.tracking === "latest" ? "" : "?version=" + file.versionId;
      return request("files/" + key + "/content" + query, { signal: opts.signal, headers: opts.range ? { range: opts.range } : {} });
    },
    async upload(input: UploadInput): Promise<DriveFile> {
      const { name, folder, space, replace, data, signal, onProgress } = input;
      signal?.throwIfAborted();
      if (replace && !versionId.test(replace.versionId)) throw new TypeError("Invalid base version id");
      const ticket = await json<DriveUploadTicket>(
        "uploads",
        {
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
