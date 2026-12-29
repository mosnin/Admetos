import url from "./unlock.worker.ts?worker&url";
import { extension, protectedOffice } from "./formats";
import { openArchive } from "./archive";
import { inspectOfficePackage } from "./office-edit";
import { readOffice } from "./office";

const endpoint = import.meta.env.DEV ? url : "/files-readers/" + url.split("/").at(-1);
export const unsupported =
  "Files couldn’t open this format. Use a modern password-protected DOCX, XLSX or PPTX without macros or embedded content.";
export class LocalProblem extends Error {}
export function unlock(bytes: ArrayBuffer, password: string, signal: AbortSignal) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(endpoint, { type: "module", credentials: "omit", name: "Files local Office preview" });
    const cancel = () => finish(undefined, "Preview canceled.");
    const timer = window.setTimeout(() => finish(undefined, "Opening took too long. Try a smaller file or use your Office app."), 45000);
    function finish(result?: ArrayBuffer, error?: string) {
      worker.terminate();
      window.clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      if (result) resolve(result);
      else reject(new LocalProblem(error ?? unsupported));
    }
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data }) =>
      finish(data.result, data.error === "password" ? "The password didn’t match. Check it and try again." : undefined);
    worker.onerror = () => finish(undefined, "Couldn’t start the local reader. Reload Files and try again.");
    try {
      worker.postMessage({ bytes, password });
    } catch {
      finish();
    }
  });
}
const parts = new Map([
  ["docx", ["word/document.xml", "wordprocessingml.document"]],
  ["xlsx", ["xl/workbook.xml", "spreadsheetml.sheet"]],
  ["pptx", ["ppt/presentation.xml", "presentationml.presentation"]],
]);
export async function openProtected(name: string, bytes: ArrayBuffer, input: HTMLInputElement, signal: AbortSignal) {
  if (!protectedOffice(name, bytes)) throw new LocalProblem(unsupported);
  const opening = unlock(bytes, input.value, signal);
  input.value = "";
  const data = await opening;
  signal.throwIfAborted();
  try {
    const archive = await openArchive(data, signal);
    try {
      const { types } = await inspectOfficePackage(archive);
      const [root, format] = parts.get(extension(name))!;
      const main = [...parts.values()].filter(([path]) => archive.entries.has(path!));
      if (
        main.length !== 1 ||
        main[0]![0] !== root ||
        !Array.from(types.documentElement.children).some(
          (node) =>
            node.getAttribute("PartName") === "/" + root &&
            node.getAttribute("ContentType") === "application/vnd.openxmlformats-officedocument." + format + ".main+xml",
        )
      )
        throw Error();
    } finally {
      await archive.close();
    }
    signal.throwIfAborted();
    // Simplified preview never executes macros, evaluates formulas, follows
    // relationships, loads custom editor state, or asks for a cloud rendition.
    const doc = await readOffice(data, signal, true);
    return { data, doc };
  } catch (e) {
    new Uint8Array(data).fill(0);
    throw e;
  }
}
