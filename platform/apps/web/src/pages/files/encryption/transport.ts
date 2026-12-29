import type { AdmetosClient, FilesActor } from "../../../client/port";
import { ClientError } from "../../../client/port";
import type { DriveItem } from "../../../client/types";
import { displayBytes } from "../formats";
import { incrementalCost, dollars } from "../pricing";
import type { Job, Origin } from "./crypt-stream";
import url from "./age.worker.ts?worker&url";

const endpoint = import.meta.env.DEV ? url : "/files-readers/" + url.split("/").at(-1);
const MiB = 1024 ** 2;
export const memory = 32 * MiB;
export class LocalError extends Error {}
const unavailable = "Couldn’t start the local encryption worker. Reload Files and try again.";
const unsupported = "Select one age identity file in the original format. Keep secret keys off the cloud.";
const failed = "Couldn’t verify this file. Check the age identity and that the file is complete. Use the age app for other formats.";
const policy = "This workspace restricts encrypted uploads. An administrator can review Devices and transfers.";
type Result = { publicKey: string; secret: Blob };
export type Context = { client: AdmetosClient; actor: FilesActor; signal: AbortSignal; cloud?: DriveItem; progress: (text: string) => void };
export async function check(c: Context) {
  c.signal.throwIfAborted();
  if (c.cloud && !c.cloud.versionId) throw new LocalError("Refresh and choose the file version again.");
  const access = await c.client.files({
    op: "encryptionCheck",
    actor: c.actor,
    ...(c.cloud ? { source: { file: c.cloud.id, version: c.cloud.versionId! } } : {}),
  });
  c.signal.throwIfAborted();
  return access;
}
export async function fingerprint(publicKey: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(publicKey));
  return [...new Uint8Array(hash)]
    .slice(0, 16)
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()
    .match(/.{4}/g)!
    .join(" ");
}
function channel(signal: AbortSignal) {
  signal.throwIfAborted();
  const w = new Worker(endpoint, { type: "module", credentials: "omit", name: "Files private keys" });
  const stop = () => w.terminate();
  signal.addEventListener("abort", stop, { once: true });
  function close() {
    stop();
    signal.removeEventListener("abort", stop);
  }
  function ask<T>(message: unknown, error: string, transfer: Transferable[] = []) {
    return new Promise<T>((resolve, reject) => {
      signal.throwIfAborted();
      const timer = setTimeout(() => fail("The local operation timed out. Check your connection and try again."), 90000);
      const cancel = () => {
        cleanup();
        reject(signal.reason);
      };
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        w.onmessage = null;
        w.onerror = null;
        w.onmessageerror = null;
      };
      const fail = (message: string) => {
        cleanup();
        reject(new LocalError(message));
      };
      w.onmessage = ({ data }) => {
        if (data.error) return fail(error);
        cleanup();
        resolve(data as T);
      };
      w.onerror = (e) => {
        e.preventDefault();
        fail(unavailable);
      };
      w.onmessageerror = () => fail(unavailable);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        w.postMessage(message, transfer);
      } catch {
        fail(
          transfer.length
            ? "This browser can’t stream a cloud file to the local reader. Download the encrypted file and choose it from this device."
            : unavailable,
        );
      }
    });
  }
  return { close, ask };
}
export async function newKey(signal: AbortSignal) {
  const w = channel(signal);
  try {
    return await w.ask<Result>({ kind: "create" }, unavailable);
  } finally {
    w.close();
  }
}
export async function publicFor(key: File, signal: AbortSignal) {
  const w = channel(signal);
  try {
    return (await w.ask<Pick<Result, "publicKey">>({ kind: "identify", key }, unsupported)).publicKey;
  } finally {
    w.close();
  }
}
async function prepare(c: Context, job: Job, local?: File) {
  const { client, actor, signal, cloud } = c;
  const access = await check(c);
  if (job.kind !== "decrypt" && !access.enabled) throw new LocalError(policy);
  if (!cloud && !local) throw new LocalError("Choose a local file.");
  const size = cloud?.sizeBytes ?? local?.size;
  if (size === undefined || size > 5 * 1024 ** 3) throw new LocalError("Choose a file up to 5 GiB.");
  const w = channel(signal);
  try {
    const input = cloud ? await client.driveStream(cloud.id, cloud.versionId!, actor, signal) : local!;
    const origin: Origin = { size, input };
    const problem = job.kind === "encrypt" ? "Check the age recipients. Use different public keys of the same type." : failed;
    const { bytes } = await w.ask<{ bytes: number }>({ kind: "prepare", origin, job }, problem, input instanceof ReadableStream ? [input] : []);
    const read = async (n: number) => (await w.ask<{ data: ArrayBuffer }>({ kind: "pull", bytes: n }, failed)).data;
    return { read, close: w.close, bytes, personal: access.personal };
  } catch (e) {
    w.close();
    throw e;
  }
}
async function estimate(c: Context, bytes: number, personal: boolean) {
  const [usage, budget] = await Promise.all([c.client.driveUsage(), personal ? c.client.files({ op: "allowance", area: "workspace" }) : null]);
  const price = incrementalCost(usage, bytes);
  if (bytes > (usage.maxFileBytes ?? 5 * 1024 ** 3))
    throw new LocalError(
      "Encrypted copies can be up to " + displayBytes(usage.maxFileBytes ?? 5 * 1024 ** 3) + " including encryption overhead.",
    );
  if (price.amount > usage.quota || (usage.writesHeld && price.amount > (usage.freeBytes ?? 0)) || (budget && budget.available < bytes))
    throw new LocalError("This copy exceeds the available storage or budget.");
  return {
    price: price.increase,
    monthly: price.monthly,
    text:
      "Up to " +
      displayBytes(price.amount) +
      " of " +
      displayBytes(usage.quota) +
      " used after saving." +
      (price.monthly
        ? " Estimated " + dollars(price.monthly) + " over 30 days, including up to " + dollars(price.increase) + " more today."
        : ""),
  };
}
async function retry<T>(signal: AbortSignal, request: () => Promise<T>) {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await request();
    } catch (e) {
      if (!(e instanceof ClientError) || !["offline", "unavailable"].includes(e.code) || attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
}
export async function review(c: Context, job: Exclude<Job, { kind: "decrypt" }>, name: string, local?: File) {
  const { client, actor, signal, progress } = c;
  const staged = await prepare(c, job, local);
  const { bytes, personal, close } = staged;
  try {
    const quote = await estimate(c, bytes, personal);
    const prints = await Promise.all(job.recipients.map(fingerprint));
    signal.throwIfAborted();
    return {
      name,
      prints,
      bytes,
      summary: quote.text,
      personal,
      close,
      async upload() {
        let handle = "";
        try {
          const now = await check(c);
          if (!now.enabled || now.personal !== personal) throw new LocalError(policy);
          const cost = await estimate(c, bytes, personal);
          if (cost.price > quote.price || cost.monthly > quote.monthly)
            throw new LocalError("The estimated cost increased. Review the upload again.");
          signal.throwIfAborted();
          const ticket = await client.driveStartUpload({
            actor,
            name,
            bytes,
            mediaType: "application/x-age",
            space: personal ? "workspace" : "private",
            folder: null,
          });
          handle = ticket.handle;
          if (ticket.parts !== Math.ceil(bytes / ticket.partBytes)) throw Error();
          let sent = 0;
          for (let n = 1; n <= ticket.parts; n++) {
            const chunk = await staged.read(ticket.partBytes);
            const body = new Blob([chunk], { type: "application/octet-stream" });
            await retry(signal, () => client.driveSendPart(handle, n, body));
            sent += body.size;
            progress("Uploading encrypted copy · " + displayBytes(sent) + " of " + displayBytes(bytes));
          }
          if (sent !== bytes || !(await check(c)).enabled) throw new LocalError(policy);
          progress("Checking encrypted file…");
          const item = await retry(signal, () => client.driveFinishUpload(handle));
          handle = "";
          return item;
        } catch (e) {
          if (handle && !(e instanceof ClientError && e.code === "pending")) await client.driveAbortUpload(handle).catch(() => undefined);
          throw e;
        } finally {
          close();
        }
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
export type Review = Awaited<ReturnType<typeof review>>;

export const picker = (
  window as Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle> }
).showSaveFilePicker?.bind(window);

export async function decrypt(c: Context, key: File, local?: File, handle?: FileSystemFileHandle) {
  const staged = await prepare(c, { kind: "decrypt", key }, local);
  const { bytes } = staged;
  let output: FileSystemWritableFileStream | undefined, clear: Uint8Array<ArrayBuffer> | undefined;
  try {
    if (!handle && bytes > memory)
      throw new LocalError("Preview supports up to 32 MiB. Save directly to this device in a supported browser or use age on your computer.");
    if (handle) output = await handle.createWritable();
    else clear = new Uint8Array(bytes);
    const part = 4 * MiB;
    let read = 0;
    do {
      c.signal.throwIfAborted();
      const block = await staged.read(part);
      try {
        if (output) await output.write(block);
        else clear!.set(new Uint8Array(block), read);
        read += block.byteLength;
        c.progress("Opening locally · " + displayBytes(read) + " of " + displayBytes(bytes));
      } finally {
        new Uint8Array(block).fill(0);
      }
    } while (read < bytes);
    if (read !== bytes) throw new LocalError(failed);
    await check(c);
    if (output) {
      await output.close();
      output = undefined;
    }
    return clear?.buffer;
  } catch (e) {
    clear?.fill(0);
    if (output) await output.abort().catch(() => undefined);
    throw e;
  } finally {
    staged.close();
  }
}
