import { CREDENTIAL_PREFIXES, MCP_ACCESS_KEY_PREFIX, MCP_ACCESS_KEY_LENGTH } from "./tokens.js";

/**
 * Scrubbing what leaves through an agent's output (ADR 0075). One pure
 * function, reused by every service an agent's words or a tool's answer
 * leave through: the gateway on downstream tool results and its logs,
 * Messaging on every outbound message an agent or app sends, Connections on
 * what a vendor answered, and the residents host on a question it asks.
 *
 * Two halves. **Known values**: the actual bytes of secrets the calling
 * service holds for the workspace (a Slack bot token, a connection's access
 * token, the gateway's own downstream token), matched exactly and in their
 * base64 (standard, unpadded and URL-safe) and URL-encoded forms. A service
 * only ever passes the secrets it already holds; values never cross services
 * to be scrubbed. **Shapes**: a credential prefix from `CREDENTIAL_PREFIXES`
 * (the one list ADR 0029 redacts traces by), a JWT, and a `Bearer`/`Basic`
 * credential, as in ADR 0029 decision 4. Emails are not scrubbed here: an
 * outbound message may name one on purpose.
 *
 * Bounded and linear: at most `SCRUB_MAX_INPUT` characters are read (what is
 * past it is dropped, never passed on unread), at most `SCRUB_MAX_SECRETS`
 * values are matched, a value shorter than `SCRUB_MIN_SECRET_LENGTH` is
 * ignored (too many false matches), the forms of all values together hold at
 * most `SCRUB_MAX_NEEDLE_CHARS` characters, and the known values are found in
 * one pass with an Aho-Corasick automaton, so the work is linear in the text
 * whatever the values share (a value and the text may share a long prefix
 * without the text being read again from every position). Every character
 * any form covers is replaced; overlapping matches become one replacement.
 * The patterns are plain character classes, with no nested quantifiers.
 *
 * What it reports is a count, never which value matched.
 */

/** What a scrubbed span of text becomes. */
export const SCRUBBED = "[redacted]";
/** What replaces text past `SCRUB_MAX_INPUT`: it is dropped, since nothing read it. */
export const SCRUB_TRUNCATED = "[redacted: too long to check]";
/** Most characters read in one scrub (one string, or every string of one JSON value together). */
export const SCRUB_MAX_INPUT = 4 * 1024 * 1024;
/** Most known values matched in one scrub; the rest are ignored. Callers pass the most relevant first. */
export const SCRUB_MAX_SECRETS = 256;
/** Shorter values are ignored: a short value matches ordinary text. */
export const SCRUB_MIN_SECRET_LENGTH = 12;
/** Longer values are ignored: no credential is this long, and a value this long is not echoed by accident. */
export const SCRUB_MAX_SECRET_LENGTH = 8 * 1024;
/** Most characters in all the forms of all the values together (`secretForms`); values past it are ignored. */
export const SCRUB_MAX_NEEDLE_CHARS = 256 * 1024;
/** Deepest JSON nesting walked; anything deeper is replaced whole. */
export const SCRUB_MAX_DEPTH = 64;

/** Known values prepared for matching (`knownSecrets`). Opaque: it holds the values, so never log it. */
export interface KnownSecrets {
  readonly size: number;
  /** @internal the automaton's transitions: an open-addressed table keyed `node * 0x10000 + charCode` (-1 empty). */
  readonly keys: Float64Array;
  /** @internal the node each key leads to. */
  readonly values: Int32Array;
  /** @internal each node's failure link. */
  readonly fail: Int32Array;
  /** @internal the longest form ending at each node (0 when none). */
  readonly longest: Int32Array;
  /** @internal the longest form of any value: how far past a cut a match can still reach back over it. */
  readonly reach: number;
}

const NONE: KnownSecrets = { size: 0, keys: new Float64Array([-1]), values: new Int32Array(1), fail: new Int32Array(1), longest: new Int32Array(1), reach: 0 };
const slot = (node: number, code: number, mask: number) => (Math.imul(node, 0x9e3779b1) ^ Math.imul(code + 1, 0x85ebca6b)) & mask;

/** The node `node` moves to on `code`, or -1. */
function go(keys: Float64Array, values: Int32Array, node: number, code: number): number {
  const mask = keys.length - 1;
  const key = node * 0x10000 + code;
  for (let i = slot(node, code, mask); ; i = (i + 1) & mask) {
    const k = keys[i]!;
    if (k === key) return values[i]!;
    if (k === -1) return -1;
  }
}

