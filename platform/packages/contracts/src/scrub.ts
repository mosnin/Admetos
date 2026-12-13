import { CREDENTIAL_PREFIXES } from "./tokens.js";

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
 * ignored (too many false matches), and the known values are found in one
 * pass with a short-prefix index rather than one search per value. The
 * patterns are plain character classes, with no nested quantifiers.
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
export const SCRUB_MAX_SECRET_LENGTH = 16 * 1024;
/** Deepest JSON nesting walked; anything deeper is replaced whole. */
export const SCRUB_MAX_DEPTH = 64;

/** Known values prepared for matching (`knownSecrets`). Opaque: it holds the values, so never log it. */
export interface KnownSecrets {
  readonly size: number;
  /** @internal first-four-characters key to the needles starting with them, longest first. */
  readonly index: ReadonlyMap<number, readonly string[]>;
}

const NONE: KnownSecrets = { size: 0, index: new Map() };
const KEY_LENGTH = 4;

function keyAt(s: string, i: number): number {
  return ((s.charCodeAt(i) << 24) ^ (s.charCodeAt(i + 1) << 16) ^ (s.charCodeAt(i + 2) << 8) ^ s.charCodeAt(i + 3)) | 0;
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
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    if (typeof v !== "string" || v.length < SCRUB_MIN_SECRET_LENGTH || v.length > SCRUB_MAX_SECRET_LENGTH || seen.has(v)) continue;
    seen.add(v);
    kept.push(v);
    if (kept.length >= SCRUB_MAX_SECRETS) break;
  }
  if (!kept.length) return NONE;
  const index = new Map<number, string[]>();
  for (const needle of new Set(kept.flatMap(secretForms))) {
    if (needle.length < KEY_LENGTH) continue;
    const k = keyAt(needle, 0);
    const list = index.get(k) ?? [];
    list.push(needle);
    index.set(k, list);
  }
  for (const list of index.values()) list.sort((a, b) => b.length - a.length);
  return { size: kept.length, index };
}

/** Escape a literal for a RegExp. */
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

function known(text: string, secrets: KnownSecrets): { text: string; count: number } {
  if (!secrets.size || text.length < KEY_LENGTH) return { text, count: 0 };
  let count = 0;
  let out = "";
  let from = 0;
  const last = text.length - KEY_LENGTH;
  for (let i = 0; i <= last; ) {
    const candidates = secrets.index.get(keyAt(text, i));
    const hit = candidates?.find((n) => text.startsWith(n, i));
    if (!hit) {
      i++;
      continue;
    }
    out += text.slice(from, i) + SCRUBBED;
    count++;
    i += hit.length;
    from = i;
  }
  return count ? { text: out + text.slice(from), count } : { text, count: 0 };
}

export interface Scrubbed<T> {
  value: T;
  /** How many spans were replaced. Record this, never what they were. */
  count: number;
}

/** Scrub one string: known values first (so their encoded forms are found whole), then credential shapes. */
export function scrubText(text: string, secrets: KnownSecrets = NONE): Scrubbed<string> {
  let head = text;
  let count = 0;
  let tail = "";
  if (head.length > SCRUB_MAX_INPUT) {
    head = head.slice(0, SCRUB_MAX_INPUT);
    tail = SCRUB_TRUNCATED;
    count++;
  }
  const a = known(head, secrets);
  const b = shapes(a.text);
  return { value: b.text + tail, count: count + a.count + b.count };
}

/**
 * Scrub every string in a JSON value (object keys are left as they are). The
 * input budget is shared by the whole value; a string past it, or a value
 * nested deeper than `SCRUB_MAX_DEPTH`, is replaced whole. Returns the value
 * itself when nothing changed.
 */
export function scrubJson<T>(value: T, secrets: KnownSecrets = NONE): Scrubbed<T> {
  let budget = SCRUB_MAX_INPUT;
  let count = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") {
      if (budget <= 0) {
        count++;
        return SCRUB_TRUNCATED;
      }
      const s = v.length > budget ? v.slice(0, budget) : v;
      const cut = s.length < v.length;
      budget -= s.length;
      const r = scrubText(s, secrets);
      if (cut) count++;
      count += r.count;
      return cut ? r.value + SCRUB_TRUNCATED : r.value;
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
      const y = walk(x, depth + 1);
      if (y !== x) changed = true;
      out[k] = y;
    }
    return changed ? out : v;
  };
  const out = walk(value, 0) as T;
  return { value: count ? out : value, count };
}
