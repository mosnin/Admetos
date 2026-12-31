import type {
  DriveFile,
  DriveFolder,
  DriveListing,
  DriveShare,
  DriveUsage,
  FileChanges,
  FileReference,
  GrantedFile,
} from "@admetos/contracts";
import { grantPath, id, versionId } from "./references.js";
import { filesTransport, type FilesClientOptions } from "./transport.js";
import { refreshSelections, validCursor, type FileCheckpoint, type SelectionPage } from "./changes.js";
import { upload, type UploadInput } from "./uploads.js";

type Space = "workspace" | "private" | `team:${string}`;
export interface FolderInput {
  name: string;
  parent?: string | null;
  space?: Space;
}

export interface FileMetadata {
  file: DriveFile;
  versions: { id: string; version: number; bytes: number; mediaType: string; createdAt: string }[];
  shares: DriveShare[];
}

/** A scoped server-side client. The API resolves an app token to its own
 * attachment space. A person token resolves to that person's allowed items. */
export function filesClient(options: FilesClientOptions) {
  const transport = filesTransport(options);
  const { json, request } = transport;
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
      return refreshSelections(json, after, recheck);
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
      return upload(transport, input);
    },
  };
}
