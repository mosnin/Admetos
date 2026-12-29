import type { OfflineFiles } from "../../lib/offline-files";

// Each parser runs in a dedicated, network-disabled Worker. Offline mode
// warms its Worker during the authorized read and closes it on tab cleanup.
export function localReader<T extends object, Input extends object = ArrayBuffer>(
  script: string,
  name: string,
  unavailable: string,
  problem?: (reason: string) => Error,
  timeout = 15000,
) {
  const endpoint = import.meta.env.DEV ? script : "/files-readers/" + script.split("/").at(-1);
  type Reply = { id: number; ready?: boolean; value?: T; error?: string };
  type Pending = { finish: (reply?: Reply) => void };
  class Reader {
    private worker: Worker;
    private active = new Map<number, Pending>();
    private seq = 0;
    closed = false;
    constructor() {
      this.worker = new Worker(endpoint, { type: "module", credentials: "omit", name });
      this.worker.onmessage = ({ data }: { data: Reply }) => this.active.get(data.id)?.finish(data);
      this.worker.onerror = this.worker.onmessageerror = () => this.close();
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.worker.terminate();
      for (const request of this.active.values()) request.finish();
    }
    read(bytes?: Input, signal?: AbortSignal) {
      return new Promise<T | undefined>((resolve, reject) => {
        signal?.throwIfAborted();
        if (this.closed) throw new Error(unavailable);
        const id = ++this.seq;
        const cancel = () => finish();
        const timer = setTimeout(() => this.close(), bytes ? timeout : 15000);
        const finish = (reply?: Reply) => {
          this.active.delete(id);
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          if (reply?.value || (!bytes && reply?.ready)) resolve(reply.value);
          else reject(problem ? problem(reply?.error ?? unavailable) : new Error(unavailable));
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
  async function warm(manager: OfflineFiles) {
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
  async function read(bytes: Input, signal: AbortSignal, offline?: OfflineFiles) {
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

  return { warm, read };
}
