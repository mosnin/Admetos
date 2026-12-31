import type { DriveSpace, DriveFile, DriveUploadTicket, FileReference } from "@admetos/contracts";
import { fileId, grantPath, id, validReference, versionId } from "./references.js";
import { FilesError, type FilesTransport, type Transfer } from "./transport.js";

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

export async function upload({ transfer, json }: FilesTransport, input: UploadInput): Promise<DriveFile> {
  const { name, folder, space, replace, data, signal, onProgress } = input;
  signal?.throwIfAborted();
  if (replace && (typeof replace.versionId !== "string" || !versionId.test(replace.versionId)))
    throw new TypeError("Invalid base version id");
  const original = replace ? id(replace.id, "file") : undefined;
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
          ...(replace ? { replace: original, baseVersionId: replace.versionId } : {}),
        },
    signal,
  );
  const target = transfer(ticket);
  if (
    !Number.isSafeInteger(ticket.partBytes) ||
    ticket.partBytes < 1 ||
    ticket.parts !== Math.max(1, Math.ceil(data.size / ticket.partBytes))
  )
    throw new FilesError(502, "invalid_ticket");
  try {
    for (let part = 1; part <= ticket.parts; part++) {
      signal?.throwIfAborted();
      const end = Math.min(data.size, part * ticket.partBytes);
      const chunk = data.slice((part - 1) * ticket.partBytes, end);
      const result = await target.part(part, chunk, signal);
      await result.body?.cancel();
      onProgress?.(end, data.size);
    }
    signal?.throwIfAborted();
  } catch (error) {
    await target
      .cancel()
      .then((r) => r.body?.cancel())
      .catch(() => undefined);
    throw error;
  }
  // From this point the Worker may already have published a version.
  // A failed response can never trigger cancellation or a second start.
  return complete(target, { parts: ticket.parts, bytes: data.size, original }, signal);
}

type Receipt = { fileId: string; versionId: string };

async function complete(
  target: Transfer,
  expected: { parts: number; bytes: number; original?: string },
  signal?: AbortSignal,
): Promise<DriveFile> {
  async function read(receipt?: Receipt) {
    const response = await target.complete(signal);
    const file = (await response.json()) as DriveFile;
    if (file?.scan === "blocked") throw new FilesError(451, "blocked");
    if (
      !validReference(file) ||
      file.bytes !== expected.bytes ||
      (expected.original && file.id !== expected.original) ||
      (receipt && (file.id !== receipt.fileId || file.versionId !== receipt.versionId))
    )
      throw new FilesError(502, "invalid_receipt");
    return file;
  }
  try {
    return await read();
  } catch (error) {
    // Only an ambiguous result can be recovered. Respect explicit refusals
    // (including inspection holds), cancellation and changed permissions.
    if (signal?.aborted || (error instanceof FilesError && (error.status < 500 || error.code !== "unavailable"))) throw error;
    const response = await target.status(signal);
    const receipt = (await response.json()) as Partial<Receipt> & { status?: string; parts?: number };
    if (receipt?.status !== "completed") throw error;
    const { fileId: file, versionId: version } = receipt;
    if (
      receipt.parts !== expected.parts ||
      typeof file !== "string" ||
      !fileId.test(file) ||
      typeof version !== "string" ||
      !versionId.test(version) ||
      (expected.original && file !== expected.original)
    )
      throw new FilesError(502, "invalid_receipt");
    // Completion on an already published version rechecks authority and
    // returns metadata only while it is current. Never repeat this probe.
    signal?.throwIfAborted();
    return read({ fileId: file, versionId: version });
  }
}
