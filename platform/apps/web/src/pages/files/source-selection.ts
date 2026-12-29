import type { FilePosition } from "@admetos/collab/files";
import type { ChangeDesc } from "@codemirror/state";
export type SourceRange = NonNullable<FilePosition["source"]>;

// Live editing works in UTF-16 coordinates without a leading UTF-8
// signature or CRLF pairs. Downloads and saves still use the source bytes.
export const normalizedSource = (text: string) => text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
const bisects = (text: string, i: number) =>
  i > 0 && i < text.length && /[\uD800-\uDBFF]/.test(text[i - 1]!) && /[\uDC00-\uDFFF]/.test(text[i]!);
export function validSource(text: string, span: SourceRange) {
  return (
    Number.isInteger(span.from) &&
    span.from >= 0 &&
    Number.isInteger(span.to) &&
    span.to <= text.length &&
    span.to > span.from &&
    span.to - span.from <= 65536 &&
    !bisects(text, span.from) &&
    !bisects(text, span.to)
  );
}

/** Convert a selection across any number of Prism text nodes into plain
 * offsets. Disallow selections extending into the line gutter or a panel. */
export function sourceSelection(element: HTMLElement, text: string): SourceRange | undefined {
  const selection = element.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return;
  const value = range.toString();
  if (!value.trim() || value.length > 65536 || element.textContent !== text) return;
  const before = range.cloneRange();
  before.selectNodeContents(element);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length;
  const result = { from, to: from + value.length };
  if (validSource(text, result) && text.slice(from, result.to) === value) return result;
}

/** Deleted, substituted and newly inserted source must never inherit a
 * neighbouring comment, even when the replacement has the same length. */
export function retainedRange(change: ChangeDesc | undefined, range: SourceRange): SourceRange | undefined {
  if (!change || range.to <= range.from || range.from < 0 || range.to > change.length) return;
  let found: SourceRange | undefined;
  change.iterGaps((before, after, length) => {
    if (range.from >= before && range.to <= before + length) found = { from: after + range.from - before, to: after + range.to - before };
  });
  return found;
}
