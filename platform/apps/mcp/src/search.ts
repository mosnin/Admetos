/**
 * Finding a tool by what it is for, across every installed app.
 *
 * Deliberately plain: words from the request are matched against each tool's
 * name, title, description, argument names and its app, with light stemming
 * and a few synonyms for the verbs people actually use. No model, no
 * embeddings, nothing that can be wrong in a way nobody can read. The index is
 * built lazily from the already authorized lists, with weak keys so it dies
 * with them. No result set, query text or authority is cached.
 */

import type { McpChangeApproval, McpInputFields, ToolPolicyDeclaration } from "@admetos/contracts";

export interface IndexedTool {
  restrictedInputs?: McpInputFields;
  declaration?: ToolPolicyDeclaration;
  /** The federated name, `<app>_<tool>`. */
  name: string;
  app: { id: string; name: string; requireChangeReview?: true; changeApproval?: McpChangeApproval };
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
// Membership in the current synonym families fits one word. A shared
// bit means the two stems belong to the same family. Terms can be in
// several families. Only inspect this mask after literal and prefix
// matches have failed, so a term never scores itself as a synonym.
const RELATED = new Map<string, number>();
const families = Object.entries(SYNONYMS);
if (families.length > 32) throw new Error("Widen the synonym family mask");
for (const [i, [key, values]] of families.entries()) {
  for (const word of [key, ...values].map(stem)) RELATED.set(word, (RELATED.get(word) ?? 0) | (1 << i));
}

function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("es") && /(s|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/** Preserve the original word boundaries including a lowercase letter
 * or digit followed by an uppercase letter. Unicode follows the original
 * case-folding path. On ASCII the alternatives below have disjoint starts.
 * Each token is an uppercase run with a lowercase/digit tail, or just a
 * lowercase/digit run. A capital after the tail starts the next match. */
export function words(text: string): string[] {
  return tokens(text);
}

function tokens(text: string, dictionary?: Map<string, string>): string[] {
  if (/[^\x00-\x7f]/.test(text)) {
    return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()
      .split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w)).map(stem);
  }
  const out: string[] = [];
  const ascii = text.match(/[A-Z]+[a-z0-9]*|[a-z0-9]+/g);
  if (!ascii) return out;
  for (const w of ascii) {
    const c = w.charCodeAt(0);
    const memo = dictionary && w.length <= 12 && c >= 65 ? dictionary : undefined;
    let normalized = memo?.get(w);
    if (normalized === undefined) {
      const lowerWord = c <= 90 && c >= 65 ? w.toLowerCase() : w;
      normalized = STOP.has(lowerWord) ? "" : stem(lowerWord);
      if (memo && memo.size < 2048) memo.set(w, normalized);
    }
    if (normalized) out.push(normalized);
  }
  return out;
}

interface Field {
  tokens: string[];
  families: number;
  mask: number;
  initials: number;
}
interface Doc {
  appId: string;
  appName: string;
  name: Field;
  text: Field;
  app: Field;
  args: Field;
}

/** Each field records two sets of bits, for the initial and a bucket
 * based on the first three normalized code units. Equal words and
 * permitted prefixes (length >= 3) share both bits. A shorter query can
 * only match an entire word. This is a negative test only. Collisions
 * still need string comparison, and synonyms use their own path. */
export function termBit(s: string) {
  const first = s.charCodeAt(0);
  const bucket = s.length < 3 ? first : (31 * first) ^ (7 * s.charCodeAt(1)) ^ s.charCodeAt(2);
  return 1 << (bucket & 31);
}

function field(str: string, dictionary?: Map<string, string>): Field {
  const list = tokens(str, dictionary);
  let mask = 0, initials = 0, families = 0;
  for (const w of list) {
    mask |= termBit(w);
    initials |= 1 << w.charCodeAt(0);
    families |= RELATED.get(w) ?? 0;
  }
  return { tokens: list, mask, initials, families };
}

