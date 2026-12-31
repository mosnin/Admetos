// One file into Drive through the client port: begin, send each 8 MiB part (up to three at a time, each retried
// when the network or Drive blinks), then finish. A part sent again replaces itself, so a failed upload
// resumes from its handle by asking which parts Drive already holds and sending only the rest; one Drive
// finished already (its answer lost) is finished again, which answers the same file.
import type { AdmetosClient, FilesActor } from "../client/port";
import { ClientError } from "../client/port";
import type { DriveItem, DriveRequestReceipt, DriveSpaceChoice } from "../client/types";

export interface UploadTarget {
  /** In-memory picker intent. Never forwarded as a local path or handle. */
  recoverRoot?: string;
  slots?: import("./folder-transfer").TreeSlots;
  drop?: import("@admetos/contracts").DropApproval;
  sync?: import("@admetos/contracts").SyncUpload;
  product?: import("@admetos/contracts").FileCreationApproval;
  /** Prevent a queued write if another tab has switched the session. */
  actor?: FilesActor;
  folder: string | null;
  space?: DriveSpaceChoice;
  /** A new version of this file rather than a new file. */
  replace?: string;
  baseVersionId?: string;
  /** A reviewed local check-in is valid only within this check-out. */
  checkoutToken?: string;
}

export interface UploadOptions {
  /** A single queue entry can repeat its start if the first reply is lost. */
  startIntent?: string;
  /** Only retain a late ticket while a paused job still belongs to this shell. */
  retainPaused?: () => boolean;
  onExpiry?: (expires: string) => void;
  /** Bytes Drive holds so far, after each part lands. */
  onProgress?: (sent: number) => void;
  /** Separate network estimates from bytes safe to resume. */
  onSending?: (confirmed: number, inFlight: number) => void;
  /** The handle once Drive has begun the upload, so a failed one can resume. */
  onHandle?: (handle: string) => void;
  /** Resume this upload rather than begin another. */
  handle?: string;
  signal?: AbortSignal;
  /** Waits between retries; tests pass one that does not. */
  sleep?: (ms: number) => Promise<void>;
}

const PARALLEL = 3;
const PART_BYTES = 8 * 1024 ** 2;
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

/**
 * One resumable upload, whoever it is for: Drive's own (the signed-in person) or a file request's (anyone
 * holding its link). Both speak the same protocol and differ only in where each call goes and what finishing answers.
 */
interface Transfer<T> {
  start(): Promise<{ handle: string; parts: number; partBytes: number; expiresAt?: string }>;
  part(handle: string, n: number, bytes: Blob, progress?: (loaded: number) => void): Promise<void>;
  status(handle: string): Promise<{ state: "open" | "completed"; received: number[]; expiresAt?: string }>;
  finish(handle: string): Promise<T>;
  abort(handle: string): Promise<void>;
}

/** A reviewed multipart source that must be read in order, e.g. one
 * compressed archive member. Resolve only after validating the full
 * stream, including any trailing checksum. Wait for each write. */
export interface SequentialUpload {
  name: string;
  type: string;
  size: number;
  streamParts: (partBytes: number, write: (part: Blob) => Promise<void>) => Promise<void>;
}

export async function uploadFile(
  client: AdmetosClient,
  file: (Blob & { name: string }) | SequentialUpload,
  target: UploadTarget,
  opts: UploadOptions = {},
): Promise<DriveItem> {
  return send(
    {
      start: () =>
        client.driveStartUpload({
          ...(opts.startIntent ? { startIntent: opts.startIntent } : {}),
          ...(target.drop ? { drop: target.drop } : {}),
          ...(target.sync ? { sync: target.sync } : {}),
          ...(target.product ? { product: target.product } : {}),
          ...(target.actor ? { actor: target.actor } : {}),
          name: file.name,
          bytes: file.size,
          ...(file.type ? { mediaType: file.type } : {}),
          folder: target.folder,
          ...(target.space ? { space: target.space } : {}),
          ...(target.replace ? { replace: target.replace } : {}),
          ...(target.baseVersionId ? { baseVersionId: target.baseVersionId } : {}),
          ...(target.checkoutToken ? { checkoutToken: target.checkoutToken } : {}),
        }),
      part: (h, n, b, progress) => (progress ? client.driveSendPart(h, n, b, progress) : client.driveSendPart(h, n, b)),
      status: (h) => client.driveUploadStatus(h),
      finish: (h) => client.driveFinishUpload(h),
      abort: (h) => client.driveAbortUpload(h),
    },
    file,
    opts,
  );
}

/** One file sent through a file request (ADR 0053 decision 18): always a new file, answered by a receipt only. */
export async function uploadToRequest(
  client: AdmetosClient,
  token: string,
  file: Blob & { name: string },
  opts: UploadOptions = {},
): Promise<DriveRequestReceipt> {
  return send(
    {
      start: () => client.requestStartUpload(token, { name: file.name, bytes: file.size, ...(file.type ? { mediaType: file.type } : {}) }),
      part: (h, n, b) => client.requestSendPart(token, h, n, b),
      status: (h) => client.requestUploadStatus(token, h),
      finish: (h) => client.requestFinishUpload(token, h),
      abort: (h) => client.requestAbortUpload(token, h),
    },
    file,
    opts,
  );
}

