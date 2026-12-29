import { AnnotationEditorType, type PDFDocumentProxy } from "pdfjs-dist";
import { canAnnotate, openPdf } from "./pdf-fields";
import { toAnnotation, withinBounds, type Stroke } from "./pdf-marks";
import { limits } from "./formats";

// Never place working changes in the preview's storage. Each save attempt
// has a fresh document, including after an aborted upload or duplicate.
function withDocument<T>(data: ArrayBuffer, signal: AbortSignal, work: (pdf: PDFDocumentProxy) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const task = openPdf(data);
  const close = () => void task.destroy().catch(() => undefined);
  signal.addEventListener("abort", close, { once: true });
  return task.promise.then(work).finally(async () => {
    signal.removeEventListener("abort", close);
    await task.destroy().catch(() => undefined);
  });
}
interface SavedAnnotation {
  id: string;
  subtype: string;
  rect: number[];
  hasAppearance: boolean;
}
async function annotations(pdf: PDFDocumentProxy, n: number) {
  const page = await pdf.getPage(n);
  if ((await page.getJSActions())?.size) throw new Error("Unsupported page");
  return (await page.getAnnotations({ intent: "display" })) as SavedAnnotation[];
}
async function fieldState(doc: PDFDocumentProxy) {
  const form = await doc.getFieldObjects();
  if (!form) return "";
  return JSON.stringify(
    Array.from(form, ([name, widgets]) => [
      name,
      widgets.map((w) => {
        const { id, type, value, defaultValue } = w as { id?: string; type?: string; value?: unknown; defaultValue?: unknown };
        return [id, type, value, defaultValue];
      }),
    ]).sort(([a], [b]) => String(a).localeCompare(String(b))),
  );
}
export async function annotatedPdf(data: ArrayBuffer, marks: readonly Stroke[], signal: AbortSignal) {
  if (!withinBounds(marks) || data.byteLength > limits.pdf!) throw new Error("Too large");
  const pages = [...new Set(marks.map((m) => m.page))];
  const originals = new Map<number, SavedAnnotation[]>();
  const now = Date.now();
  const requested = marks.map((mark) => toAnnotation(mark, AnnotationEditorType, now));
  const { output, numPages, fields } = await withDocument(data, signal, async (pdf) => {
    if (!(await canAnnotate(pdf))) throw new Error("Unsupported PDF");
    for (const n of pages) {
      signal.throwIfAborted();
      originals.set(n, await annotations(pdf, n));
    }
    for (const [i, value] of requested.entries()) {
      pdf.annotationStorage.setValue("pdfjs_internal_editor_" + i, value);
    }
    const fields = await fieldState(pdf);
    const output = await pdf.saveDocument();
    return { output, numPages: pdf.numPages, fields };
  });
  signal.throwIfAborted();
  // PDF.js 6 appends the edit. Require that the entire source file still
  // forms the prefix, including embedded images, fonts and form resources.
  if (output.length <= data.byteLength || output.length > limits.pdf!) throw new Error("Unsupported output size");
  const bytes = new Uint8Array(data);
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== output[i]) throw new Error("Unexpected PDF rewrite");
  await withDocument(output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength), signal, async (saved) => {
    if (saved.numPages !== numPages || fields !== (await fieldState(saved))) throw new Error("Changed form");
    for (const n of pages) {
      signal.throwIfAborted();
      const seen = await annotations(saved, n);
      const original = originals.get(n)!;
      const ids = new Set(original.map((a) => a.id));
      const added = seen.filter((a) => !ids.has(a.id));
      if (seen.length - added.length !== original.length) throw new Error("Missing annotation");
      for (const mark of requested) {
        if (mark.pageIndex !== n - 1) continue;
        const kind = mark.annotationType === AnnotationEditorType.INK ? "Ink" : "Highlight";
        const match = added.findIndex(
          (a) =>
            a.subtype === kind && a.hasAppearance && a.rect?.length === 4 && a.rect.every((v, i) => Math.abs(v - mark.rect[i]!) < 0.025),
        );
        if (match < 0) throw new Error("Unverified annotation");
        added.splice(match, 1);
      }
      if (added.length) throw new Error("Unexpected annotation");
    }
  });
  signal.throwIfAborted();
  return output;
}
