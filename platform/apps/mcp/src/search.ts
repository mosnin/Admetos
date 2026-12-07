/**
 * Finding a tool by what it is for, across every installed app.
 *
 * Deliberately plain: words from the request are matched against each tool's
 * name, title, description, argument names and its app, with light stemming
 * and a few synonyms for the verbs people actually use. No model, no
 * embeddings, nothing that can be wrong in a way nobody can read. The index is
 * the tool lists the gateway already holds (cached per app), so a search costs
 * no more than a listing.
 */

export interface IndexedTool {
  /** The federated name, `<app>_<tool>`. */
  name: string;
  app: { id: string; name: string };
  tool: Record<string, unknown> & { name: string };
}

const STOP = new Set(["a", "an", "the", "to", "of", "for", "in", "on", "and", "or", "my", "me", "i", "it", "is", "with", "by", "from", "this", "that", "all", "some", "any", "please", "want", "can", "how", "do"]);

/** Verbs that name the same intent in different products. Matching through one counts for less than the word itself. */
const SYNONYMS: Record<string, string[]> = {
  create: ["add", "new", "make", "insert", "open", "start"],
  find: ["search", "lookup", "query", "list", "get", "read", "fetch", "show"],
  update: ["edit", "change", "set", "modify", "rename", "patch", "move"],
  delete: ["remove", "archive", "drop", "close", "cancel"],
  send: ["post", "message", "reply", "notify", "email", "text"],
  person: ["contact", "people", "member", "user", "lead"],
  work: ["task", "issue", "ticket", "todo", "item"],
  document: ["doc", "page", "note", "memory"],
  meeting: ["call", "event", "calendar", "schedule"],
};
const RELATED = new Map<string, Set<string>>();
for (const [k, vs] of Object.entries(SYNONYMS)) {
  const group = [k, ...vs].map(stem);
  for (const w of group) {
    const set = RELATED.get(w) ?? new Set<string>();
    for (const o of group) if (o !== w) set.add(o);
    RELATED.set(w, set);
  }
}

function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("es") && /(s|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map(stem);
}

interface Doc {
  name: Set<string>;
  app: Set<string>;
  text: Set<string>;
  args: Set<string>;
}

function docOf(t: IndexedTool): Doc {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const schema = t.tool.inputSchema as { properties?: Record<string, unknown> } | undefined;
  const props = schema && typeof schema.properties === "object" && schema.properties ? Object.keys(schema.properties) : [];
  return {
    name: new Set(words(t.tool.name)),
    app: new Set([...words(t.app.id), ...words(t.app.name)]),
    text: new Set(words(`${str(t.tool.title)} ${str(t.tool.description)} ${str((t.tool.annotations as { title?: unknown } | undefined)?.title)}`)),
    args: new Set(props.flatMap(words)),
  };
}

function termScore(term: string, d: Doc): number {
  const prefix = (set: Set<string>) => term.length >= 3 && [...set].some((w) => w.startsWith(term));
  let s = 0;
  if (d.name.has(term)) s += 4;
  else if (prefix(d.name)) s += 2;
  if (d.app.has(term)) s += 3;
  if (d.text.has(term)) s += 1.5;
  else if (prefix(d.text)) s += 0.5;
  if (d.args.has(term)) s += 1;
  if (s > 0) return s;
  // Only when the word itself is nowhere: a synonym, at half weight.
  for (const alt of RELATED.get(term) ?? []) {
    if (d.name.has(alt)) s = Math.max(s, 2);
    else if (d.text.has(alt)) s = Math.max(s, 0.75);
  }
  return s;
}

/** Tools ranked by how well they match the request. Ties go by name, so the order is stable. */
export function rank(tools: IndexedTool[], query: string): { tool: IndexedTool; score: number }[] {
  const terms = [...new Set(words(query))];
  if (!terms.length) return [];
  const out: { tool: IndexedTool; score: number }[] = [];
  for (const tool of tools) {
    const d = docOf(tool);
    let score = 0;
    let matched = 0;
    for (const term of terms) {
      const s = termScore(term, d);
      if (s > 0) matched++;
      score += s;
    }
    if (!matched) continue;
    // Matching every word beats matching one word many ways.
    score *= matched / terms.length;
    if (matched === terms.length && terms.length > 1) score += 2;
    out.push({ tool, score });
  }
  return out.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
}

/** A tool as a search result: enough to choose it, with its arguments named (`?` marks an optional one). */
export function summary(t: IndexedTool): Record<string, unknown> {
  const schema = t.tool.inputSchema as { properties?: Record<string, unknown>; required?: unknown } | undefined;
  const required = new Set(Array.isArray(schema?.required) ? (schema.required as unknown[]).filter((r): r is string => typeof r === "string") : []);
  const props = schema && typeof schema.properties === "object" && schema.properties ? Object.keys(schema.properties) : [];
  const description = typeof t.tool.description === "string" ? clip(t.tool.description, 280) : undefined;
  const title = typeof t.tool.title === "string" ? t.tool.title : undefined;
  const annotations = t.tool.annotations as { readOnlyHint?: unknown } | undefined;
  return {
    name: t.name,
    app: t.app.id,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    arguments: props.slice(0, 30).map((p) => (required.has(p) ? p : `${p}?`)),
    ...(annotations?.readOnlyHint === true ? { readOnly: true } : {}),
  };
}

function clip(s: string, n: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length <= n ? flat : `${flat.slice(0, n - 1).trimEnd()}…`;
}
