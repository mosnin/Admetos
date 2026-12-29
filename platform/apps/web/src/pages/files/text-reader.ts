import type { Notebook } from "./notebook-data";
import type { Token } from "marked";
import type { Fragment, TextRequest } from "./text.worker";
import formatter from "./text.worker.ts?worker&url";
import html from "./static-page.worker.ts?worker&url";
import type { Diagram } from "./static-vector";
import { localReader } from "./local-reader";

// The same deadline and network policy apply to cold and preloaded readers.
// Only text and tokens cross the boundary for Markdown and source code.
export const { warm: warmText, read: readTextTokens } = localReader<{ tokens: Token[] | Fragment[]; notebook?: Notebook }, TextRequest>(
  formatter,
  "Files text formatting",
  "Text formatting unavailable.",
  undefined,
  3000,
);
export const { warm: warmHtml, read: readHtml } = localReader<{ body: string; diagram?: Diagram }, { html: string } | { svg: string }>(
  html,
  "Files static page",
  "Static preview unavailable.",
  undefined,
  4000,
);
