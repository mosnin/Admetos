import type { OfflineFiles } from "../../lib/offline-files";
import type { DriveItem } from "../../client/types";
export type EditMode = "text" | "code" | "markdown" | "table";
export type Draft = {
  recovery?: import("@admetos/contracts").DraftSummary;
  mode: EditMode;
  deck?: import("./slides/model").DeckSource;
  writer?: import("./writer/model").WriterSource;
  book?: import("./workbook/model").BookSource;
  name: string;
  text: string;
  item?: DriveItem;
  derived?: { file: string; version: string };
  contentType?: string;
  imported?: "text" | "sheet";
  rows?: string[][];
};

export const defaults: Record<EditMode, [string, string, string]> = {
  text: ["Text file", "Untitled.txt", "text/plain"],
  code: ["Code snippet", "Snippet.js", "text/plain"],
  markdown: ["Document", "Untitled.md", "text/markdown"],
  table: ["Spreadsheet", "Untitled.csv", "text/csv"],
};
export const newDraft = (mode: EditMode): Draft => ({ mode, name: defaults[mode][1], text: "" });

/** Narrow editor contract. The offline host owns permissions and queueing. */
export type OfflineEditing = {
  manager: OfflineFiles;
  revision: number;
  queue: (bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) => Promise<void>;
};
