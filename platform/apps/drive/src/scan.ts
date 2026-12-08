/**
 * The scan hook (ADR 0053 decision 6). Every version is scanned before it
 * can be read by anyone but its uploader: `blocked` is never served, to
 * anyone, and publishes `file.blocked`. The built-in scanner refuses the
 * EICAR test file and executables (Drive is not a way to hand an agent or a
 * colleague a program); an operator puts a real engine behind the same port.
 */
export type ScanVerdict = "clean" | "blocked";

export interface Scanner {
  scan(input: { head: Uint8Array; mediaType: string; bytes: number; text: string | null }): Promise<ScanVerdict>;
}

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const EXECUTABLES = new Set(["application/x-msdownload", "application/x-elf"]);

export const builtinScanner: Scanner = {
  async scan({ head, mediaType, text }) {
    if (EXECUTABLES.has(mediaType)) return "blocked";
    const start = text ?? new TextDecoder().decode(head.subarray(0, 512));
    return start.includes(EICAR) ? "blocked" : "clean";
  },
};
