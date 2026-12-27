import { words, type IndexedTool } from "../src/search.js";

// Retain an independent scoring oracle as the lookup representation changes.
// These groups pin the original product vocabulary. Overlap does not imply a
// transitive synonym, and an exact or prefix match anywhere takes precedence.
export const families = [
  "create add new make insert open start",
  "find search lookup query list get read fetch show",
  "update edit change set modify rename patch move",
  "delete remove archive drop close cancel",
  "send post message reply notify email text",
  "person contact people member user lead",
  "work task issue ticket todo item",
  "document doc page note memory",
  "meeting call event calendar schedule",
].map(words);

export function referenceFields(entry: IndexedTool) {
  const schema = entry.tool.inputSchema as { properties?: Record<string, unknown> } | undefined;
  const name = new Set(words(entry.tool.name));
  const app = new Set(words(entry.app.id + " " + entry.app.name));
  const text = [entry.tool.title, entry.tool.description, (entry.tool.annotations as { title?: unknown } | undefined)?.title];
  const description = new Set(text.flatMap(v => typeof v === "string" ? words(v) : []));
  const args = new Set(Object.keys(schema?.properties ?? {}).flatMap(words));
  return { name, app, description, args };
}

export function expectedScore(entry: IndexedTool, query: string): number {
  const terms = new Set(words(query));
  const { name, app, description, args } = referenceFields(entry);
  const points = Array.from(terms, term => {
    const prefix = (set: Set<string>) => term.length >= 3 && [...set].some(word => word.startsWith(term));
    const exact = (name.has(term) ? 4 : prefix(name) ? 2 : 0)
      + (app.has(term) ? 3 : 0)
      + (description.has(term) ? 1.5 : prefix(description) ? 0.5 : 0)
      + (args.has(term) ? 1 : 0);
    if (exact) return exact;
    const related = families.filter(group => group.includes(term)).flat();
    if (related.some(word => name.has(word))) return 2;
    return related.some(word => description.has(word)) ? 0.75 : 0;
  });
  const matches = points.filter(Boolean).length;
  if (!matches) return 0;
  return points.reduce((a, b) => a + b, 0) * (matches / terms.size) + (matches > 1 && matches === terms.size ? 2 : 0);
}
