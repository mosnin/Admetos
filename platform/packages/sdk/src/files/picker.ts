import type { FileRecipient, FileReference, FolderReference, PickConstraints } from "@admetos/contracts";
import { defaultApp, filesPage, fileId, folderId, grantId, id, origin, validReference } from "./references.js";
import { filesWindow } from "./window.js";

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
      [...input.accept].some(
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
  const url = filesPage(webOrigin);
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
  return filesWindow<PickerResult>({
    purpose: "pick",
    url,
    signal,
    match: { app, workspace, mode, request },
    cancel: null,
    receive(data) {
      if (data.type !== "admetos.files.selection") return;
      if (data.canceled === true) return null;
      if (kind === "folder") return folderChoice(data.folder, workspace, rules);
      const valid = (value: unknown): value is FileReference => {
        if (!validReference(value) || (value.workspace !== undefined && value.workspace !== workspace) || !matchesPicker(value, rules))
          return false;
        if (mode !== "grant") return value.grant === undefined;
        const grant = value.grant;
        return (
          value.workspace === workspace &&
          !!grant &&
          typeof grant.id === "string" &&
          grantId.test(grant.id) &&
          (grant.action === "read" || (grant.action === "edit" && value.tracking === "latest")) &&
          typeof grant.expiresAt === "string" &&
          Number.isFinite(Date.parse(grant.expiresAt))
        );
      };
      if (kind === "files") return batchChoice(data, rules, valid);
      if (data.file === null || (valid(data.file) && data.file.bytes <= (rules.maxTotalBytes ?? Infinity))) return data.file;
    },
  });
}

function folderChoice(value: unknown, workspace: string, rules: PickConstraints): FolderReference | undefined {
  const folder = value as FolderReference | null;
  if (
    folder &&
    typeof folder.id === "string" &&
    folderId.test(folder.id) &&
    folder.urn === "urn:admetos:drive:folder:" + folder.id &&
    typeof folder.name === "string" &&
    folder.workspace === workspace &&
    typeof folder.writable === "boolean" &&
    (!rules.writable || folder.writable)
  )
    return folder;
}

/** Count each requested identity once, even across accepted and rejected
 * items. Iterating entries also checks holes in malformed sparse arrays. */
function batchChoice(
  { files, failed }: Record<string, unknown>,
  rules: PickConstraints,
  valid: (value: unknown) => value is FileReference,
): SelectionResult | undefined {
  if (!Array.isArray(files) || !Array.isArray(failed) || !files.length || files.length + failed.length > rules.maxFiles!) return;
  const seen = new Set<string>();
  let bytes = 0;
  const accepted: FileReference[] = [];
  for (const file of files) {
    if (!valid(file) || seen.has(file.id)) return;
    bytes += file.bytes;
    if (bytes > (rules.maxTotalBytes ?? Infinity)) return;
    seen.add(file.id);
    accepted.push(file);
  }
  const refused: SelectionResult["failed"] = [];
  for (const entry of failed) {
    if (!entry || typeof entry.id !== "string" || !fileId.test(entry.id) || seen.has(entry.id) || typeof entry.error !== "string") return;
    seen.add(entry.id);
    refused.push({ id: entry.id, error: entry.error });
  }
  return { files: accepted, failed: refused };
}
