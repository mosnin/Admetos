import {
  PDFWorker,
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  PermissionFlag,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { FieldModel, PartField } from "./structured";
import { validField } from "./structured";

GlobalWorkerOptions.workerSrc = worker;
// Prepare the normal same-origin worker while the network is available.
const offlineWorkers = new WeakMap<import("../../lib/offline-files").OfflineFiles, PDFWorker>();
export async function warmPdf(manager: import("../../lib/offline-files").OfflineFiles) {
  const worker = offlineWorkers.get(manager) ?? new PDFWorker();
  if (!offlineWorkers.has(manager)) {
    offlineWorkers.set(manager, worker);
    manager.onClear(() => {
      worker.destroy();
      offlineWorkers.delete(manager);
    });
  }
  await worker.promise;
}

export function offlinePdfWorker(manager: import("../../lib/offline-files").OfflineFiles) {
  const prepared = offlineWorkers.get(manager);
  if (!prepared || prepared.destroyed) throw new Error("Prepare the PDF again while connected.");
  return prepared;
}

// A PDF can store a field value without drawing it into an appearance
// stream. Ask PDF.js to paint visible plain text widgets in that case.
// These display documents are separate from every save transaction.
export async function pageAnnotations(pdf: PDFDocumentProxy, page: PDFPageProxy) {
  try {
    const { info } = await pdf.getMetadata();
    if (!(info as { IsAcroFormPresent?: boolean }).IsAcroFormPresent) return AnnotationMode.ENABLE;
    let supplied = false;
    for (const a of await page.getAnnotations({ intent: "display" })) {
      if (
        a.subtype !== "Widget" ||
        a.hasAppearance ||
        a.fieldType !== "Tx" ||
        a.password ||
        a.hidden ||
        a.noView ||
        !/^\d+R\d*$/.test(a.id) ||
        typeof a.fieldValue !== "string" ||
        !a.fieldValue ||
        a.fieldValue.length > 8000
      )
        continue;
      pdf.annotationStorage.setValue(a.id, { value: a.fieldValue });
      supplied = true;
    }
    if (supplied) return AnnotationMode.ENABLE_STORAGE;
  } catch {
    /* The page may still have a usable default appearance. */
  }
  return AnnotationMode.ENABLE;
}
export function openPdf(input: ArrayBuffer, offline?: import("../../lib/offline-files").OfflineFiles) {
  return getDocument({
    data: input.slice(0),
    ...(offline ? { worker: offlinePdfWorker(offline) } : {}),
    useWorkerFetch: false,
    useWasm: false,
    maxImageSize: 16000000,
    isOffscreenCanvasSupported: false,
    useSystemFonts: true,
  });
}

/** Check both the catalog flags and the field tree. A signature widget
 * can exist without a signature flag or even with no visible contents. */
export async function canAnnotate(pdf: PDFDocumentProxy) {
  if (pdf.isPureXfa) return false;
  const [{ info }, flags, actions] = await Promise.all([pdf.getMetadata(), pdf.getPermissions(), pdf.hasJSActions()]);
  const details = info as Record<string, unknown>;
  if (
    details.EncryptFilterName ||
    details.IsSignaturesPresent ||
    details.IsXFAPresent ||
    actions ||
    (flags && !flags.has(PermissionFlag.MODIFY_ANNOTATIONS))
  )
    return false;
  const fields = await pdf.getFieldObjects();
  if (details.IsAcroFormPresent && !fields) return false;
  if (fields)
    for (const group of fields.values()) {
      if ((group as Widget[]).some((w) => w.type === "signature" || w.password)) return false;
    }
  return true;
}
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
export async function pdfFields(
  bytes: ArrayBuffer,
  signal: AbortSignal,
  offline?: import("../../lib/offline-files").OfflineFiles,
): Promise<FieldModel> {
  const task = openPdf(bytes, offline);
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
      const target = openPdf(bytes, offline);
      try {
        const doc = await target.promise;
        for (const [id, value] of changes) {
          const f = fields.find((f) => f.id === id);
          if (!f || !validField(f, value)) throw new Error();
          doc.annotationStorage.setValue(id, { value: f.kind === "boolean" ? value === "1" : value });
        }
        const output = await doc.saveDocument();
        stop.throwIfAborted();
        const check = openPdf(output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength), offline);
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
