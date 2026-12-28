import type { DriveItem } from "../../client/types";
export type EditMode = "text" | "code" | "markdown" | "table";
export type Draft = {
  recovery?: import("@admetos/contracts").DraftSummary;
  mode: EditMode;
  name: string;
  text: string;
  item?: DriveItem;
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
