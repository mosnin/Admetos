import script from "./calculate.worker.ts?worker&url";
import type { OfflineFiles } from "../../../lib/offline-files";
import { address, initial, parseBook, type Book, type Result } from "./model";
const url = import.meta.env.DEV ? script : "/files-readers/" + script.split("/").at(-1);
export class LocalEngine {
  private seq = 0;
  private worker?: Worker | undefined;
  private listeners = new Map<number, { timer: number; ok: (value: Result) => void; fail: (e: Error) => void }>();
  stop(message = "The calculation stopped. Check the workbook size and try again.") {
    this.worker?.terminate();
    this.worker = undefined;
    for (const task of this.listeners.values()) {
      window.clearTimeout(task.timer);
      task.fail(Error(message));
    }
    this.listeners.clear();
  }
  evaluate(book: Book, save = false) {
    const input = parseBook(book);
    if (!this.worker) {
      const w = new Worker(url, { type: "module", credentials: "omit", name: "Files workbook" });
      w.addEventListener("message", ({ data }: { data: { id: number; result?: Result } }) => {
        const task = this.listeners.get(data.id);
        if (!task) return;
        this.listeners.delete(data.id);
        window.clearTimeout(task.timer);
        if (data.result) task.ok(data.result);
        else task.fail(Error("Calculation failed. Check formulas or reopen Files to load the local engine."));
      });
      w.addEventListener("error", () => this.stop("Couldn’t load the local workbook engine. Check your connection and try again."));
      this.worker = w;
    }
    const id = ++this.seq;
    return new Promise<Result>((ok, fail) => {
      const timer = window.setTimeout(() => this.stop(), 15000);
      this.listeners.set(id, { timer, ok, fail });
      this.worker!.postMessage({ id, book: input, save });
    });
  }
}

// The script and WASM are both normally fetched on first calculation.
// Keep the verified worker alive for the lifetime of this offline selection.
const prepared = new WeakMap<OfflineFiles, LocalEngine>();
export function offlineEngine(manager: OfflineFiles) {
  const current = prepared.get(manager);
  if (!current) throw new Error("Prepare the workbook again while connected.");
  return current;
}
export async function warmWorkbook(manager: OfflineFiles) {
  const engine = prepared.get(manager) ?? new LocalEngine();
  if (!prepared.has(manager)) {
    prepared.set(manager, engine);
    manager.onClear(() => {
      prepared.delete(manager);
      engine.stop();
    });
  }
  const sample = initial({ kind: "blank" });
  sample.tabs[0]!.cells[address(0, 0)] = { input: "=1+1" };
  const result = await engine.evaluate(sample);
  if (result.view[0]?.[address(0, 0)]?.text !== "2") throw new Error("Couldn’t prepare the workbook for offline editing.");
}
