// One file into Drive through the client port: begin, send each 8 MiB part (three at a time, each retried
// when the network or Drive blinks), then finish. A part sent again replaces itself, so a failed upload
// resumes from its handle by asking which parts Drive already holds and sending only the rest; one Drive
// finished already (its answer lost) is finished again, which answers the same file.
import type { AdmetosClient } from "../client/port";
import { ClientError } from "../client/port";
import type { DriveItem, DriveSpaceChoice } from "../client/types";

export interface UploadTarget {
  folder: string | null;
  space?: DriveSpaceChoice;
  /** A new version of this file rather than a new file. */
  replace?: string;
}

export interface UploadOptions {
  /** Bytes Drive holds so far, after each part lands. */
  onProgress?: (sent: number) => void;
  /** The handle once Drive has begun the upload, so a failed one can resume. */
  onHandle?: (handle: string) => void;
  /** Resume this upload rather than begin another. */
  handle?: string;
  signal?: AbortSignal;
  /** Waits between retries; tests pass one that does not. */
  sleep?: (ms: number) => Promise<void>;
}

const PARALLEL = 3;
const TRIES = 4;
const RETRYABLE = new Set(["offline", "unavailable"]);
const stopped = () => new DOMException("The upload was cancelled.", "AbortError");
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function retried<T>(work: () => Promise<T>, signal: AbortSignal | undefined, sleep: (ms: number) => Promise<void>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if (signal?.aborted) throw stopped();
    try {
      return await work();
    } catch (e) {
      if (!(e instanceof ClientError) || !RETRYABLE.has(e.code) || attempt >= TRIES) throw e;
      await sleep(500 * 2 ** (attempt - 1));
    }
  }
}

export async function uploadFile(client: AdmetosClient, file: Blob & { name: string }, target: UploadTarget, opts: UploadOptions = {}): Promise<DriveItem> {
  const sleep = opts.sleep ?? pause;
  const ticket = opts.handle
    ? null
    : await client.driveStartUpload({ name: file.name, bytes: file.size, ...(file.type ? { mediaType: file.type } : {}), folder: target.folder, ...(target.space ? { space: target.space } : {}), ...(target.replace ? { replace: target.replace } : {}) });
  const handle = opts.handle ?? ticket!.handle;
  // Cancelled while Drive was beginning it: nobody holds this handle to give it up, so give it up here and
  // free the space it reserved now, not when it expires. Best effort.
  if (ticket && opts.signal?.aborted) {
    await client.driveAbortUpload(handle).catch(() => undefined);
    throw stopped();
  }
  opts.onHandle?.(handle);
  const partBytes = ticket?.partBytes ?? 8 * 1024 * 1024;
  const parts = ticket?.parts ?? Math.max(1, Math.ceil(file.size / partBytes));
  const status = opts.handle ? await retried(() => client.driveUploadStatus(handle), opts.signal, sleep) : null;
  // Finished already, its answer lost on the way back: finishing again answers the same file, nothing resent.
  if (status?.state === "completed") {
    opts.onProgress?.(file.size);
    return retried(() => client.driveFinishUpload(handle), opts.signal, sleep);
  }
  const held = new Set(status?.received ?? []);
  const size = (n: number) => Math.min(partBytes, file.size - (n - 1) * partBytes);
  let sent = [...held].reduce((s, n) => s + Math.max(0, size(n)), 0);
  opts.onProgress?.(sent);
  const queue = Array.from({ length: parts }, (_, i) => i + 1).filter((n) => !held.has(n));
  const worker = async () => {
    for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
      const part = n;
      await retried(() => client.driveSendPart(handle, part, file.slice((part - 1) * partBytes, part * partBytes)), opts.signal, sleep);
      sent += size(part);
      opts.onProgress?.(sent);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
  if (opts.signal?.aborted) throw stopped();
  return retried(() => client.driveFinishUpload(handle), opts.signal, sleep);
}
