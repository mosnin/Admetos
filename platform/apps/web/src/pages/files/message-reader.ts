import type { OfflineFiles } from "../../lib/offline-files";
import type { BrowsableArchive, ListedEntry } from "./archive";
import type { SavedMessage } from "./message-data";
import script from "./message.worker.ts?worker&url";

const endpoint = import.meta.env.DEV ? script : "/api/drive/calculation/" + script.split("/").at(-1);
const unavailable = "Files couldn’t open this message. Check the EML format and size, or download the original to open in your email app.";
type Reply = { id: number; ready?: boolean; value?: SavedMessage };
type Pending = { finish: (reply?: Reply) => void };
class Reader {
  private worker: Worker;
  private active = new Map<number, Pending>();
  private seq = 0;
  closed = false;
  constructor() {
    this.worker = new Worker(endpoint, { type: "module", name: "Files saved email" });
    this.worker.onmessage = ({ data }: { data: Reply }) => this.active.get(data.id)?.finish(data);
    this.worker.onerror = this.worker.onmessageerror = () => this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    for (const request of this.active.values()) request.finish();
  }
  read(bytes?: ArrayBuffer, signal?: AbortSignal) {
    return new Promise<SavedMessage | undefined>((resolve, reject) => {
      signal?.throwIfAborted();
      if (this.closed) throw new Error(unavailable);
      const id = ++this.seq;
      const cancel = () => finish();
      const timer = setTimeout(() => this.close(), 15000);
      const finish = (reply?: Reply) => {
        this.active.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (reply?.value || (!bytes && reply?.ready)) resolve(reply.value);
        else reject(new Error(unavailable));
      };
      this.active.set(id, { finish });
      signal?.addEventListener("abort", cancel, { once: true });
      // Clone the input. Offline copies and enclosing archives still own it.
      try {
        this.worker.postMessage({ id, bytes });
      } catch {
        finish();
      }
    });
  }
}

const prepared = new WeakMap<OfflineFiles, Reader>();
export async function warmMessage(manager: OfflineFiles) {
  const previous = prepared.get(manager);
  const reader = previous && !previous.closed ? previous : new Reader();
  if (reader !== previous) {
    prepared.set(manager, reader);
    manager.onClear(() => {
      prepared.delete(manager);
      reader.close();
    });
  }
  await reader.read();
}
export async function readMessage(bytes: ArrayBuffer, signal: AbortSignal, offline?: OfflineFiles) {
  signal.throwIfAborted();
  const reader = offline ? prepared.get(offline) : new Reader();
  if (!reader) throw new Error(unavailable);
  try {
    const value = await reader.read(bytes, signal);
    if (!value) throw new Error(unavailable);
    return value;
  } finally {
    if (!offline) reader.close();
  }
}

export function attachmentArchive(message: SavedMessage): BrowsableArchive {
  const entries = new Map<string, ListedEntry>();
  const content = new Map<string, ArrayBuffer>();
  let retained = 0;
  for (const { name, bytes } of message.attachments) {
    entries.set(name, {
      filename: name,
      directory: false,
      uncompressedSize: bytes.byteLength,
      compressedSize: bytes.byteLength,
      compressionMethod: 0,
      encrypted: false,
      symlink: false,
    });
    retained += bytes.byteLength;
    content.set(name, bytes);
  }
  return {
    label: "Attachments",
    entries,
    retained,
    duplicates: new Set(),
    ranged: false,
    read: async (name, limit, request) => {
      request?.throwIfAborted();
      const bytes = content.get(name);
      if (!bytes || bytes.byteLength > (limit ?? 16 * 1024 * 1024)) throw new Error("Attachment unavailable");
      return new Uint8Array(bytes.slice(0));
    },
    close: async () => {
      content.clear();
      entries.clear();
    },
  };
}
