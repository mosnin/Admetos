import { getDocument, GlobalWorkerOptions, PermissionFlag, type PDFDocumentProxy } from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { FieldModel, PartField } from "./structured";
import { validField } from "./structured";

GlobalWorkerOptions.workerSrc = worker;
interface Widget {
  id: string;
  name: string;
  page?: number;
  type: string;
  value?: unknown;
  editable?: boolean;
  password?: boolean;
  multipleSelection?: boolean;
  hidden?: boolean;
  charLimit?: number;
  exportValues?: string;
  multiline?: boolean;
  items?: { displayValue: string; exportValue: string }[];
}
export async function readFields(pdf: PDFDocumentProxy): Promise<PartField[]> {
  const objects = await pdf.getFieldObjects();
  if (!objects?.size || pdf.isPureXfa || objects.size > 500 || (await pdf.hasJSActions())) return [];
  const flags = await pdf.getPermissions();
  if (flags && !flags.has(PermissionFlag.FILL_INTERACTIVE_FORMS)) return [];
  const fields: PartField[] = [];
  for (const [name, parts] of objects) {
    // Signed forms, password fields, hidden entries, repeated widgets,
    // JavaScript and complex validation workflows are outside this editor.
    const widgets = parts as Widget[];
    if (widgets.some((w) => w.type === "signature")) return [];
    if (widgets.length !== 1) continue;
    const w = widgets[0]!;
    if (!w.id || !name || name.length > 255 || !w.editable || w.hidden || w.password || w.multipleSelection) continue;
    const group = w.page === undefined || w.page < 0 ? "Form" : "Page " + (w.page + 1);
    const field = { group, id: w.id, label: name, value: typeof w.value === "string" ? w.value : "" };
    if (w.type === "text") {
      fields.push({ ...field, kind: "text", multiline: w.multiline, max: Math.min(8000, w.charLimit || 8000) });
    } else if (w.type === "checkbox" && typeof w.exportValues === "string") {
      fields.push({ ...field, kind: "boolean", value: w.value === w.exportValues ? "1" : "0" });
    } else if (["combobox", "listbox"].includes(w.type) && w.items && w.items.length <= 300) {
      const choices = w.items.map(({ displayValue, exportValue }) => ({ value: exportValue, label: displayValue }));
      if (choices.length && choices.every((c) => typeof c.value === "string" && typeof c.label === "string"))
        fields.push({ ...field, kind: "choice", choices });
    }
  }
  return fields;
}
/** Only fill standard PDF.js fields. Check the saved copy can be read back
 * before handing any bytes to the ordinary Files upload workflow. */
export async function pdfFields(bytes: ArrayBuffer, signal: AbortSignal): Promise<FieldModel> {
  const open = (input: ArrayBuffer) =>
    getDocument({
      data: input.slice(0),
      useWorkerFetch: false,
      useWasm: false,
      maxImageSize: 16000000,
      isOffscreenCanvasSupported: false,
      useSystemFonts: true,
    });
  const task = open(bytes);
  const close = () => {
    void task.destroy().catch(() => undefined);
  };
  signal.addEventListener("abort", close, { once: true });
  let fields: PartField[];
  try {
    fields = await readFields(await task.promise);
    if (!fields.length) throw new Error();
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
  return {
    fields,
    title: "Fill PDF form",
    guidance:
      "Fill simple text fields, checkboxes and single choices. Some fields may be unavailable. Files does not run form scripts or submit your answers. Check the result in the saved PDF.",
    async build(changes, stop) {
      stop.throwIfAborted();
      const target = open(bytes);
      try {
        const doc = await target.promise;
        for (const [id, value] of changes) {
          const f = fields.find((f) => f.id === id);
          if (!f || !validField(f, value)) throw new Error();
          doc.annotationStorage.setValue(id, { value: f.kind === "boolean" ? value === "1" : value });
        }
        const output = await doc.saveDocument();
        stop.throwIfAborted();
        const check = open(output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength));
        try {
          const saved = await readFields(await check.promise);
          for (const [id, value] of changes) if (saved.find((f) => f.id === id)?.value !== value) throw new Error();
        } finally {
          await check.destroy();
        }
        return output;
      } finally {
        await target.destroy();
      }
    },
    close() {},
  };
}