export class PrivateIdentityError extends ClientError {
  constructor() {
    super("blocked");
  }
}

async function send<T>(t: Transfer<T>, file: Blob | SequentialUpload, opts: UploadOptions): Promise<T> {
  if ("streamParts" in file && (!Number.isSafeInteger(file.size) || file.size <= PART_BYTES))
    throw new Error("A sequential source must be a multipart upload.");
  // Catch an accidental drag of the downloaded age-keygen identity, including
  // after a rename. The encrypted uploader uses its own ciphertext stream.
  if (
    !("streamParts" in file) &&
    file.size >= 70 &&
    file.size <= 8192 &&
    /^AGE-SECRET-KEY-(?:PQ-)?1[A-Z0-9]{50,100}\s*$/m.test(await file.text())
  )
    throw new PrivateIdentityError();
  const sleep = opts.sleep ?? pause;
  const ticket = opts.handle ? null : opts.startIntent ? await retried(() => t.start(), opts.signal, sleep) : await t.start();
  const handle = opts.handle ?? ticket!.handle;
  // Cancelled while Drive was beginning it: nobody holds this handle to give it up, so give it up here and
  // free the space it reserved now, not when it expires. Best effort.
  if (ticket && opts.signal?.aborted && !opts.retainPaused?.()) {
    await t.abort(handle).catch(() => undefined);
    throw stopped();
  }
  opts.onHandle?.(handle);
  if (ticket?.expiresAt) opts.onExpiry?.(ticket.expiresAt);
  const partBytes = ticket?.partBytes ?? PART_BYTES;
  const parts = ticket?.parts ?? Math.max(1, Math.ceil(file.size / partBytes));
  const status = opts.handle ? await retried(() => t.status(handle), opts.signal, sleep) : null;
  if (status?.expiresAt) opts.onExpiry?.(status.expiresAt);
  // Finished already, its answer lost on the way back: finishing again answers the same, nothing resent.
  if (status?.state === "completed") {
    opts.onSending?.(file.size, 0);
    opts.onProgress?.(file.size);
    return retried(() => t.finish(handle), opts.signal, sleep);
  }
  const held = new Set(status?.received ?? []);
  if (
    "streamParts" in file &&
    (partBytes !== PART_BYTES ||
      parts !== Math.ceil(file.size / PART_BYTES) ||
      [...held].some((n) => !Number.isInteger(n) || n < 1 || n > parts))
  )
    throw new Error("The upload details do not match the reviewed file.");
  const size = (n: number) => Math.min(partBytes, file.size - (n - 1) * partBytes);
  let sent = [...held].reduce((s, n) => s + Math.max(0, size(n)), 0);
  const transmitting = new Map<number, number>();
  const report = () =>
    opts.onSending?.(
      sent,
      [...transmitting.values()].reduce((a, b) => a + b, 0),
    );
  report();
  opts.onProgress?.(sent);
  const sendPart = async (part: number, bytes: Blob) => {
    await retried(
      async () => {
        // Failed attempts contribute nothing to the next try. Late
        // progress from an earlier request must not inflate the total.
        let live = true;
        const loaded = (n: number) => {
          if (!live || !Number.isFinite(n)) return;
          transmitting.set(part, Math.min(bytes.size, Math.max(0, n)));
          report();
        };
        try {
          await t.part(handle, part, bytes, opts.onSending ? loaded : undefined);
        } catch (e) {
          if (transmitting.delete(part)) report();
          throw e;
        } finally {
          live = false;
        }
      },
      opts.signal,
      sleep,
    );
    transmitting.delete(part);
    sent += size(part);
    report();
    opts.onProgress?.(sent);
  };
  if ("streamParts" in file) {
    // A decoder cannot seek over a received part. Read and validate it
    // again locally, skipping the network request for that part only.
    let seen = 0;
    await file.streamParts(partBytes, async (bytes) => {
      if (opts.signal?.aborted) throw stopped();
      const n = ++seen;
      if (n > parts || bytes.size !== size(n)) throw new Error("Unexpected upload part.");
      if (!held.has(n)) await sendPart(n, bytes);
    });
    if (seen !== parts || sent !== file.size) throw new Error("Incomplete upload.");
  } else {
    const queue = Array.from({ length: parts }, (_, i) => i + 1).filter((n) => !held.has(n));
    // Before exposing Resume, drain parts already in flight. Otherwise an old
    // attempt could report progress or write a part after the new status read.
    let failure: { error: unknown } | undefined;
    const worker = async () => {
      while (!failure && queue.length) {
        const part = queue.shift()!;
        try {
          await sendPart(part, file.slice((part - 1) * partBytes, part * partBytes));
        } catch (error) {
          failure ??= { error };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
    if (failure) throw failure.error;
  }
  if (opts.signal?.aborted) throw stopped();
  return retried(() => t.finish(handle), opts.signal, sleep);
}