/** Two local maps. Reuse repeated labels and schema key lists outright.
 * Long prose still shares many short words even when every sentence is
 * unique. Avoid filling that dictionary with numbers or long slices of a
 * description. Bounds are tuning choices, never part of the score. */
function tokenizer() {
  const cache = new Map<string, Field>();
  const dictionary = new Map<string, string>();
  return (str: string) => {
    const known = str.length <= 128 ? cache.get(str) : undefined;
    if (known) return known;
    const value = field(str, str.length >= 64 ? dictionary : undefined);
    if (cache.size < 1024 && str.length <= 128) cache.set(str, value);
    return value;
  };
}
type Tokenize = ReturnType<typeof tokenizer>;

// Listing entries are immutable. The display name and id are live Accounts
// data and may change while the same tool metadata is still in the cache.
const docs = new WeakMap<IndexedTool["tool"], Doc>();
function docOf(t: IndexedTool, tokenize: Tokenize): Doc {
  const hit = docs.get(t.tool);
  if (hit && hit.appId === t.app.id && hit.appName === t.app.name) return hit;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const schema = t.tool.inputSchema as { properties?: Record<string, unknown> } | undefined;
  const props = schema && typeof schema.properties === "object" && schema.properties ? Object.keys(schema.properties) : [];
  const name = field(t.tool.name);
  const text = tokenize(`${str(t.tool.title)} ${str(t.tool.description)} ${str((t.tool.annotations as { title?: unknown } | undefined)?.title)}`);
  const app = tokenize(t.app.id + " " + t.app.name);
  // A space is always a token boundary. Reusing the immutable field
  // avoids a separate copy of the argument tokens for each schema.
  const keys = tokenize(props.join(" "));
  const doc = { appId: t.app.id, appName: t.app.name, name, text, app, args: keys };
  // Do not retain a disproportionate index for verbose schemas.
  if (name.tokens.length + app.tokens.length + keys.tokens.length + text.tokens.length <= 128) docs.set(t.tool, doc);
  return doc;
}

function prefix(set: string[], term: string) {
  if (term.length >= 3) for (const word of set) if (word.startsWith(term)) return true;
  return false;
}

interface Term { value: string; bit: number; lead: number; family: number }
function queryTerms(query: string): Term[] {
  return Array.from(new Set(words(query)), value => ({
    value, bit: termBit(value), lead: 1 << value.charCodeAt(0), family: RELATED.get(value) ?? 0,
  }));
}

function termScore({ value: term, bit, lead, family }: Term, d: Doc): number {
  let s = 0;
  if ((d.name.mask & bit) && (d.name.initials & lead)) {
    if (d.name.tokens.includes(term)) s += 4;
    else if (prefix(d.name.tokens, term)) s += 2;
  }
  if ((d.app.mask & bit) && (d.app.initials & lead) && d.app.tokens.includes(term)) s += 3;
  if ((d.text.mask & bit) && (d.text.initials & lead)) {
    if (d.text.tokens.includes(term)) s += 1.5;
    else if (prefix(d.text.tokens, term)) s += 0.5;
  }
  if ((d.args.mask & bit) && (d.args.initials & lead) && d.args.tokens.includes(term)) s += 1;
  if (s > 0) return s;
  return family & d.name.families ? 2 : family & d.text.families ? 0.75 : 0;
}

export type Hit = { tool: IndexedTool; score: number };
export type Anchor = { name: string; score: number };
const collator = new Intl.Collator("en");
function compareName(a: string, b: string) {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}
const compare = (a: Hit, b: Hit) => b.score - a.score || compareName(a.tool.name, b.tool.name);

function scoreOf(tool: IndexedTool, terms: Term[], tokenize: Tokenize) {
  const d = docOf(tool, tokenize);
  let sum = 0;
  let matched = 0;
  for (const term of terms) {
    const value = termScore(term, d);
    if (value > 0) matched++;
    sum += value;
  }
  if (!matched) return 0;
  // Matching every word beats matching one word many ways.
  sum *= matched / terms.length;
  if (matched === terms.length && terms.length > 1) sum += 2;
  return sum;
}

