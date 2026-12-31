import { packedType, streamLimit, streamType } from "./archive-path";
import type { DriveItem, DriveUsageView } from "../../client/types";
import { designType, displayBytes, extension, format, limits, MiB, pdfViewLimit } from "./formats";

export type Family = { name: string; types: string; preview: string; search: string; edit: string; output: string };
const text = "Workspace index up to 8 MiB · Find inside the open file for later text";
const office = "Extracted text from eligible packages up to 20 MiB";
const names = "Name and description";
const original = "Original";
const legend = (name: string, types: string, preview: string, search: string, edit: string, output = original): Family => ({
  name,
  types,
  preview,
  search,
  edit,
  output,
});

export function fileSupport({ renderer, ocr }: Pick<DriveUsageView, "renderer" | "ocr"> = {}) {
  const pages = renderer ? " · Page layout when available" : "";
  const pdf = renderer ? " · PDF when available" : "";
  return {
    text: legend(
      "Plain text",
      "TXT, README, SRT, VTT",
      "UTF-8 · Paged above 4 MiB",
      text,
      "Text and subtitles. Comment on a selection. Edit TXT together up to 128 KiB.",
      "Original · Text",
    ),
    markdown: legend(
      "Markdown",
      "MD, Markdown, MDX",
      "Formatted or source · Paged text above 4 MiB",
      text,
      "Shortcuts and source comments. Edit MD and Markdown together up to 128 KiB.",
      "Original · Markdown",
    ),
    code: legend(
      "Code and data",
      "JS, TS, PY, SQL, YAML, JSON, XML, CSS and more",
      "Source with language highlighting · Paged text above 4 MiB",
      text,
      "Edit with line numbers, indentation, wrap, find and replace. Select text to comment in preview. Code stays inert.",
    ),
    notebook: legend(
      "Jupyter notebooks",
      "IPYNB",
      "Cells and saved outputs · Version 4, up to 4 MiB and 500 cells. Larger files open as paged source.",
      "Filter cells by text or type · Find in JSON source",
      "Edit JSON source only. No code runs. Interactive outputs and external resources stay off.",
    ),
    html: legend(
      "Web pages",
      "HTML, HTM",
      "Paged text above 4 MiB. Optional static HTML up to 1 million characters",
      text,
      "Source without execution",
    ),
    vector: legend(
      "Vector drawings",
      "SVG",
      "Source and optional static drawing up to 1,048,576 characters · Paged text above 4 MiB",
      "Name and description · Find in source",
      "Edit source. The drawing shows supported shapes, gradients and text. Effects, scripts, animation and linked images stay off.",
    ),
    table: legend(
      "Delimited text",
      "CSV, TSV",
      "Grid up to 8 MiB, 10,000 rows, 256 columns and 150,000 cells · Paged text above 8 MiB",
      text,
      "Sort, filter and edit complete tables",
      "Original · Delimited text",
    ),
    doc: legend(
      "Word documents",
      "DOCX, DOTX, DOCM, ODT",
      "Text and tables · 24 MiB" + pages,
      office,
      "Edit simple DOCX text or a copy. Files documents support images, links, tables and headings.",
      "Original · DOCX · Text" + pdf,
    ),
    sheet: legend(
      "Workbooks",
      "XLSX, XLSM, XLTX, ODS",
      "Worksheets and cached values · 24 MiB" + pages,
      office,
      "Edit simple values or analyze a copy. Files workbooks support formulas, rules, charts and summary tables.",
      "Original · XLSX · CSV per sheet" + pdf,
    ),
    slides: legend(
      "Presentations",
      "PPTX, PPTM, ODP",
      "Slide text and native presentations · 24 MiB" + pages,
      office,
      "Edit simple PPTX text or a copy. Files presentations support editable layers, pictures and speaker notes.",
      "Original · PPTX · Text" + pdf,
    ),
    epub: legend(
      "EPUB books",
      "EPUB",
      "Text in chapter order · 24 MiB, 500 sections, 12 MiB expanded text and metadata. No images or protected editions.",
      "Name and description · Find across readable chapters",
      "Read only. Change text size, select a chapter or return to your last chapter.",
    ),
    iwork: legend(
      "Apple documents",
      "PAGES, NUMBERS, KEY",
      "Saved preview in a single package · PDF up to 16 MiB or one JPEG or PNG up to 8 MiB. Larger originals load in parts.",
      names,
      "Read only. Open the original in Pages, Numbers or Keynote for the complete document.",
    ),
    message: legend(
      "Saved email",
      "EML, message/rfc822",
      "Plain text and message headers · 16 MiB, 100 attachments. No tracking images or remote content.",
      "Name, description and eligible UTF-8 source up to 8 MiB. Find searches the decoded body.",
      "Read only. Inspect attachments and save a private copy when permitted.",
      "Original · Attachments",
    ),
    legacy: legend(
      "Legacy Office",
      "DOC, PPT, XLS, RTF",
      renderer ? "Layout conversion when available · 24 MiB" : "Download to open",
      names,
      "In a compatible app",
      "Original" + pdf,
    ),
    pdf: legend(
      "PDF",
      "PDF",
      "Pages, outline and find · 256 MiB with online page loading above 48 MiB",
      "Embedded text up to 20 MiB" + (ocr ? " · Recognize scans from Details (first 8 pages)" : ""),
      "Comment. Fill supported forms, draw and highlight up to 48 MiB",
    ),
    design: legend(
      "Photoshop documents",
      "PSD",
      renderer ? "Saved RGB composite when available · 24 MiB. No layer editing." : "Download to open",
      names,
      "Open the original in a compatible design app to edit layers",
    ),
    image: legend(
      "Images",
      "PNG, JPEG, WEBP, GIF, AVIF, BMP, HEIC, TIFF",
      renderer ? "Zoom, rotate and play slideshows · HEIC, HEIF, AVIF and first-page TIFF fallback up to 24 MiB" : "Zoom, rotate and play slideshows · browser codec required",
      ocr ? "Recognize text from Details in supported images up to 20 MiB" : names,
      "Region comments",
    ),
    audio: legend(
      "Audio",
      "MP3, WAV, OGG, FLAC, M4A, OPUS",
      "Playback · browser codec required",
      "Added captions",
      "Captions and timed comments",
      "Original · WebVTT",
    ),
    video: legend(
      "Video",
      "MP4, WEBM, MOV, MKV, AVI, M4V, OGV",
      "Playback · browser codec required" + (renderer ? ". Compatible MP4 preview, Auto, 480p and 240p up to 128 MiB and 4 minutes" : ""),
      "Added captions",
      "Captions and timed comments",
      "Original · WebVTT",
    ),
    tar: legend(
      "TAR and gzip archives",
      "TAR, TGZ, TAR.GZ, GZ",
      "TAR up to 64 MiB. Gzip up to 32 MiB compressed and 64 MiB expanded. Up to 10,000 entries and two nested levels.",
      names,
      "Inspect and extract selected regular files and folders to a private location",
      "Original · Eligible entries up to 24 MiB",
    ),
    packed: legend(
      "7Z, RAR and compressed archives",
      "7Z, RAR, XZ, BZ2, TAR.XZ, TAR.BZ2, TXZ, TBZ, TBZ2",
      "24 MiB compressed and 64 MiB expanded. Up to 10,000 entries and two nested levels. Encrypted and split archives need another app.",
      names,
      "Inspect and extract selected regular files and folders to a private location",
      "Original · Eligible entries up to 24 MiB",
    ),
    zip: legend(
      "ZIP archives",
      "ZIP",
      "Browse up to 5 GiB, 10,000 entries and an 8 MiB directory. Open files up to 24 MiB and two nested ZIP levels. Larger archives load in parts.",
      names,
      "Extract selected paths privately. Save one larger stored or deflated entry to Files up to your upload limit.",
      "Original · Eligible entries up to 24 MiB",
    ),
    other: legend(
      "Other files",
      "DMG, BIN and other formats",
      "Download to open",
      names,
      "In a compatible app",
    ),
  };
}
export type FamilyKey = keyof ReturnType<typeof fileSupport>;
type Input = Pick<DriveItem, "name" | "kind" | "mediaType">;
export function family(file: Input): FamilyKey {
  const { kind, reader } = format(file);
  const ext = extension(file.name);
  if (file.mediaType === designType || ext === "psd") return "design";
  if (reader === "zip" && packedType(file.name)) return "packed";
  if (reader === "zip" && streamType(file.name)) return "tar";
  if (reader === "office") return kind === "sheet" ? "sheet" : kind === "slides" ? "slides" : "doc";
  if (reader === "download") return /^(doc|xls|ppt|rtf)$/.test(ext) ? "legacy" : "other";
  if (reader === "code" && ext === "ipynb") return "notebook";
  if (reader === "code" && ext === "svg") return "vector";
  if (reader === "code" && /^html?$/.test(ext)) return "html";
  return reader;
}
type Candidate = { name: string; type: string; size: number };
export function previewAdvisory(file: Candidate, usage: DriveUsageView) {
  const probe = { name: file.name, mediaType: file.type, kind: "other" as const };
  const { reader } = format(probe);
  const type = family(probe);
  const cap = type === "legacy" && usage.renderer ? 24 * MiB : type === "tar" || type === "packed" ? streamLimit(file.name) : limits[reader];
  if (usage.maxFileBytes !== undefined && file.size > usage.maxFileBytes)
    return "Exceeds the " + displayBytes(usage.maxFileBytes) + " file limit.";
  if (type === "design") {
    if (!usage.renderer) return "Download to open in a design app. PSD previews require the private renderer.";
    return file.size <= 24 * MiB
      ? "Preview the saved RGB composite when available. Download the original to edit layers."
      : "Download to open. The PSD preview limit is 24 MiB.";
  }
  if (reader==="pdf" && cap && file.size>cap) return file.size<=pdfViewLimit
    ? "Opens online in parts. Form filling and markup are available up to 48 MiB."
    : "Download to open. The PDF preview limit is " + displayBytes(pdfViewLimit) + ".";
  if (cap && file.size > cap && ["text","code","markdown","table"].includes(reader)) return "Opens in read-only text sections above " + displayBytes(cap) + ".";
  if (cap && file.size > cap) return "Download to open. The preview limit is " + displayBytes(cap) + ".";
  if (type === "packed") return "Preview up to 64 MiB expanded. Use a compatible app for protected or split archives.";
  if (reader === "epub") return "Read chapter text without images or external links. Protected books require an authorized reader.";
  if (reader === "iwork") return "Opens the saved PDF or image preview if included. Use the original for the full document.";
  if (reader === "download" && !cap) return "Download to open in a compatible app.";
  if (usage.renderer && file.size <= 24 * MiB && reader === "image" && /^(heic|heif|avif|tiff?)$/.test(extension(file.name)))
    return "A converted preview may be available on this device. Only the first image is converted.";
  if (usage.renderer && file.size <= 128 * MiB && reader === "video" && /^(avi|mkv|mov|m4v|ogv)$/.test(extension(file.name)))
    return "If the original won’t play, try a private MP4 preview for videos up to four minutes.";
  if (/^(avi|mkv|mov|flac|heic|heif|tiff?|m4v)$/.test(extension(file.name)))
    return "Playback or display depends on this device. Download if needed.";
  return null;
}
