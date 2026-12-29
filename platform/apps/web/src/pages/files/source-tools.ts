export function codeName(value: string) {
  const name = value.trim();
  if (!name) return "Snippet.js";
  if (name.includes(".") || /^(dockerfile|makefile|gemfile)$/i.test(name)) return name;
  return name + ".js";
}

export function codeLayout(raw: string) {
  const bom = raw.startsWith("\uFEFF");
  const eol = raw.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const mixed = eol === "\r\n" ? /(^|[^\r])\n|\r(?!\n)/.test(raw) : eol === "\n" ? raw.includes("\r") : raw.includes("\n");
  const content = raw.slice(bom ? 1 : 0).replace(/\r\n?/g, "\n");
  return {
    content,
    label: (eol === "\r\n" ? "CRLF" : eol === "\r" ? "CR" : "LF") + (bom ? " · BOM" : ""),
    mixed,
    serialize(value: string) {
      if (value === content) return raw;
      return (bom ? "\uFEFF" : "") + (eol === "\n" ? value : value.replace(/\n/g, eol));
    },
  };
}

export function canHighlight(text: string) {
  if (text.length > 256 * 1024) return false;
  let at = 0,
    next = -1;
  while ((next = text.indexOf("\n", at)) !== -1) {
    if (next - at > 4000) return false;
    at = next + 1;
  }
  return text.length - at <= 4000;
}

export type Span = { from: number; to: number };
export const maxMatches = 10000;
// Literal, case-aware matching. Never interpret someone's code, $1-style
// replacement text, escapes or search strings as executable expressions.
export function codeMatches(text: string, query: string, exact: boolean): Span[] | null {
  if (!query) return [];
  const literal = query.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  const re = new RegExp(literal, exact ? "gu" : "giu");
  const matches: Span[] = [];
  let hit;
  while ((hit = re.exec(text))) {
    if (matches.length === maxMatches) return null;
    matches.push({ from: hit.index, to: re.lastIndex });
  }
  return matches;
}

export function nextHit(hits: Span[], selection: Span, dir: 1 | -1, include = false) {
  if (!hits.length) return;
  const current = hits.findIndex((h) => h.from === selection.from && h.to === selection.to);
  if (current >= 0) return hits[(current + (include ? 0 : dir) + hits.length) % hits.length];
  let i = dir === 1 ? hits.findIndex((h) => h.from >= selection.from) : hits.length - 1;
  if (dir === -1) while (i >= 0 && hits[i]!.to > selection.to) i--;
  return hits[i < 0 ? (dir === 1 ? 0 : hits.length - 1) : i];
}

export function changeFits(value: string, changes: Span[], insert: string, serialize: (s: string) => string, limit: number) {
  const length = changes.reduce((n, c) => n + insert.length - (c.to - c.from), value.length);
  if (length > limit) return false;
  const parts: string[] = [];
  let last = 0;
  for (const hit of changes) {
    parts.push(value.slice(last, hit.from), insert);
    last = hit.to;
  }
  parts.push(value.slice(last));
  return new TextEncoder().encode(serialize(parts.join(""))).length <= limit;
}
