import encoded from "./packed.wasm?url&inline";
import { ArchiveProblem, packedType } from "./archive-path";
import { unpackData } from "./packed-data";
import { readTarData, type TarRequest } from "./tar-data";

// Vite inlines only the shipped binary in this dedicated worker. Neither
// the file name nor its bytes can select a URL, module or host capability.
let archiveModule: Promise<WebAssembly.Module> | undefined;
function compiled() {
  if (archiveModule) return archiveModule;
  const prefix = "data:application/wasm;base64,";
  if (!encoded.startsWith(prefix)) throw new Error("Missing archive reader");
  const bytes = Uint8Array.from(atob(encoded.slice(prefix.length)), (c) => c.charCodeAt(0));
  archiveModule = WebAssembly.compile(bytes);
  return archiveModule;
}
self.onmessage = async (event: MessageEvent<{ id: number; bytes?: TarRequest }>) => {
  const { id, bytes: request } = event.data;
  try {
    if (!request) {
      await compiled();
      self.postMessage({ id, ready: true });
      return;
    }
    const value = packedType(request.name) ? unpackData(await compiled(), request) : await readTarData(request);
    self.postMessage({ id, value }, { transfer: [value.bytes] });
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof ArchiveProblem ? error.message : "This archive couldn’t be read. Check its format, size and filenames.",
    });
  }
};
