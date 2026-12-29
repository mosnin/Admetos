import type { CitedFile, SourcePassage } from "@admetos/contracts";

// Preserve the literal formatting of every value. In particular there is
// no inferred currency, conversion, arithmetic, date ordering or rounding.
const month =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const day = "(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?";
const year = "(?:,?\\s+\\d{4})?";
const date = new RegExp(
  "\\b(?:\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])|" +
    month +
    "\\.?\\s+" +
    day +
    year +
    "|" +
    day +
    "\\s+" +
    month +
    "\\.?" +
    year +
    ")\\b",
  "giu",
);
const unit = "(?:USD|GBP|EUR|CAD|AUD|NZD|CHF|CNY|INR|JPY|KRW|BRL|MXN|HKD|SGD)";
const number = "\\d+(?:(?:[.,'’]|[ \\u00A0\\u202F](?=\\d{3}(?:\\D|$)))\\d+)*";
const figure = new RegExp(
  "(?<![\\p{L}\\p{N}.,])(?:[−+\\-]?(?:\\p{Sc}|" +
    unit +
    ")\\s?[−+\\-]?" +
    number +
    "|[−+\\-]?" +
    number +
    "\\s?(?:" +
    unit +
    "|%))(?![\\p{L}\\p{N}])",
  "giu",
);

export function valuesIn(passages: SourcePassage[]) {
  const dates = new Map<string, SourcePassage>();
  const amounts = new Map<string, SourcePassage>();
  for (const p of passages) {
    if (p.detection) continue;
    for (const [re, out] of [
      [date, dates],
      [figure, amounts],
    ] as const)
      for (const [literal] of p.quote.matchAll(re)) {
        if (!out.has(literal)) out.set(literal, p);
      }
  }
  return { dates, amounts };
}
export function sharedQuotes(sources: CitedFile[]) {
  const groups = new Map<string, Map<string, { source: CitedFile; passage: SourcePassage }>>();
  for (const source of sources)
    for (const passage of source.passages) {
      if (passage.detection || !passage.quote.trim()) continue;
      const files = groups.get(passage.quote) ?? new Map();
      if (!files.has(source.id)) files.set(source.id, { source, passage });
      groups.set(passage.quote, files);
    }
  return [...groups].filter(([, files]) => files.size > 1).sort((a, b) => b[1].size - a[1].size);
}
