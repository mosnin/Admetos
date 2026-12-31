import type { FileRecipient, FileReference, FolderReference, PickConstraints } from "@admetos/contracts";
import { defaultApp, fileId, folderId, grantId, id, origin, validReference } from "./references.js";

// This browser entry also runs as a standalone ES module in products
// without a bundler. The picker server independently checks these limits.
export function validatePickerRules(input: PickConstraints) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !["accept", "maxBytes", "maxTotalBytes", "maxFiles", "writable"].includes(k)) ||
    (input.writable !== undefined && typeof input.writable !== "boolean")
  )
    throw new TypeError("Invalid file rules");
  if (
    input.accept !== undefined &&
    (!Array.isArray(input.accept) ||
      !input.accept.length ||
      input.accept.length > 32 ||
      input.accept.some(
        (t) => typeof t !== "string" || t.length > 100 || !/^(?:\.[a-zA-Z0-9_-]{1,24}|[a-zA-Z0-9.+-]+\/(?:\*|[a-zA-Z0-9.+-]+))$/.test(t),
      ))
  )
    throw new TypeError("Invalid file types");
  for (const value of [input.maxBytes, input.maxTotalBytes])
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new TypeError("Invalid byte limit");
  if (input.maxFiles !== undefined && (!Number.isInteger(input.maxFiles) || input.maxFiles < 1 || input.maxFiles > 20))
    throw new TypeError("Choose up to 20 files");
  return input;
}
export function matchesPicker(file: Pick<FileReference, "name" | "bytes" | "mediaType">, rules: PickConstraints) {
  const type = file.mediaType.split(";")[0]!.trim().toLowerCase();
  return (
    file.bytes <= (rules.maxBytes ?? Infinity) &&
    (!rules.accept ||
      rules.accept.some((value) => {
        const match = value.toLowerCase();
        return match.startsWith(".")
          ? file.name.toLowerCase().endsWith(match)
          : match.endsWith("/*")
            ? type.startsWith(match.slice(0, -1))
            : type === match;
      }))
  );
}
export interface PickerOptions {
  /** The OAuth application's manifest id and the signed-in Admetos workspace id. */
  app: string;
  workspace: string;
  /** reference uses the person's grant. copy targets a drive:app installation. */
  mode?: Exclude<FileRecipient["mode"], "folder">;
  /** Checked in the picker, on confirmation and on receipt. */
  rules?: PickConstraints;
  initialFolder?: string;
  query?: string;
  /** These IDs are suggestions. The user reviews every item before sending. */
  selected?: string[];
  webOrigin?: string;
  signal?: AbortSignal;
}

export interface SelectionResult {
  files: FileReference[];
  failed: { id: string; error: string }[];
}

/** Call from a click handler. A closed or cancelled picker resolves to null.
 * The opener checks the sending window, target origin and one-use request. */
