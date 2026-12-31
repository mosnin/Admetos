import type { SourcePassage } from "@admetos/contracts";

const stop = new Set(
  "a an and are as at be been by can could did do does for from give had has have how i in is it list me my of on or please should show tell that the these this to us was we were what when where which who why will with would you about file files document documents say says find".split(
    " ",
  ),
);
export function words(value: string) {
  return (
    value
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    .filter((w) => !stop.has(w) && w.length <= 64)
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}
type Passage = SourcePassage;

export function* split(value: string, ref: Omit<Passage, "quote">): Generator<Passage> {
  let remaining = value.trim();
  while (remaining) {
    const size = Math.min(420, remaining.length);
    const edge = remaining.slice(0, size).search(/[.!?。！？](?:\s|$)/u);
    let end = edge >= 0 ? edge + 1 : size === remaining.length ? size : Math.max(300, remaining.lastIndexOf(" ", size));
    if (/[\uD800-\uDBFF]/.test(remaining[end - 1] ?? "")) end++;
    yield { ...ref, quote: remaining.slice(0, end).trim() };
    remaining = remaining.slice(end).trimStart();
  }
}

const required = (terms: string[]) => Math.ceil(terms.length * 0.66);

// A subject and its instructions can occupy consecutive sentences. Only
// join them if neither qualifies alone and the pair contains every term.
// Slice the source itself so a citation still identifies one verbatim span.
export function* lineFragments(row: string, terms: string[]) {
  let pos = 0;
  let prior: { at: number; hits: Set<string> } | undefined;
  const pair = terms.length >= 2 && /[.!?。！？]\s/u.test(row);
  for (const { quote } of split(row, {})) {
    const at = row.indexOf(quote, pos);
    if (at < 0) continue;
    pos = at + quote.length;
    yield { quote, at };
    if (!pair) continue;
    const tokens = new Set(words(quote));
    const hits = new Set(terms.filter((t) => tokens.has(t)));
    if (!hits.size || hits.size >= required(terms)) {
      prior = undefined;
      continue;
    }
    const previous = prior;
    if (previous && pos - previous.at <= 420 && terms.every((t) => hits.has(t) || previous.hits.has(t))) {
      yield { quote: row.slice(previous.at, pos), at: previous.at };
    }
    prior = /[.!?。！？]$/u.test(quote) ? { at, hits } : undefined;
  }
}
export function* lines(text: string, question?: string) {
  const terms = question ? [...new Set(words(question))].slice(0, 25) : [];
  let line = 0;
  for (const part of text.split(/\r\n?|\n/)) {
    line++;
    if (terms.length < 2) yield* split(part, { line });
    else {
      for (const { quote } of lineFragments(part, terms)) yield { line, quote };
    }
  }
}
/** Ranking selects verbatim spans, with high coverage for a question.
 * A partial hit on one common term is not evidence for a multi-term query. */
export function bestPassages(pieces: Iterable<Passage>, question: string, highlights: boolean, topic?: string) {
  const terms = [...new Set(words(question))].slice(0, 25);
  const prior = !highlights && topic ? [...new Set(words(topic))].slice(0, 25) : [];
  const candidates: { passage: Passage; tokens: string[]; order: number; score: number }[] = [];
  const counts = new Map<string, number>();
  let order = 0;
  for (const passage of pieces) {
    const tokens = [...new Set(words(passage.quote))];
    if (!tokens.length) continue;
    const matches = terms.filter((t) => tokens.includes(t)).length;
    if (!highlights && (!matches || matches < required(terms))) continue;
    // A requested topic narrows matches. A question about a second
    // subject must not silently return evidence for only the first.
    const common = prior.filter((t) => tokens.includes(t)).length;
    if (prior.length && !common) continue;
    if (highlights) for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    candidates.push({ passage, tokens, order: order++, score: matches * 10 + Math.min(8, common) + Math.min(1, tokens.length / 6) });
  }
  if (highlights)
    for (const part of candidates) {
      const weight = part.tokens.reduce((n, t) => n + Math.min(5, Math.log2(counts.get(t) ?? 1)), 0);
      part.score += weight / Math.sqrt(part.tokens.length) + 1 / (part.order + 1);
    }
  const selected: typeof candidates = [];
  for (const c of candidates.sort((a, b) => b.score - a.score)) {
    if (selected.some((other) => other.passage.quote === c.passage.quote)) continue;
    selected.push(c);
    if (selected.length === 3) break;
  }
  if (highlights) selected.sort((a, b) => a.order - b.order);
  return selected.map((c) => c.passage);
}
