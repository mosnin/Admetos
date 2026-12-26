/** Native textarea offsets are UTF-16 indices. Return one contiguous edit
 * and the selection that should still be active afterwards. */
export interface Replacement {
  from: number;
  to: number;
  value: string;
  selection: [number, number];
}

const inline = { bold: "**", italic: "_", strike: "~~", code: "`" };
const prefixes = { title: "# ", heading: "## ", bullet: "- ", task: "- [ ] ", quote: "> " };
export type Format = keyof typeof inline | keyof typeof prefixes | "link";

export function markdownEdit(command: Format, text: string, start: number, end: number): Replacement {
  const selected = text.slice(start, end);
  if (command === "link") {
    const label = selected || "Link";
    const value = "[" + label + "](https://)";
    return { from: start, to: end, value, selection: [start + label.length + 3, start + value.length - 1] };
  }
  if (command in inline) {
    const marker = inline[command as keyof typeof inline];
    const size = marker.length;
    if (start >= size && text.slice(start - size, start) === marker && text.slice(end, end + size) === marker) {
      return { from: start - size, to: end + size, value: selected, selection: [start - size, end - size] };
    }
    if (selected.length >= size * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
      return { from: start, to: end, value: selected.slice(size, -size), selection: [start, end - size * 2] };
    }
    return { from: start, to: end, value: marker + selected + marker, selection: [start + size, end + size] };
  }

  // A selection ending on the next line should apply to the highlighted rows only.
  const from = start ? text.lastIndexOf("\n", start - 1) + 1 : 0;
  const nextLine = text.indexOf("\n", end);
  const to = selected.endsWith("\n") ? end - 1 : nextLine < 0 ? text.length : nextLine;
  const prefix = prefixes[command as keyof typeof prefixes];
  const lines = text.slice(from, to).split("\n");
  const active = lines.every((line) => line.startsWith(prefix));
  const value = lines
    .map((line) => {
      if (active) return line.slice(prefix.length);
      if (line.startsWith(prefix)) return line;
      if (command === "heading" || command === "title") return prefix + line.replace(/^#{1,6} /, "");
      if (command === "task") return prefix + line.replace(/^[-*+] /, "");
      return prefix + line;
    })
    .join("\n");
  const caret = Math.min(from + value.length, Math.max(from, start + value.length - (to - from)));
  return { from, to, value, selection: start === end ? [caret, caret] : [from, from + value.length] };
}

/** Prefer a native undo step. setRangeText is the browser fallback for
 * platforms without insertText support. No HTML is executed or inserted. */
export function replaceText(field: HTMLTextAreaElement, edit: Replacement): string {
  field.focus({ preventScroll: true });
  field.setSelectionRange(edit.from, edit.to);
  if (!document.execCommand?.("insertText", false, edit.value)) {
    field.setRangeText(edit.value, edit.from, edit.to, "end");
  }
  field.setSelectionRange(...edit.selection);
  return field.value;
}
