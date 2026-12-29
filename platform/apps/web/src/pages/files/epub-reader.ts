import type { BookResult } from "./epub-data";
import { localReader } from "./local-reader";
import script from "./epub.worker.ts?worker&url";

export const { warm: warmBook, read: readBook } = localReader<BookResult>(
  script,
  "Files EPUB text",
  "Files couldn’t read this publication. Open the original in a compatible reader.",
);
