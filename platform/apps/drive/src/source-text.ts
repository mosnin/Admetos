import type { CitedFile, SourcePassage } from "@admetos/contracts";
import type { BlobStore } from "./blob.js";
import { bestPassages, split, words } from "./source-passages.js";
import { searchableBytes } from "./text-sections.js";

const windowSize = 64 * 1024;
const maxAcross = 16 * 1024 ** 2;
const encode = new TextEncoder();

/** Give small files their entire allowance before splitting the remaining
 * budget. No source can force every other member of a selection to zero. */
export function textBudget(files: { id: string; bytes: number }[]) {
  const allowed = new Map<string, number>();
  let left = maxAcross;
  for (const [n, f] of [...files].sort((a, b) => a.bytes - b.bytes).entries()) {
    const next = Math.min(f.bytes, searchableBytes, Math.floor(left / (files.length - n)));
    allowed.set(f.id, next);
    left -= next;
  }
  return allowed;
}

type Citation = SourcePassage & { column: number };
type TextResult = Pick<CitedFile, "kind" | "passages" | "partial" | "coverage"> & { characters: number };

function normal(value: string) {
  return value.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "");
}

// Don't split complete lines at the ordinary 64 KiB boundary. A single
// very long line gets an overlap so a word split at the cut remains visible.
// Decoding starts at code point boundaries, including at the search limit.
function edge(bytes: Uint8Array, at: number) {
  while (at > 0 && at < bytes.length && (bytes[at]! & 192) === 128) at--;
  if (bytes[at - 1] === 13 && bytes[at] === 10) at--;
  return at;
}
function endOfBlock(bytes: Uint8Array, start: number) {
  const from = start + windowSize;
  if (from >= bytes.length) return bytes.length;
  for (let n = from; n < from + 2048 && n < bytes.length; n++) {
    if (bytes[n] === 10) return n + 1;
    if (bytes[n] === 13) return n + 1 + (bytes[n + 1] === 10 ? 1 : 0);
  }
  return edge(bytes, from);
}
function ends(value: string) {
  let count = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\r") {
      count++;
      if (value[i + 1] === "\n") i++;
    } else if (value[i] === "\n") count++;
  }
  return count;
}
function* pieces(value: string, line: number, terms: string[], budget: { remaining: number; skipped: boolean }): Generator<Citation> {
  let column = 0;
  const found = new Set<string>();
  const rows = value.split(/\r\n?|\n/);
  for (const row of rows) {
    if (row && !found.has(row)) {
      // Skip obvious misses before sentence ranking. Count evaluations to
      // bound CPU even on dense machine logs with tiny, unique records.
      const lowered = terms.length ? normal(row) : "";
      if (!terms.length || terms.some((t) => lowered.includes(t))) {
        if (found.size < 1024) found.add(row);
        let pos = 0;
        for (const part of split(row, { line })) {
          if (budget.remaining-- <= 0) {
            budget.skipped = true;
            return;
          }
          const at = row.indexOf(part.quote, pos);
          if (at === -1) continue;
          pos = at + part.quote.length;
          yield { ...part, column: column + at };
        }
      }
    }
    column += row.length;
    if (value[column] === "\r" && value[column + 1] === "\n") column++;
    column++;
    line++;
  }
}

export async function readPlain(
  store: BlobStore,
  v: { object_key: string; bytes: number },
  amount: number,
  question: string,
  highlights: boolean,
  topic?: string,
): Promise<TextResult | undefined> {
  if (!amount || amount > searchableBytes) return;
  const source = await store.get(v.object_key, { offset: 0, length: amount });
  if (!source) return;
  if (source.size !== v.bytes) {
    await source.body.cancel();
    return;
  }
  // Keep a single bounded file in memory. Never retain the entire selection,
  // decoded body, a token per word, or a candidate per line in the result.
  const bytes = new Uint8Array(amount);
  const input = source.body.getReader();
  let got = 0;
  try {
    for (;;) {
      const { value, done } = await input.read();
      if (done) break;
      if (got + value.byteLength > amount) {
        await input.cancel();
        return;
      }
      bytes.set(value, got);
      got += value.byteLength;
    }
  } finally {
    input.releaseLock();
  }
  if (got !== amount) return;
  const terms = highlights ? [] : [...new Set(words(question))].slice(0, 25);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
  const candidates: SourcePassage[] = [];
  const budget = { remaining: 120000, skipped: false };
  let characters = 0,
    line = 1,
    from = 0;
  let readable = false;
  while (from < amount) {
    const to = endOfBlock(bytes, from);
    const cut = bytes[from - 1] !== 13 && bytes[from - 1] !== 10 && from > 0;
    let start = from;
    if (cut) {
      while (start > from - 2048 && bytes[start - 1] !== 10 && bytes[start - 1] !== 13) start--;
      start = edge(bytes, start);
    }
    let body: string;
    const prefix = start === from ? 0 : decoder.decode(bytes.subarray(start, from)).length;
    try {
      body = decoder.decode(bytes.subarray(start, to), { stream: to === amount && amount < v.bytes });
    } catch {
      return { kind: "unreadable", passages: [], characters: 0, partial: true };
    }
    const region = body.slice(prefix);
    characters += region.length;
    if (!readable && region.trim()) readable = true;
    const match = terms.length ? normal(body) : "";
    if (highlights || terms.some((t) => match.includes(t))) {
      const local = bestPassages(pieces(body, line, terms, budget), question, highlights, topic);
      for (const candidate of local) {
        const { column, ...part } = candidate as Citation;
        const offset = start + encode.encode(body.slice(0, column)).length;
        const length = encode.encode(part.quote).length;
        if (offset + length <= from) continue;
        candidates.push({ ...part, bytes: { offset, length } });
      }
    }
    line += ends(region);
    from = to;
    if (budget.skipped) break;
  }
  const passages = bestPassages(candidates, question, highlights, topic);
  return {
    kind: readable ? "text" : "unreadable",
    passages,
    characters,
    partial: from < v.bytes || budget.skipped,
    coverage: { read: from, total: v.bytes },
  };
}
