import type { DriveUploadTicket } from "@admetos/contracts";
import type { DriveBytes, DriveFileInfo, DriveOutcome, DrivePort } from "../src/drive.js";

/**
 * Drive, in memory, as Candor's app token sees it: files in Candor's app
 * space (or, to test refusals, elsewhere), each with a scan state, a trash
 * flag and a current version. Every call is recorded. It can be switched
 * off (`down`) to stand for Drive not answering.
 */
export interface FakeFile {
  id: string;
  org: string;
  versionId: string;
  scan: "pending" | "clean" | "blocked";
  trashed: boolean;
  space: "candor" | "workspace" | "other-app";
  mediaType: string;
  data: Uint8Array;
}

let seq = 0;
const pad = (n: number, len = 20) => String(n).padStart(len, "0");

export function fakeDrive() {
  const files = new Map<string, FakeFile>();
  const calls: { op: string; org: string; fileId?: string; versionId?: string }[] = [];
  /** `uploadScan`: the scan state a file uploaded through the port starts in (Drive scans asynchronously). */
  const state: { down: boolean; uploadScan?: FakeFile["scan"] } = { down: false };

  const failure = <T>(code: "not_found" | "blocked" | "conflict" | "unavailable", message = code): DriveOutcome<T> => ({ ok: false, code, message });
  const info = (f: FakeFile): DriveFileInfo => ({
    id: f.id,
    urn: `urn:admetos:drive:file:${f.id}`,
    versionId: f.versionId,
    scan: f.scan,
    trashed: f.trashed,
    inCandorSpace: f.space === "candor",
    mediaType: f.mediaType,
    bytes: f.data.length,
  });
  /** What Drive answers Candor's token: only files in its org, and (for a machine token) nothing outside its own space. */
  const visible = (org: string, id: string) => {
    const f = files.get(id);
    return f && f.org === org && f.space !== "other-app" ? f : null;
  };

  const port: DrivePort = {
    async startUpload(org, input) {
      calls.push({ op: "startUpload", org });
      if (state.down) return failure("unavailable");
      const ticket: DriveUploadTicket = { uploadId: `upl_${pad(++seq)}`, url: `https://drive.test/v1/uploads/upl_${pad(seq)}`, token: `dut_${"x".repeat(32)}`, partBytes: 8 * 1024 * 1024, parts: Math.max(1, Math.ceil(input.bytes / (8 * 1024 * 1024))), expiresAt: "2026-12-20T00:00:00.000Z" };
      return { ok: true, value: ticket };
    },
    async upload(org, input) {
      calls.push({ op: "upload", org });
      if (state.down) return failure("unavailable");
      const f = add({ org, data: input.data, mediaType: input.mediaType ?? "application/octet-stream", scan: state.uploadScan ?? "clean" });
      return { ok: true, value: info(f) };
    },
    async file(org, fileId) {
      calls.push({ op: "file", org, fileId });
      if (state.down) return failure("unavailable");
      const f = visible(org, fileId);
      return f ? { ok: true, value: info(f) } : failure("not_found");
    },
    async read(org, fileId, versionId) {
      calls.push({ op: "read", org, fileId, versionId });
      if (state.down) return failure("unavailable");
      const f = visible(org, fileId);
      if (!f) return failure("not_found");
      if (f.scan === "blocked") return failure("blocked");
      if (f.scan !== "clean" || f.trashed) return failure("not_found");
      if (f.versionId !== versionId) return failure("conflict");
      const bytes: DriveBytes = { body: new Blob([f.data as Uint8Array<ArrayBuffer>]).stream(), mediaType: f.mediaType, bytes: f.data.length, versionId };
      return { ok: true, value: bytes };
    },
    async remove(org, fileId) {
      calls.push({ op: "remove", org, fileId });
      if (state.down) return failure("unavailable");
      const f = visible(org, fileId);
      if (!f) return failure("not_found");
      f.trashed = true;
      return { ok: true, value: null };
    },
  };

  function add(opts: Partial<Omit<FakeFile, "data">> & { org: string; data?: Uint8Array | string }): FakeFile {
    const id = opts.id ?? `fil_${pad(++seq)}`;
    const data = typeof opts.data === "string" ? new TextEncoder().encode(opts.data) : (opts.data ?? new TextEncoder().encode("%PDF-1.7 report"));
    const f: FakeFile = { id, org: opts.org, versionId: opts.versionId ?? `ver_${pad(++seq)}`, scan: opts.scan ?? "clean", trashed: opts.trashed ?? false, space: opts.space ?? "candor", mediaType: opts.mediaType ?? "application/pdf", data };
    files.set(id, f);
    return f;
  }

  /** A new version of a file, as a person uploading a replacement makes. */
  function version(id: string, data: string, scan: FakeFile["scan"] = "clean") {
    const f = files.get(id)!;
    f.versionId = `ver_${pad(++seq)}`;
    f.data = new TextEncoder().encode(data);
    f.scan = scan;
    return f;
  }

  return { port, files, calls, state, add, version, urn: (f: FakeFile) => `urn:admetos:drive:file:${f.id}` };
}

export type FakeDrive = ReturnType<typeof fakeDrive>;
