import init from "@ironcalc/wasm-xlsx";
import wasmUrl from "@ironcalc/wasm-xlsx/wasm_bg.wasm?url";
import { calculate } from "./calculate";
import type { Book } from "./model";
// Dedicated worker. Only a normalized, bounded local workbook is accepted.
// No user-supplied xlsx archive, executable code or remote relationship is
// handed to the engine.
let load: Promise<unknown> | undefined;
self.onmessage = async (event: MessageEvent<{ book: Book; save: boolean; id: number }>) => {
  const { book, save, id } = event.data;
  try {
    load ??= init({ module_or_path: new URL(wasmUrl, self.location.origin) });
    await load;
    self.postMessage({ id, result: calculate(book, save) });
  } catch {
    self.postMessage({ id, error: true });
  }
};
