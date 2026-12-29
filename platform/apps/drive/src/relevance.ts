import type { FileMatch } from "@admetos/contracts";
import { textHits } from "./text-sections.js";
import { ftsQuery } from "./search.js";

type Bind = (value: string | number) => string;
const groups: Record<number, FileMatch> = {
  90: "Exact name",
  85: "Name",
  80: "Name",
  70: "Name",
  65: "Name",
  60: "Folder and name",
  55: "Description",
  50: "Exact text",
  45: "File contents",
  40: "Captions",
  10: "Related",
};
export const reason = (rank: number) => groups[rank];

/**
 * Score fixed, explainable tiers, never corpus-frequency BM25 scores that
 * change as another tenant adds private files. Access to a child is not
 * sufficient evidence of access to its enclosing folder's name.
 */
export function relevance(input: string, namesOnly: boolean, related: string[], bind: Bind) {
  const literal = input.replace(/"([^"]*)"/g, "$1").trim();
  if (!literal) return { terms: null, literal, score: "0" };
  const quoted = input.includes('"');
  const words = literal.split(/\s+/).filter(Boolean);
  const word = bind(literal);
  const inName = `instr(lower(n.name),lower(${word}))`;
  const clauses: [number, string][] = [
    [90, `lower(n.name)=lower(${word})`],
    [85, `${inName}=1 AND substr(n.name,length(${word})+1,1)='.'`],
    [80, `${inName}=1`],
    [70, `${inName}>0`],
  ];
  if (!quoted && words.length > 1 && words.length <= 8) {
    clauses.push([65, words.map((w) => `instr(lower(n.name),lower(${bind(w)}))>0`).join(" AND ")]);
  }
  let terms: string | null = null;
  if (!namesOnly) {
    // Only include paths that also match the child's name. Looking for a
    // folder by itself shouldn't return every file under it.
    if (!quoted) {
      const slash = literal.lastIndexOf("/");
      const parts =
        slash > 0 ? [literal.slice(0, slash), literal.slice(slash + 1)] : words.length >= 2 ? [words[0]!, words.slice(1).join(" ")] : [];
      const parent = parts[0]?.trim(),
        child = parts[1]?.trim();
      if (parent && child)
        clauses.push([
          60,
          `instr(lower(n.name),lower(${bind(child)}))>0 AND n.parent IN
        (SELECT id FROM eligible WHERE bytes IS NULL AND instr(lower(name),lower(${bind(parent)}))>0)`,
        ]);
    }
    clauses.push([55, `n.id IN (SELECT target_id FROM file_details WHERE org_id=?1 AND instr(lower(description),lower(${word})))`]);
    terms = ftsQuery(input);
    if (terms) {
      const full = bind(terms);
      const hits = (query:string,variable?:string) => `n.id IN (${textHits(query,bind,variable)})`;
      if (!quoted && words.length <= 8) {
        const phrase = ftsQuery('"' + literal + '"');
        if (phrase) clauses.push([50, hits(phrase)]);
      }
      clauses.push([quoted ? 50 : 45, hits(terms,full)]);
      clauses.push([
        40,
        `n.id IN (SELECT ct.file_id FROM file_text_captions ct JOIN file f ON f.id=ct.file_id AND f.version_id=ct.version_id
        WHERE file_text_captions MATCH ${full} AND ct.org_id=?1 AND f.scan='clean')`,
      ]);
    }
    if (!quoted && related.length) clauses.push([10, `n.id IN (SELECT value FROM json_each(${bind(JSON.stringify(related))}))`]);
  }
  return { terms, literal, score: literal ? `CASE ${clauses.map(([score, cond]) => `WHEN ${cond} THEN ${score}`).join(" ")} ELSE 0 END` : "0" };
}

// Bounded optimal-string-alignment distance. Adjacent transpositions count
// once. Don't auto-rewrite queries, store search history or send terms off-site.
function distance(a: string, b: string, limit: number) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let before = prev;
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let min = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2]! + 1);
      min = Math.min(min, v);
      row.push(v);
    }
    if (min > limit) return limit + 1;
    before = prev;
    prev = row;
  }
  return prev[b.length]!;
}
export const mayCorrect = (q: string) => /^\p{L}[\p{L}\p{N}]{3,31}(?: +[\p{L}\p{N}]{1,32}){0,3}$/u.test(q);

export function corrections(input: string, rows: { id: string; name: string }[]) {
  if (!mayCorrect(input)) return [];
  const result = new Map<string, { id: string; name: string; query: string; cost: number }>();
  const split = input.split(/\s+/);
  const words = split.map((w) => w.toLowerCase().normalize("NFC"));
  for (const { id, name } of rows) {
    const candidates =
      name
        .normalize("NFC")
        .match(/[\p{L}\p{N}]+/gu)
        ?.slice(0, 18) ?? [];
    const lowered = candidates.map((w) => w.toLowerCase());
    if (candidates.length < words.length) continue;
    for (let i = 0; i < words.length; i++) {
      const orig = words[i]!;
      if (orig.length < 4 || words.some((s, j) => i !== j && !lowered.some((c) => c.startsWith(s)))) continue;
      const limit = orig.length < 7 ? 1 : 2;
      for (let j = 0; j < lowered.length; j++) {
        const w = lowered[j]!;
        if (w.length < 3 || w.startsWith(orig) || Math.abs(w.length - orig.length) > limit) continue;
        const cost = distance(orig, w, limit);
        if (cost > limit || cost === 0) continue;
        const q = split.map((s, k) => (i === k ? candidates[j]! : s)).join(" ");
        const key = q.toLowerCase();
        if (!result.has(key)) result.set(key, { id, name, query: q, cost });
      }
    }
  }
  return [...result.values()].sort((a, b) => a.cost - b.cost).slice(0, 4);
}
