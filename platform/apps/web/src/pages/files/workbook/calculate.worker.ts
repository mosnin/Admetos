import init, { Model } from "@ironcalc/wasm-xlsx";
import wasmUrl from "@ironcalc/wasm-xlsx/wasm_bg.wasm?url";
import { engineInput, formats, colOf, rowOf, type Book, type Result, type View } from "./model";

// Dedicated worker. Only a normalized, bounded local workbook is accepted.
// No user-supplied xlsx archive, executable code or remote relationship is
// handed to the engine.
let load: Promise<unknown> | undefined;
function calculate(book: Book, save: boolean): Result {
  const model = new Model("Workbook", "en", "UTC", "en");
  try {
    model.pauseEvaluation();
    for (let i = 1; i < book.tabs.length; i++) model.newSheet();
    for (const [i] of book.tabs.entries()) model.renameSheet(i, "Temporary " + i);
    for (const [i, t] of book.tabs.entries()) {
      model.renameSheet(i, t.name);
      if (t.freeze) model.setFrozenRowsCount(i, 1);
      model.setColumnsWidth(i, 1, t.columns, 128);
    }
    model.setSelectedSheet(0);
    for (const [i, t] of book.tabs.entries())
      for (const [key, c] of Object.entries(t.cells)) {
        if (c.input) model.setUserInput(i, rowOf(key) + 1, colOf(key) + 1, engineInput(c.input));
      }
    model.resumeEvaluation();
    model.evaluate();
    const view: View = [];
    for (const [i, t] of book.tabs.entries()) {
      const values: View[number] = {};
      for (const [key, c] of Object.entries(t.cells)) {
        const row = rowOf(key) + 1,
          column = colOf(key) + 1;
        const area = { sheet: i, row, column, width: 1, height: 1 };
        const type = model.getCellType(i, row, column);
        const raw = model.getFormattedCellValue(i, row, column);
        const number = Number(raw.replaceAll(",", "").replace(/%$/, "")) / (raw.endsWith("%") ? 100 : 1);
        const numeric = c.input !== "" && raw !== "" && type === 1 && Number.isFinite(number);
        if (c.format && c.format !== "general") model.updateRangeStyle(area, "num_fmt", formats[c.format]);
        if (save) {
          if (c.bold) model.updateRangeStyle(area, "font.b", "true");
          if (c.italic) model.updateRangeStyle(area, "font.i", "true");
          if (c.underline) model.updateRangeStyle(area, "font.u", "true");
          if (c.align) model.updateRangeStyle(area, "alignment.horizontal", c.align);
          if (c.ink) model.updateRangeStyle(area, "font.color", c.ink);
          if (c.fill) model.updateRangeStyle(area, "fill.bg_color", c.fill);
        }
        values[key] = {
          text: model.getFormattedCellValue(i, row, column),
          ...(type === 16 ? { error: true } : {}),
          ...(numeric ? { amount: number } : {}),
        };
      }
      view.push(values);
    }
    return { view, ...(save ? { bytes: model.toXlsx() } : {}) };
  } finally {
    model.free();
  }
}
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
