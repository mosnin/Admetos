/**
 * The scan hook (ADR 0053 decision 6). Every version is scanned before it
 * can be read by anyone but its uploader: `blocked` is never served, to
 * anyone, and publishes `file.blocked`. The built-in scanner refuses the
 * EICAR test file and executables (Drive is not a way to hand an agent or a
 * colleague a program); an operator puts a real engine behind the same port.
 */
export type ScanVerdict = "clean" | "blocked";

export interface Scanner {
  readonly managed?: boolean;
  readonly maxFileBytes?: number;
  scan(input: {
    head: Uint8Array;
    mediaType: string;
    bytes: number;
    text: string | null;
    open?: () => Promise<ReadableStream<Uint8Array>>;
  }): Promise<ScanVerdict>;
}

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const EXECUTABLES = new Set(["application/x-msdownload", "application/x-elf"]);

export const builtinScanner: Scanner = {
  async scan({ head, mediaType, text, open, bytes }) {
    if (EXECUTABLES.has(mediaType)) return "blocked";
    const start = text ?? new TextDecoder().decode(head.subarray(0, 512));
    if (start.includes(EICAR)) return "blocked";
    if (!open || bytes <= head.length) return "clean";
    // For public submissions also cover binary data and chunk boundaries.
    const reader = (await open()).getReader();
    const decoder = new TextDecoder();
    let read = 0,
      tail = "";
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        read += chunk.value.length;
        const sample = tail + decoder.decode(chunk.value, { stream: true });
        if (sample.includes(EICAR)) return "blocked";
        tail = sample.slice(1 - EICAR.length);
      }
      if (read !== bytes) throw new Error("Incomplete inspection");
      return "clean";
    } finally {
      await reader.cancel();
    }
  },
};

/** Internal service binding only. Its contract requires the engine to report
 * the exact number of bytes consumed. A partial scan is never a clean result.
 * Only immutable uploaded bytes are sent, with no tenant or object identifier. */
export function managedScanner(binding: Pick<Fetcher, "fetch">, limit = "512"): Scanner {
  const mib = Number(limit);
  if (!Number.isInteger(mib) || mib < 1 || mib > 5120) throw new Error("Invalid FILES_SCAN_LIMIT_MIB");
  const maxFileBytes = mib * 1024 ** 2;
  return {
    maxFileBytes,
    managed: true,
    async scan(input) {
      if (input.bytes > maxFileBytes) throw new Error("File exceeds inspection limit");
      if ((await builtinScanner.scan({ head: input.head, text: input.text, mediaType: input.mediaType, bytes: input.bytes })) === "blocked")
        return "blocked";
      if (!input.open) throw new Error("Inspection stream unavailable");
      if (input.bytes === 0) {
        const reader = (await input.open()).getReader();
        try {
          if (!(await reader.read()).done) throw new Error("Invalid empty file");
        } finally {
          await reader.cancel();
        }
        return "clean";
      }
      const response = await binding.fetch("https://files-scanner.internal/scan", {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/octet-stream", "x-files-length": String(input.bytes) },
        body: await input.open(),
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw new Error("Inspection unavailable");
      const answer = await response.json<{ verdict?: unknown; bytes?: unknown }>();
      if (answer?.verdict === "blocked") return "blocked";
      if (answer?.verdict !== "clean" || answer.bytes !== input.bytes) throw new Error("Inspection incomplete");
      return "clean";
    },
  };
}
