import script from "./calculate.worker.ts?worker&url";
import { parseBook, type Book, type Result } from "./model";
const url = import.meta.env.DEV ? script : "/api/drive/calculation/" + script.split("/").at(-1);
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
      const w = new Worker(url, { type: "module", name: "Files workbook" });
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
