import { ArchiveProblem } from "./archive-path";
import { readTarData, type TarRequest } from "./tar-data";

// Separate worker per archive. No client, credentials or network access
// needed. Navigation and the preview time limit terminate the parser.
self.onmessage = async (event: MessageEvent<TarRequest>) => {
  try {
    const result = await readTarData(event.data);
    self.postMessage({ result }, { transfer: [result.bytes] });
  } catch (e) {
    self.postMessage({
      error: e instanceof ArchiveProblem ? e.message : "This archive couldn’t be read. Check the format and UTF-8 filenames.",
    });
  }
};