/** Exhaustive reference order, also used to check page selection. */
export function rank(tools: IndexedTool[], query: string): Hit[] {
  const terms = queryTerms(query);
  const tokenize = tokenizer();
  if (!terms.length) return [];
  const out: Hit[] = [];
  for (const tool of tools) {
    const score = scoreOf(tool, terms, tokenize);
    if (score) out.push({ tool, score });
  }
  return out.sort(compare);
}

/**
 * Exact top k after an optional anchor. The heap root is the worst kept
 * match. After every insertion it holds the best min(k, seen) eligible
 * matches. Rejecting anything worse than the root preserves that invariant.
 * O(n log k) comparisons, O(k) selection space, independent of page depth.
 * An anchor is only a position in today's authorized order, never a grant.
 */
export function searchPage(tools: readonly IndexedTool[], query: string, k: number, after?: Anchor) {
  if (!Number.isInteger(k) || k < 1 || k > 25) throw new RangeError("search limit");
  const browse = !query.trim();
  const terms = queryTerms(query);
  const tokenize = tokenizer();
  let matches = 0;
  let eligible = 0;
  let valid = !after;
  const heap: Hit[] = [];
  for (const tool of tools) {
    const score = browse ? 1 : terms.length ? scoreOf(tool, terms, tokenize) : 0;
    if (!score) continue;
    matches++;
    if (after) {
      const pos = after.score - score || compareName(tool.name, after.name);
      if (!pos) valid = true;
      if (pos <= 0) continue;
    }
    eligible++;
    if (heap.length < k) {
      let i = heap.length;
      const hit = { tool, score };
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (compare(heap[parent]!, hit) >= 0) break;
        heap[i] = heap[parent]!;
        i = parent;
      }
      heap[i] = hit;
      continue;
    }
    const worst = heap[0]!;
    if (score < worst.score || (score === worst.score && compareName(tool.name, worst.tool.name) >= 0)) continue;
    const hit = { tool, score };
    let i = 0;
    while (2 * i + 1 < k) {
      let child = 2 * i + 1;
      if (child + 1 < k && compare(heap[child + 1]!, heap[child]!) > 0) child++;
      if (compare(hit, heap[child]!) >= 0) break;
      heap[i] = heap[child]!;
      i = child;
    }
    heap[i] = hit;
  }
  return { valid, matches, more: eligible > k, hits: heap.sort(compare) };
}

/** A tool as a search result: enough to choose it, with its arguments named (`?` marks an optional one). */
export function summary(t: IndexedTool): Record<string, unknown> {
  const schema = t.tool.inputSchema as { properties?: Record<string, unknown>; required?: unknown } | undefined;
  const required = new Set(Array.isArray(schema?.required) ? (schema.required as unknown[]).filter((r): r is string => typeof r === "string") : []);
  // Keep the provider schema intact. The short argument list describes
  // the requirements of this connection, including explicit values.
  for (const field of t.restrictedInputs ?? []) required.add(field.argument);
  const props = schema && typeof schema.properties === "object" && schema.properties ? Object.keys(schema.properties) : [];
  const description = typeof t.tool.description === "string" ? clip(t.tool.description, 280) : undefined;
  const title = typeof t.tool.title === "string" ? t.tool.title : undefined;
  return {
    name: t.name,
    app: t.app.id,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    arguments: props.slice(0, 30).map((p) => (required.has(p) ? p : `${p}?`)),
    effect: t.declaration?.effect ?? "destructive",
    ...(t.declaration?.effect === "read" ? { readOnly: true } : {}),
  };
}

function clip(s: string, n: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length <= n ? flat : `${flat.slice(0, n - 1).trimEnd()}…`;
}
