import type { FilesTransfer } from "@admetos/contracts";

export type RecoveryMatch = {
  transfer: FilesTransfer;
  file?: File;
  skip?: string;
};

/** Matching is local. A relative path helps a person identify the file,
 * but isn't proof of a cloud destination or part of the upload request.
 * Don't guess when two sources or reservations have the same name and size.
 */
export function matchTransfers(items: FilesTransfer[], files: ArrayLike<File>) {
  const key = (name: string, bytes: number) => bytes + "/" + name.trim();
  const targets = new Map<string, FilesTransfer[]>();
  const sources = new Map<string, File[]>();
  for (const t of items) {
    if (t.inspection) continue;
    const k = key(t.name, t.bytes);
    const prior = targets.get(k) ?? [];
    prior.push(t);
    targets.set(k, prior);
  }
  let ignored = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i]!;
    const k = key(f.name, f.size);
    if (!targets.has(k)) {
      ignored++;
      continue;
    }
    // Retain only enough entries to detect ambiguity, even when a large
    // tree contains thousands of equally sized files with the same name.
    const prior = sources.get(k) ?? [];
    if (prior.length < 2) prior.push(f);
    sources.set(k, prior);
  }
  const rows: RecoveryMatch[] = [];
  for (const transfer of items) {
    if (transfer.inspection) continue;
    const k = key(transfer.name, transfer.bytes);
    const matches = sources.get(k);
    const skip =
      !transfer.destination || !transfer.review
        ? "Destination unavailable"
        : transfer.busy
          ? "Still uploading"
          : !matches
            ? "No local file with this name and size"
            : matches.length > 1 || targets.get(k)!.length > 1
              ? "Multiple matches. Use Choose original to resume this one."
              : undefined;
    rows.push(skip ? { transfer, skip } : { transfer, file: matches![0] });
  }
  return { rows, ignored };
}

export function recoverySummary(matches: RecoveryMatch[]) {
  const remaining = matches.reduce((n, row) => n + Math.max(0, row.transfer.bytes - row.transfer.receivedBytes), 0);
  const received = matches.reduce((n, row) => n + row.transfer.receivedBytes, 0);
  return { remaining, received, total: remaining + received };
}
