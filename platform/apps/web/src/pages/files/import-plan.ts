import type { ImportItem, ImportVerdict } from "@admetos/contracts";
import type { AdmetosClient, FilesActor } from "../../client/port";
import type { DriveUsageView } from "../../client/types";
import { MiB, isValidName } from "./formats";
import { fileDigests, MAX_INPUTS, type InputEntry, type InputSet } from "./import-reader";
import { reviewMember } from "./import-stream";

export type Verdict = ImportVerdict | "ready" | "skipped" | "failed" | "linked";
export type ImportRow = {
  source: InputEntry;
  path: string;
  kind: "file" | "folder" | "shortcut" | "metadata";
  state: Verdict;
  format: string;
  digest?: string;
  storageDigest?: string;
  partDigests?: readonly string[];
  known?: boolean;
  same?: string;
  foreign?: boolean;
  hint?: "matched" | "different";
  renamed?: boolean;
  reason?: string;
  target?: ImportRow;
  saved?: ImportItem;
};
export type ImportPlan = { source: InputSet; actor: FilesActor; usage: DriveUsageView; rows: ImportRow[]; ignoredAccounts: number };
export type Preferences = { skipKnown: boolean; includeOthers: boolean; links: boolean };
export type Feedback = (phase: string, current: number, total: number) => void;
type Info = { id?: string; target?: string; email?: string; checksum?: string; pointer?: boolean };
const field = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const id = (x: unknown) => (typeof x === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(x) ? x : undefined);
function hints(input: unknown): Info {
  const r = field(input);
  const owner = field(Array.isArray(r.owners) ? r.owners[0] : r.owner);
  const email = owner.emailAddress ?? owner.email ?? r.ownerEmail;
  const checksum = r.sha256Checksum;
  return {
    id: id(r.id) ?? id(r.doc_id),
    target: id(field(r.shortcutDetails).targetId) ?? id(r.targetId),
    email: typeof email === "string" && email.length < 321 && email.includes("@") ? email.trim().toLowerCase() : undefined,
    checksum: typeof checksum === "string" ? checksum.toLowerCase() : undefined,
    pointer: r.mimeType === "application/vnd.google-apps.shortcut",
  };
}
function skip(row: ImportRow, reason: string) {
  row.state = "skipped";
  row.reason = reason;
}
function format(path: string) {
  switch (path.toLowerCase().split(".").pop()) {
    case "docx":
    case "odt":
      return "Document";
    case "xlsx":
    case "ods":
    case "csv":
      return "Spreadsheet";
    case "pptx":
    case "odp":
      return "Slides";
    case "pdf":
      return "PDF";
    case "gdoc":
    case "gsheet":
    case "gslides":
    case "gform":
    case "gdraw":
    case "gmap":
    case "gsite":
    case "gjam":
      return "Cloud pointer";
    case "gshortcut":
    case "shortcut":
      return "Shortcut";
    default:
      return "Original";
  }
}
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const parentOf = parent;
const fold = (path: string) => path.normalize("NFC").toLowerCase();
function nextPath(path: string, taken: Set<string>) {
  if (!taken.has(fold(path))) return path;
  const name = leaf(path),
    dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
  const stem = name.slice(0, name.length - ext.length);
  const base = path.slice(0, path.length - name.length);
  for (let i = 2; ; i++) {
    const suffix = " (" + i + ")" + ext;
    const clean = stem.slice(0, 255 - suffix.length).replace(/[\ud800-\udbff]$/, "");
    const candidate = base + clean + suffix;
    if (!taken.has(fold(candidate))) return candidate;
  }
}
async function parseJson(source: InputEntry, signal: AbortSignal) {
  if (!source.open || source.bytes > MiB) throw new Error("Metadata too large");
  return JSON.parse(await (await source.open(signal)).text()) as unknown;
}
export async function reviewExport(
  client: AdmetosClient,
  source: InputSet,
  actor: FilesActor,
  email: string,
  signal: AbortSignal,
  feedback: Feedback,
  manifest?: File,
): Promise<ImportPlan> {
  const usage = await client.driveUsage();
  const index = new Map<string, Info>();
  const counts = new Map<string, number>();
  for (const e of source.entries) counts.set(e.path, (counts.get(e.path) ?? 0) + 1);
  if (manifest) {
    if (manifest.size > 4 * MiB) throw new Error("Use a metadata index under 4 MiB.");
    const list = field(JSON.parse(await manifest.text())).files;
    if (!Array.isArray(list) || list.length > MAX_INPUTS) throw new Error("Check the metadata index format.");
    for (const item of list) {
      const path = field(item).path;
      if (typeof path !== "string" || counts.get(path) !== 1 || index.has(path))
        throw new Error("Every metadata path must match exactly one item in this export.");
      index.set(path, hints(item));
    }
  }
  const rows: ImportRow[] = source.entries.map((e) => ({
    source: e,
    path: e.path,
    kind: e.folder ? "folder" : "file",
    format: e.folder ? "Folder" : format(e.path),
    state: "ready",
  }));
  const accounts = new Set<string>();
  // Read only explicit metadata siblings of known files. Unrelated JSON
  // content is a normal file. Never follow URLs or import access grants.
  for (const row of rows) {
    signal.throwIfAborted();
    if (row.source.issue) {
      skip(row, row.source.issue);
      continue;
    }
    const explicit = /\.metadata\.json$/i.test(row.path);
    const target = row.path.replace(/(?:\.metadata)?\.json$/i, "");
    if (target !== row.path && counts.has(target)) {
      if (!explicit) {
        // Keep ordinary JSON even when a file of the same stem exists.
        try {
          const meta = field(await parseJson(row.source, signal));
          const provider =
            meta.kind === "drive#file" ||
            (typeof meta.mimeType === "string" && ("id" in meta || "alternateLink" in meta || "webViewLink" in meta));
          if (!provider) continue;
        } catch {
          signal.throwIfAborted();
          continue;
        }
      }
      row.kind = "metadata";
      row.format = "Metadata";
      if (counts.get(target) !== 1 || counts.get(row.path) !== 1 || index.has(target)) {
        skip(row, "Ambiguous metadata ignored");
        continue;
      }
      try {
        const parsed = hints(await parseJson(row.source, signal));
        if (Object.values(parsed).some(Boolean)) {
          index.set(target, parsed);
          skip(row, "Metadata reviewed locally");
          continue;
        }
      } catch {
        signal.throwIfAborted();
      }
      skip(row, "Unrecognized metadata. Review the original.");
      continue;
    }
  }
  const byId = new Map<string, ImportRow | null>();
  const linkIds = new Map<ImportRow, string>();
  const identical = new Map<string, string>();
  const taken = new Set<string>();
  const dirs = new Map<string, string>();
  const markDirs = (path: string) => {
    const chain = path ? path.split("/") : [];
    let current = "";
    for (const segment of chain) {
      const part = current ? current + "/" + segment : segment;
      const present = dirs.get(fold(part));
      if (present && present !== part) throw new Error("Two folder paths differ only in capitalization. Rename one before importing.");
      dirs.set(fold(part), part);
      taken.add(fold(part));
      if (dirs.size > MAX_INPUTS) throw new Error("Import up to 2,000 directories at a time.");
      current = part;
    }
  };
  for (const row of rows) if (row.state === "ready") markDirs(row.kind === "folder" ? row.path : parent(row.path));
  const folders = new Set<string>();
  for (const [i, row] of rows.entries()) {
    signal.throwIfAborted();
    feedback("Reviewing export", i + 1, rows.length);
    if (row.state !== "ready") continue;
    const { path, source: entry } = row;
    let meta = index.get(path) ?? {};
    if (meta.email) {
      row.foreign = meta.email !== email.toLowerCase();
      row.hint = row.foreign ? "different" : "matched";
      if (row.foreign) accounts.add(meta.email);
    }
    if (meta.id) byId.set(meta.id, byId.has(meta.id) ? null : row);
    if (row.kind === "folder") {
      if (folders.has(path)) skip(row, "Repeated folder");
      folders.add(path);
      continue;
    }
    if (row.format === "Cloud pointer") {
      skip(row, "Export this cloud document as DOCX, XLSX, PPTX, PDF or another file first.");
      continue;
    }
    if (row.format === "Shortcut" || meta.pointer || meta.target) {
      row.kind = "shortcut";
      row.format = "Shortcut";
      try {
        if (!meta.target) meta = hints(await parseJson(entry, signal));
        if (!meta.target) throw new Error();
        linkIds.set(row, meta.target);
      } catch {
        signal.throwIfAborted();
        skip(row, "No local shortcut target");
      }
      continue;
    }
    if ((!entry.open && !entry.stream) || entry.bytes > (usage.maxFileBytes ?? 5 * 1024 ** 3)) {
      skip(row, "Exceeds this account’s upload limit");
      continue;
    }
    try {
      let hashes: { source: string; storage: string };
      if (entry.stream) {
        const checked = await reviewMember(entry.stream, entry.bytes, signal, (count) =>
          feedback("Checking ZIP entry " + (i + 1) + " of " + rows.length, count, entry.bytes),
        );
        row.partDigests = checked.parts;
        hashes = checked;
      } else {
        const file = await entry.open!(signal);
        if (file.size !== entry.bytes) throw new Error();
        hashes = await fileDigests(file, signal);
      }
      const { source: digest, storage } = hashes;
      if (meta.checksum && meta.checksum !== digest) {
        skip(row, "Source checksum mismatch");
        continue;
      }
      row.digest = digest;
      row.storageDigest = storage;
      const prior = identical.get(digest);
      if (prior) {
        row.same = prior;
        if (prior === path) {
          skip(row, "Repeated path and content");
          continue;
        }
      } else identical.set(digest, path);
      row.path = nextPath(path, taken);
      taken.add(fold(row.path));
      row.renamed = row.path !== path;
    } catch {
      signal.throwIfAborted();
      skip(row, "Couldn’t read or verify this entry");
    }
  }
  for (const [item, target] of linkIds) {
    const match = byId.get(target);
    if (!match || match.kind === "shortcut" || match.state !== "ready" || match.path === parent(item.path)) {
      skip(item, "Target missing, ambiguous or unavailable");
      continue;
    }
    item.target = match;
  }
  const ready = rows.filter((r) => r.kind === "file" && r.state === "ready");
  for (let i = 0; i < ready.length; i += 80) {
    signal.throwIfAborted();
    feedback("Comparing private copies", Math.min(i + 80, ready.length), ready.length);
    const batch = ready.slice(i, i + 80);
    const known = await client.files({
      op: "compareImport",
      actor,
      items: batch.map((r) => ({ sha256: r.storageDigest!, bytes: r.source.bytes })),
    });
    if (known.length !== batch.length) throw new Error("Incomplete duplicate check. Try again.");
    batch.forEach((r, j) => {
      r.known = known[j];
    });
  }
  return { source, actor, usage, rows, ignoredAccounts: accounts.size };
}
export function exclusion(row: ImportRow, prefs: Preferences): string {
  if (row.state === "skipped") return row.reason ?? "Skipped";
  if (row.foreign && !prefs.includeOthers) return "Different owner";
  if (row.known && prefs.skipKnown) return "Already in Files";
  if (row.kind === "shortcut" && !prefs.links) return "Shortcut disabled";
  if (row.kind === "shortcut" && (!row.target || exclusion(row.target, prefs))) return "Target excluded";
  return "";
}
export function proposedFolders(rows: ImportRow[]) {
  const paths = new Set<string>();
  for (const entry of rows) {
    let directory = entry.kind === "folder" ? entry.path : parent(entry.path);
    while (directory) {
      if (paths.has(directory)) break;
      paths.add(directory);
      directory = parent(directory);
    }
  }
  return [...paths].sort((a, b) => a.split("/").length - b.split("/").length);
}
export const rootNameValid = (v: string) => isValidName(v) && v.trim() === v;
