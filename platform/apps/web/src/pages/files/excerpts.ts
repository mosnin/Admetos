import type { CitationRefs, CitedFile, SourcePassage } from "@admetos/contracts";
import { linkPath } from "./attachments";
import { locationLabel } from "./citation";

export function citation(workspace: string, source: CitedFile, p: SourcePassage) {
  const at = !p.location && p.line && source.kind !== "text" ? undefined : p;
  return linkPath({ id: source.id, workspace, version: source.version, at });
}

export function citationRefs(sources: CitedFile[]): CitationRefs {
  return sources.map(({ id, version, passages }) => {
    const tracks = passages.flatMap((p) =>
      p.language && p.trackRevision && p.trackStamp ? [{ language: p.language, revision: p.trackRevision, stamp: p.trackStamp }] : [],
    );
    return { id, version, ...(tracks.length ? { tracks } : {}) };
  });
}

// Source names, worksheet names and quoted code are untrusted Markdown.
// Literal spans and indented code preserve text without activating links,
// images, formatting or instructions embedded in the source.
function literal(text: string) {
  const bar = String.fromCharCode(96);
  const length = 1 + Math.max(0, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length));
  const pad = bar.repeat(length);
  return pad + " " + text.replace(/[\r\n\u2028\u2029]/g, " ") + " " + pad;
}

export function excerptNote(sources: CitedFile[], workspace: string, origin: string, when: Date) {
  const selected = sources.filter((s) => s.passages.length);
  if (
    !selected.length ||
    !workspace ||
    selected.some((s) => s.visual || s.passages.some((p) => p.detection || p.area || (p.language && !p.trackStamp)))
  )
    return;
  const date = when.toISOString().slice(0, 10);
  const blocks = [
    "# File excerpts",
    "Saved " +
      date +
      " from " +
      selected.length +
      " " +
      (selected.length === 1 ? "file" : "files") +
      ". Links open the cited versions for people with access.",
  ];
  for (const source of selected) {
    blocks.push("## " + literal(source.name) + " · Version " + source.number);
    if (source.partial) blocks.push("Only part of this file was checked.");
    for (const p of source.passages) {
      const url = new URL(citation(workspace, source, p), origin);
      const label = !p.location && p.line && source.kind !== "text" ? "Original file" : locationLabel(p);
      blocks.push(
        p.quote
          .split(/\r\n?|\n/)
          .map((line) => "    " + line)
          .join("\n"),
      );
      blocks.push(literal(label) + " · [Open source](" + url.href + ")");
    }
  }
  return {
    name: "File excerpts " + date + ".md",
    text: blocks.join("\n\n") + "\n",
    mime: "text/markdown",
    sources: citationRefs(selected),
  };
}
