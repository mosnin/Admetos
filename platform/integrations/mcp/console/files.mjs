import { distinctJson } from "../../../packages/conformance/src/mcp-json.ts";

export const encode = value => new Blob([JSON.stringify(value, null, 2) + "\n"], { type: "application/json" });

export async function readBytes(file, limit) {
  if (file.size < 2 || file.size > limit) throw Error();
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size) throw Error();
  return new Uint8Array(bytes);
}

export async function readJson(file, limit) {
  return distinctJson(await readBytes(file, limit));
}

// Clear private comparisons and input drafts before a normal link activation
// can return. Programmatic navigation and browser history still deliver a
// hashchange per transition, even if the current hash has already changed back.
// Callbacks must be idempotent and invalidate any pending asynchronous results.
export function clearOnNavigation(clear) {
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.target.closest?.("nav a");
    if (link && link.hash !== location.hash && !link.target && !link.hasAttribute("download")) clear();
  });
  window.addEventListener("hashchange", clear);
  window.addEventListener("pagehide", clear);
}

export function download(name, blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