export async function pickFile(options: PickerOptions): Promise<FileReference | null> {
  return openPicker(options, "file") as Promise<FileReference | null>;
}
export async function pickFiles(options: PickerOptions): Promise<SelectionResult | null> {
  return openPicker(options, "files") as Promise<SelectionResult | null>;
}
export async function pickFolder(options: Omit<PickerOptions, "mode" | "selected">): Promise<FolderReference | null> {
  return openPicker(options, "folder") as Promise<FolderReference | null>;
}
type PickerResult = FileReference | SelectionResult | FolderReference | null;
async function openPicker(options: PickerOptions, kind: "file" | "folder" | "files"): Promise<PickerResult> {
  const { app, workspace, signal } = options;
  const mode = kind === "folder" ? "folder" : (options.mode ?? "reference");
  const rules = validatePickerRules({ ...options.rules, maxFiles: kind === "files" ? (options.rules?.maxFiles ?? 10) : 1 });
  signal?.throwIfAborted();
  const recipient = origin(window.location.origin);
  const webOrigin = origin(options.webOrigin ?? defaultApp);
  if (
    !/^[a-z][a-z0-9-]{1,39}$/.test(app) ||
    !/^org_[a-zA-Z0-9_-]{1,128}$/.test(workspace) ||
    !["copy", "reference", "folder", "grant"].includes(mode)
  )
    throw new TypeError("Invalid Files picker options");
  const request = crypto.randomUUID();
  const url = new URL("/files", webOrigin);
  url.search = new URLSearchParams({ pick: mode, app, workspace, request, origin: recipient }).toString();
  if (kind === "files") url.searchParams.set("multiple", "1");
  if (options.rules || kind !== "file" || mode === "grant") url.searchParams.set("rules", JSON.stringify(rules));
  if (options.initialFolder) url.searchParams.set("folder", id(options.initialFolder, "folder"));
  if (options.query?.trim()) url.searchParams.set("q", options.query.trim().slice(0, 200));
  if (options.selected?.length)
    url.searchParams.set(
      "suggest",
      options.selected
        .slice(0, rules.maxFiles)
        .map((value) => id(value, "file"))
        .join(","),
    );
  const popup = window.open(url.href, "_blank", "popup,width=1050,height=760");
  if (!popup) throw new Error("Allow pop-ups to choose a file");
  return new Promise((resolve, reject) => {
    let finished = false;
    const end = (file: PickerResult, error?: unknown) => {
      if (finished) return;
      finished = true;
      clearInterval(poll);
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      signal?.removeEventListener("abort", abort);
      if (!popup.closed) popup.close();
      if (error) reject(error);
      else resolve(file);
    };
    const receive = (e: MessageEvent) => {
      if (e.origin !== webOrigin || e.source !== popup) return;
      const data = e.data;
      if (
        data?.type !== "admetos.files.selection" ||
        data.request !== request ||
        data.app !== app ||
        data.workspace !== workspace ||
        data.mode !== mode
      )
        return;
      const valid = (value: unknown): value is FileReference => {
        if (!validReference(value) || (value.workspace && value.workspace !== workspace) || !matchesPicker(value, rules)) return false;
        const grant = value.grant;
        return mode === "grant"
          ? !!grant && grantId.test(grant.id) && ["read", "edit"].includes(grant.action) && Number.isFinite(Date.parse(grant.expiresAt))
          : grant === undefined;
      };
      if (data.canceled === true) return end(null);
      if (kind === "folder") {
        const f = data.folder;
        if (
          f &&
          typeof f.name === "string" &&
          folderId.test(f.id) &&
          f.urn === "urn:admetos:drive:folder:" + f.id &&
          f.workspace === workspace &&
          typeof f.writable === "boolean" &&
          (!rules.writable || f.writable)
        )
          end(f);
      } else if (kind === "files") {
        const { files, failed } = data;
        if (
          !Array.isArray(files) ||
          !Array.isArray(failed) ||
          !files.length ||
          files.length + failed.length > rules.maxFiles! ||
          !files.every(valid) ||
          new Set(files.map((f) => f.id)).size !== files.length ||
          !failed.every((f) => f && fileId.test(f.id) && typeof f.error === "string") ||
          files.reduce((n, f) => n + f.bytes, 0) > (rules.maxTotalBytes ?? Infinity)
        )
          return;
        end({ files, failed });
      } else if (data.file === null || (valid(data.file) && data.file.bytes <= (rules.maxTotalBytes ?? Infinity))) end(data.file);
    };
    const abort = () => end(null, signal?.reason ?? new DOMException("Cancelled", "AbortError"));
    const poll = setInterval(() => {
      if (popup.closed) end(null);
    }, 600);
    const timeout = setTimeout(() => end(null, new Error("The Files picker timed out")), 15 * 60 * 1000);
    signal?.addEventListener("abort", abort, { once: true });
    window.addEventListener("message", receive);
  });
}
