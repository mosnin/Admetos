import { streamLimit, streamType } from "./archive-path";
import type { DriveItem } from "../../client/types";

export const names = {
  folder: "Folders",
  document: "Documents",
  sheet: "Spreadsheets",
  slides: "Presentations",
  pdf: "PDFs",
  image: "Images",
  video: "Videos",
  audio: "Audio",
  code: "Code",
  zip: "Archives",
  other: "Other files",
};
export type Kind = keyof typeof names;
export type Reader = "text" | "markdown" | "code" | "table" | "office" | "pdf" | "audio" | "video" | "image" | "zip" | "message" | "iwork" | "epub" | "download";
export type Format = { kind: Kind; reader: Reader; label: string };
export const MiB = 1024 ** 2;
export const designType = "image/vnd.adobe.photoshop";
// PDF.js keeps a document-sized address space, even in range mode.
// Keep form and annotation workers on the smaller in-memory limit below.
export const pdfViewLimit = 256 * MiB;
export const limits: Partial<Record<Reader, number>> = {
  text: 4 * MiB,
  markdown: 4 * MiB,
  code: 4 * MiB,
  table: 8 * MiB,
  office: 24 * MiB,
  message: 16 * MiB,
  iwork: 5 * 1024 * MiB,
  epub: 24 * MiB,
  pdf: 48 * MiB,
  zip: 5 * 1024 * MiB,
};
export const extension = (name: string) => (name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : "");
export function protectedOffice(name: string, data: ArrayBuffer) {
  if (!/^(docx|xlsx|pptx)$/.test(extension(name)) || data.byteLength < 512 || data.byteLength > limits.office!) return false;
  const bytes = new Uint8Array(data);
  return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((n,i)=>bytes[i]===n);
}
const code = new Set(
  "js cjs mjs jsx ts tsx mts cts py pyw java php sh zsh fish rb swift scala r rs go c cc cpp h hpp cs json jsonl ndjson yaml yml sql toml xml css scss less sass html htm vue svelte astro kt kts dart lua pl ex exs erl hs groovy bash graphql gql proto log ini env conf properties tex clj ps1 ipynb diff patch".split(
    " ",
  ),
);

/** Names guide local parsing only. The server decides which bytes may ever
 * render inline. For example an SVG is source text, never an injected DOM. */
export function format(file: Pick<DriveItem, "kind" | "name" | "mediaType">): Format {
  const ext = extension(file.name);
  const mime = file.mediaType?.split(";")[0]?.toLowerCase() ?? "";
  const label = ext.toUpperCase();
  const typed = (kind: Kind, reader: Reader, fallback: string): Format => ({
    kind,
    reader,
    label: label.length > 0 && label.length <= 6 ? label : fallback,
  });
  if (file.kind === "folder") return { kind: "folder", reader: "download", label: "Folder" };
  if (mime === "application/x-age") return {kind:"other",reader:"download",label:"Encrypted"};
  if (ext === "eml" || mime === "message/rfc822") return typed("document", "message", "EML");
  if (mime === "image/svg+xml" || ext === "svg") return typed("code", "code", "SVG");
  if (mime === "application/pdf" || ext === "pdf") return { kind: "pdf", reader: "pdf", label: "PDF" };
  if (mime.startsWith("image/") || /^(png|jpe?g|webp|gif|avif|bmp|ico|heic|heif|tiff?)$/.test(ext) || file.kind === "image")
    return typed("image", "image", "Image");
  if (mime.startsWith("audio/") || /^(mp3|wav|m4a|aac|opus|ogg|flac|weba)$/.test(ext)) return typed("audio", "audio", "Audio");
  if (mime.startsWith("video/") || /^(mp4|webm|mov|avi|m4v|mkv|ogv)$/.test(ext)) return typed("video", "video", "Video");
  if (/^(xlsx|xlsm|xltx|ods)$/.test(ext)) return typed("sheet", "office", "Sheet");
  if (/^(docx|docm|dotx|odt)$/.test(ext)) return typed("document", "office", "Doc");
  if (/^(pptx|pptm|odp)$/.test(ext)) return typed("slides", "office", "Slides");
  if (ext === "epub" || mime === "application/epub+zip") return typed("document", "epub", "EPUB");
  if (ext === "pages") return typed("document", "iwork", "Pages");
  if (ext === "numbers") return typed("sheet", "iwork", "Numbers");
  if (ext === "key") return typed("slides", "iwork", "Keynote");
  if (ext === "xls") return typed("sheet", "download", "Sheet");
  if (/^(doc|rtf)$/.test(ext)) return typed("document", "download", "Doc");
  if (ext === "ppt") return typed("slides", "download", "Slides");
  if (streamType(file.name)) return typed("zip", "zip", "Archive");
  if (mime === "application/zip" || ext === "zip") return typed("zip", "zip", "ZIP");
  if (/^(csv|tsv)$/.test(ext) || /^text\/(csv|tab-separated-values)$/.test(mime)) return typed("sheet", "table", "Sheet");
  if (
    code.has(ext) ||
    file.kind === "code" ||
    /json|javascript|typescript|text\/html/.test(mime) ||
    /^(Dockerfile|Makefile|Gemfile)$/i.test(file.name)
  )
    return typed("code", "code", "Code");
  if (/^(md|markdown|mdx)$/.test(ext) || mime === "text/markdown") return typed("document", "markdown", "MD");
  if (mime.startsWith("text/") || /^(txt|text|srt|vtt|readme)$/.test(ext) || file.kind === "document") return typed("document", "text", "Text");
  return typed("other", "download", "File");
}

const mediaType = /^(image\/(?:png|jpe?g|webp|gif|bmp|avif|tiff|heic|heif|x-icon)|audio\/[\w.+-]+|video\/[\w.+-]+)$/i;
export function offlineMedia(mime?: string | null) {
  return mime && mediaType.test(mime) ? mime : undefined;
}
export function offlineDownloadOnly(item: Pick<DriveItem, "kind" | "name" | "mediaType" | "sizeBytes">) {
  const { reader } = format(item);
  if (reader === "image" || reader === "audio" || reader === "video") return !offlineMedia(item.mediaType);
  if (reader === "download") return true;
  if (reader === "text" || reader === "code" || reader === "markdown" || reader === "table") return false;
  const cap = reader === "zip" ? streamLimit(item.name) : limits[reader];
  return cap !== undefined && (item.sizeBytes ?? 0) > cap;
}

export { isValidName, displayBytes } from "../../lib/file-format";

export const fileLink = (item: DriveItem) =>
  "/files?" + new URLSearchParams(item.kind === "folder" ? { folder: item.id } : { item: item.urn }).toString();

export type SortKey = "name" | "updated" | "size" | "type" | "default";
export function sortItems(items: DriveItem[], key: SortKey, ascending: boolean, mixed = false) {
  if (key === "default") return items;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const compare = (a: DriveItem, b: DriveItem) =>
    key === "name"
      ? collator.compare(a.name, b.name)
      : key === "size"
        ? (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0)
        : key === "type"
          ? collator.compare(format(a).kind, format(b).kind)
          : (a.trashedAt ?? a.updatedAt).localeCompare(b.trashedAt ?? b.updatedAt);
  return [...items].sort(
    (a, b) => (!mixed && Number(b.kind === "folder") - Number(a.kind === "folder")) || (ascending ? 1 : -1) * compare(a, b) || collator.compare(a.name, b.name),
  );
}
