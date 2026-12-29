import type { FilePosition } from "@admetos/collab/files";
import { splitMentions } from "@admetos/collab/mentions";
import { columnLabel } from "./table";
import { commentParts } from "./comment-links";

export function duration(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const h = Math.floor(seconds / 3600),
    m = Math.floor(seconds / 60) % 60,
    s = Math.floor(seconds) % 60;
  return [h || null, h ? String(m).padStart(2, "0") : String(m), String(s).padStart(2, "0")].filter((v) => v !== null).join(":");
}

export function positionLabel(p: FilePosition, slides: boolean) {
  const parts: string[] = [];
  if (p.page) parts.push((slides || p.surface === "slide" ? "Slide " : "Page ") + p.page);
  if (p.timeMs !== undefined) parts.push(duration(p.timeMs / 1000));
  if (p.paragraph) parts.push("Paragraph " + p.paragraph);
  if (p.cell) parts.push("Sheet " + (p.cell.tab + 1) + " · " + columnLabel(p.cell.column) + (p.cell.row + 1));
  if (p.source) parts.push("Selected text");
  if (p.region) parts.push("Marked area");
  return parts.join(" · ");
}

export function plainComment(body: string) {
  const { text, links } = commentParts(body);
  const note = splitMentions(text)
    .map((part) => ("text" in part ? part.text : "@" + part.name))
    .join("");
  return links.length ? [note, links.length === 1 ? "1 linked file" : links.length + " linked files"].filter(Boolean).join(" · ") : note;
}

// The list exposes every individual comment. Fit nearby marks into a
// single touch target and let successive activations cycle through them.
export function timelineGroups(times: number[], lengthMs: number, width: number) {
  const groups: { pct: number; indices: number[] }[] = [];
  if (!Number.isFinite(lengthMs) || lengthMs <= 0 || width <= 0) return groups;
  for (const [i, ms] of times.entries()) {
    if (!Number.isFinite(ms) || ms < 0 || ms > lengthMs) continue;
    const pct = (ms * 100) / lengthMs;
    const before = groups.at(-1);
    if (before && (pct - before.pct) * width < 3600) before.indices.push(i);
    else groups.push({ pct, indices: [i] });
  }
  return groups;
}