function base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** The forms a value is matched in: as it is, base64 (padded, unpadded, URL-safe) and URL-encoded. */
export function secretForms(value: string): string[] {
  const b = base64(value);
  const bare = b.replace(/=+$/, "");
  const urlSafe = bare.replace(/\+/g, "-").replace(/\//g, "_");
  return [...new Set([value, b, bare, urlSafe, encodeURIComponent(value)])];
}

/**
 * Prepare the secrets a service holds for matching. Missing, short (under
 * `SCRUB_MIN_SECRET_LENGTH`) and overlong values are skipped; only the first
 * `SCRUB_MAX_SECRETS` that remain count. Cheap enough to build per request,
 * which is the only way to hold it: never cache it across requests.
 */
export function knownSecrets(values: Iterable<string | null | undefined>): KnownSecrets {
  let kept = 0;
  let chars = 0;
  const seen = new Set<string>();
  const needles = new Set<string>();
  for (const v of values) {
    if (typeof v !== "string" || v.length < SCRUB_MIN_SECRET_LENGTH || v.length > SCRUB_MAX_SECRET_LENGTH || seen.has(v)) continue;
    seen.add(v);
    const forms = secretForms(v).filter((f) => !needles.has(f));
    const size = forms.reduce((n, f) => n + f.length, 0);
    if (chars + size > SCRUB_MAX_NEEDLE_CHARS) continue;
    chars += size;
    for (const f of forms) needles.add(f);
    if (++kept >= SCRUB_MAX_SECRETS) break;
  }
  if (!kept) return NONE;
  // The trie: one node per distinct prefix, so at most `chars + 1` nodes. Every table is a typed array sized
  // from `chars` before anything is built, so memory is fixed by SCRUB_MAX_NEEDLE_CHARS: about 30 bytes a
  // character, nothing per node or per edge beyond that.
  const most = chars + 1;
  let capacity = 2;
  while (capacity < most * 2) capacity *= 2;
  const mask = capacity - 1;
  const keys = new Float64Array(capacity).fill(-1);
  const targets = new Int32Array(capacity);
  const parent = new Int32Array(most);
  const code = new Uint16Array(most);
  const depth = new Int32Array(most);
  const terminal = new Int32Array(most);
  let count = 1;
  let reach = 0;
  for (const needle of needles) {
    reach = Math.max(reach, needle.length);
    let node = 0;
    for (let i = 0; i < needle.length; i++) {
      const c = needle.charCodeAt(i);
      let child = go(keys, targets, node, c);
      if (child === -1) {
        child = count++;
        parent[child] = node;
        code[child] = c;
        depth[child] = i + 1;
        let at = slot(node, c, mask);
        while (keys[at] !== -1) at = (at + 1) & mask;
        keys[at] = node * 0x10000 + c;
        targets[at] = child;
      }
      node = child;
    }
    terminal[node] = needle.length;
  }
  // Failure links, shallowest nodes first: a node's link and longest form depend only on shallower nodes.
  // Ordering by depth is a counting sort, so no queue or child lists are built.
  const byDepth = new Int32Array(reach + 2);
  for (let n = 1; n < count; n++) byDepth[depth[n]! + 1]!++;
  for (let d = 1; d < byDepth.length; d++) byDepth[d]! += byDepth[d - 1]!;
  const order = new Int32Array(count - 1);
  for (let n = 1; n < count; n++) order[byDepth[depth[n]!]!++] = n;
  const fail = new Int32Array(count);
  const longest = new Int32Array(count);
  for (const node of order) {
    if (depth[node]! > 1) {
      const c = code[node]!;
      let f = fail[parent[node]!]!;
      let to = go(keys, targets, f, c);
      while (to === -1 && f !== 0) {
        f = fail[f]!;
        to = go(keys, targets, f, c);
      }
      fail[node] = to === -1 || to === node ? 0 : to;
    }
    longest[node] = Math.max(terminal[node]!, longest[fail[node]!]!);
  }
  return { size: kept, keys, values: targets, fail, longest, reach };
}

/** Escape a literal for a RegExp. */
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The actual personal key format does not require digits. Even a tool
// that issues its own product credentials must not return a gateway key.
const PERSONAL_KEY = literal(MCP_ACCESS_KEY_PREFIX) + "[a-z0-9]{" + MCP_ACCESS_KEY_LENGTH + "}";
const ANY_PERSONAL_KEY = new RegExp(PERSONAL_KEY, "i");
const ALL_PERSONAL_KEYS = new RegExp(PERSONAL_KEY, "gi");

export function containsMcpAccessKey(text: string): boolean {
  return text.length >= MCP_ACCESS_KEY_PREFIX.length + MCP_ACCESS_KEY_LENGTH && ANY_PERSONAL_KEY.test(text);
}

export function scrubMcpAccessKeys(text: string): Scrubbed<string> {
  if (!containsMcpAccessKey(text)) return { value: text, count: 0 };
  let count = 0;
  const value = text.replace(ALL_PERSONAL_KEYS, () => { count++; return SCRUBBED; });
  return { value, count };
}

// A credential prefix at the start of a token, then at least 16 token characters. The body must hold a digit
// (checked in the replacer): random credentials do, and identifiers such as `ds_config_value` do not.
const PREFIXED = new RegExp(
  `(?<![A-Za-z0-9_-])(?:${[...CREDENTIAL_PREFIXES].sort((a, b) => b.length - a.length).map(literal).join("|")})([A-Za-z0-9_-]{16,})`,
  "gi",
);
// A JWT at the start of a token. Each part is read whole through a lookahead and a backreference (an atomic group in
// JavaScript), so a long run that turns out not to be a JWT is never read again from every position inside it.
const JWT = /(?<![A-Za-z0-9_-])eyJ(?=([A-Za-z0-9_-]{4,}))\1\.(?=([A-Za-z0-9_-]{4,}))\2(?:\.(?=([A-Za-z0-9_-]+))\3)?/g;
// A `Bearer`/`Basic` credential: its body holds a digit, or is at least 16 characters of mixed case (base64 often
// has no digit), so "Basic configuration" stays as it is.
const AUTHORIZATION = /\b(bearer|basic)(\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
const DIGIT = /[0-9]/;
const LOWER = /[a-z]/;
const UPPER = /[A-Z]/;

function shapes(text: string): { text: string; count: number } {
  let count = 0;
  let out = text.replace(PREFIXED, (match: string, body: string) => {
    if (!DIGIT.test(body)) return match;
    count++;
    return SCRUBBED;
  });
  out = out.replace(JWT, () => {
    count++;
    return SCRUBBED;
  });
  out = out.replace(AUTHORIZATION, (match: string, word: string, space: string, cred: string) => {
    if (!DIGIT.test(cred) && !(cred.length >= 16 && LOWER.test(cred) && UPPER.test(cred))) return match;
    count++;
    return `${word}${space}${SCRUBBED}`;
  });
  return { text: out, count };
}

/**
 * Replace known values in `text`, keeping only what lies before `limit`. The text may run up to `secrets.reach`
 * past the limit so a value that crosses it is still recognized: it is replaced whole, and nothing after it is kept.
 */
function known(text: string, secrets: KnownSecrets, limit = text.length): { text: string; count: number } {
  if (!secrets.size) return { text: text.slice(0, limit), count: 0 };
  const { keys, values, fail, longest } = secrets;
  // One pass over the text. At each position the longest form ending there is the only one that matters: every
  // shorter form ending there lies inside it. Each such span is a `[start, end)` range to replace, and it is merged
  // into the ranges already found as it is read, so memory is one pair of numbers per separate replacement, never
  // one per matching position. Ends only grow, so a new span can only reach back over the last ranges kept.
  const starts: number[] = [];
  const ends: number[] = [];
  let node = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    let to = go(keys, values, node, code);
    while (to === -1 && node !== 0) {
      node = fail[node]!;
      to = go(keys, values, node, code);
    }
    node = to === -1 ? 0 : to;
    const length = longest[node]!;
    if (!length) continue;
    let start = i + 1 - length;
    while (starts.length && start < ends[ends.length - 1]!) {
      start = Math.min(start, starts.pop()!);
      ends.pop();
    }
    starts.push(start);
    ends.push(i + 1);
  }
  const parts: string[] = [];
  let from = 0;
  let count = 0;
  for (let k = 0; k < starts.length && starts[k]! < limit; k++) {
    parts.push(text.slice(from, starts[k]), SCRUBBED);
    from = ends[k]!;
    count++;
  }
  if (!count) return { text: text.slice(0, limit), count: 0 };
  if (from < limit) parts.push(text.slice(from, limit));
  return { text: parts.join(""), count };
}

export interface Scrubbed<T> {
  value: T;
  /** How many spans were replaced. Record this, never what they were. */
  count: number;
}

// Characters a credential shape is made of. A cut can fall inside one, leaving a run too short for the shape
// patterns to recognize but long enough to matter, so a cut text loses the run it ends in.
const TOKEN_CHAR = /[A-Za-z0-9._~+/=-]/;

/** Scrub at most `limit` characters of `text`. `cut` says whether anything past the limit was dropped. */
function scrubWithin(text: string, secrets: KnownSecrets, limit: number, allowMinted = false): { text: string; count: number; cut: boolean } {
  const cut = text.length > limit;
  const a = cut ? known(text.slice(0, limit + secrets.reach), secrets, limit) : known(text, secrets);
  let head = a.text;
  if (cut) {
    // Fail closed at the cut: a known value crossing it was replaced above; a credential shape crossing it is
    // dropped with the token characters it ends in.
    let end = head.length;
    while (end > 0 && TOKEN_CHAR.test(head[end - 1]!)) end--;
    head = head.slice(0, end);
  }
  const keys = scrubMcpAccessKeys(head);
  if (allowMinted) return { text: keys.value, count: a.count + keys.count, cut };
  const b = shapes(keys.value);
  return { text: b.text, count: a.count + keys.count + b.count, cut };
}

/** Scrub one string: known values first (so their encoded forms are found whole), then credential shapes. */
export function scrubText(text: string, secrets: KnownSecrets = NONE): Scrubbed<string> {
  const r = scrubWithin(text, secrets, SCRUB_MAX_INPUT);
  return r.cut ? { value: r.text + SCRUB_TRUNCATED, count: r.count + 1 } : { value: r.text, count: r.count };
}

/**
 * Scrub every string in a JSON value (object keys are left as they are). The
 * input budget is shared by the whole value; a string past it, or a value
 * nested deeper than `SCRUB_MAX_DEPTH`, is replaced whole. Returns the value
 * itself when nothing changed.
 */
export function scrubJson<T>(value: T, secrets: KnownSecrets = NONE): Scrubbed<T> {
  return scrubTree(value, secrets, false, false);
}

/** Tool output may contain user-controlled object keys. Drop fields whose
 * key contains a secret. An explicitly approved credential issuer may
 * return new credentials, never the credentials used to invoke it. */
export function scrubToolOutput<T>(value: T, secrets: KnownSecrets, allowMinted = false): Scrubbed<T> {
  return scrubTree(value, secrets, true, allowMinted);
}

function scrubTree<T>(value: T, secrets: KnownSecrets, keys: boolean, allowMinted: boolean): Scrubbed<T> {
  let budget = SCRUB_MAX_INPUT;
  let count = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") {
      if (budget <= 0) {
        count++;
        return SCRUB_TRUNCATED;
      }
      const r = scrubWithin(v, secrets, budget, allowMinted);
      budget -= Math.min(v.length, budget);
      count += r.count + (r.cut ? 1 : 0);
      if (r.cut) return r.text + SCRUB_TRUNCATED;
      return r.count ? r.text : v;
    }
    if (v === null || typeof v !== "object") return v;
    if (depth >= SCRUB_MAX_DEPTH) {
      count++;
      return SCRUBBED;
    }
    if (Array.isArray(v)) {
      let changed = false;
      const out = v.map((x) => {
        const y = walk(x, depth + 1);
        if (y !== x) changed = true;
        return y;
      });
      return changed ? out : v;
    }
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (keys) {
        const key = scrubWithin(k, secrets, budget);
        budget -= Math.min(budget, k.length);
        if (key.count || key.cut) {
          count += key.count + (key.cut ? 1 : 0);
          changed = true;
          continue;
        }
      }
      const y = walk(x, depth + 1);
      if (y !== x) changed = true;
      // An own `__proto__` key (JSON.parse makes one) stays an own property: assignment would call the setter.
      Object.defineProperty(out, k, { value: y, enumerable: true, writable: true, configurable: true });
    }
    return changed ? out : v;
  };
  const out = walk(value, 0) as T;
  return { value: count ? out : value, count };
}
