import type { FilesTransfer } from "@admetos/contracts";

async function digest(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** One part in memory. Match the stored list in upload order even when an
 * interrupted upload acknowledged later parts before the first part. */
export async function transferProof(transfer: FilesTransfer, file: File, progress: (done: number) => void, signal: AbortSignal) {
  if (file.size !== transfer.bytes || file.name.trim() !== transfer.name) throw new Error("File does not match");
  const list: string[] = [];
  let done = 0;
  for (const n of transfer.received) {
    signal.throwIfAborted();
    const data = await file.slice((n - 1) * transfer.partBytes, n * transfer.partBytes).arrayBuffer();
    list.push(n + "=" + (await digest(data)));
    done += data.byteLength;
    progress(done);
  }
  signal.throwIfAborted();
  return digest(new TextEncoder().encode(list.join(",")).buffer);
}
