import type { DriveSpace, DriveFile, DriveUploadTicket, FileReference } from "@admetos/contracts";
import { grantPath, id, versionId } from "./references.js";
import { FilesError, type FilesTransport } from "./transport.js";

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

export async function upload({ request, json }: FilesTransport, input: UploadInput): Promise<DriveFile> {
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
}
