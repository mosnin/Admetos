/**
 * The text of a PDF, read in the Worker with nothing but the runtime's own
 * `DecompressionStream` (ADR 0053 decision 9). No PDF library runs on
 * Workers without a large bundle and browser shims, so this reads only what
 * search needs: the text operators of each page's content, decoded through the
 * font's ToUnicode map when it has one. It never renders, never runs
 * anything in the file, and gives up (null) rather than guess: an encrypted,
 * scanned or damaged PDF simply has no text. Every read is bounded.
 */

/** The most one stream may inflate to; past it the stream is read as far as that and no further. */
export const MAX_STREAM_BYTES = 4 * 1024 * 1024;
/** The most all of a document's streams may inflate to together. */
export const MAX_INFLATED_BYTES = 8 * 1024 * 1024;
const MAX_PAGES = 500;
/** How deeply arrays and dictionaries may nest; anything deeper is skipped. */
const MAX_DEPTH = 32;
/** The most items one array or dictionary keeps; the rest are read past. */
const MAX_ITEMS = 1 << 16;
/** The most bytes one string keeps; the rest of it is read past. */
export const MAX_STRING_BYTES = 64 * 1024;
/** The longest name, number or keyword (the standard allows 127 bytes for a name). */
const MAX_WORD = 256;
/** An operator never takes more operands than this. */
const MAX_ARGS = 8;
/** The longest text one code of a font may stand for (a ligature is a few characters; nothing real is more). */
const MAX_MAPPED_CHARS = 16;
/** The most codes one font's ToUnicode map may hold. */
const MAX_MAP_ENTRIES = 1 << 18;

/**
 * The work one read may do: every loop of the reader (the lexer, page content,
 * ToUnicode ranges, the object scan, the page tree) spends from it, so no file
 * can keep the Worker busy for longer than this costs. When it runs out the
 * read stops and keeps what it had.
 */
export const MAX_WORK = 50_000_000;
/** The widest character code a CMap may have (the standard's limit is four bytes). */
const MAX_CODE_BYTES = 4;

/**
 * What a read may hold at once, counted by an estimate of each kept value's
 * size: everything parsed out of the file's objects and maps (the document's
 * budget), and the operands of one operator or one CMap entry (a window,
 * emptied when they are used). Once a budget is spent the reader keeps
 * nothing more from it: it reads over the rest and returns the text it has.
 */
export const MAX_RETAINED = 16 * 1024 * 1024;
export const MAX_WINDOW = 1024 * 1024;

/** What a read cost: bytes inflated, the longest token kept, the work spent, and what it held (now and at most). */
export interface PdfStats {
  inflated: number;
  longestToken: number;
  steps: number;
  retained: number;
  peakRetained: number;
}
const freshStats = (): PdfStats => ({ inflated: 0, longestToken: 0, steps: 0, retained: 0, peakRetained: 0 });

/** A budget of retained bytes; `release` gives back everything taken (a window whose values were used). */
class Mem {
  used = 0;
  constructor(
    readonly cap: number,
    readonly stats: PdfStats,
  ) {}
  take(n: number): boolean {
    if (this.used + n > this.cap) {
      this.used = this.cap + 1;
      return false;
    }
    this.used += n;
    this.stats.retained += n;
    if (this.stats.retained > this.stats.peakRetained) this.stats.peakRetained = this.stats.retained;
    return true;
  }
  release(): void {
    this.stats.retained -= Math.min(this.used, this.cap);
    this.used = 0;
  }
}
/** A rough upper estimate of what keeping a value costs in the heap. */
const sizeOf = (v: Val): number => (v instanceof Uint8Array ? 96 + v.length : v instanceof Name ? 48 + 2 * v.n.length : typeof v === "object" && v !== null ? 64 : 16);
/** Spends `n` steps; false once the read has none left. */
const spend = (st: PdfStats, n = 1): boolean => (st.steps += n) <= MAX_WORK;

class Name {
  constructor(readonly n: string) {}
}
class Ref {
  constructor(readonly num: number) {}
}
class Kw {
  constructor(readonly k: string) {}
}
type Val = number | boolean | null | Name | Ref | Uint8Array | Val[] | Dict;
type Dict = Map<string, Val>;
type Tok = Val | Kw | "[" | "]" | "<<" | ">>";

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set(["(", ")", "<", ">", "[", "]", "{", "}", "/", "%"]);
const isWs = (s: string, i: number) => WS.has(s.charCodeAt(i));

const HEX = (c: number): number => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
/** Bytes collected up to MAX_STRING_BYTES, growing as they come; anything past the cap is dropped. */
class Bytes {
  buf = new Uint8Array(64);
  n = 0;
  put(b: number): void {
    if (this.n >= MAX_STRING_BYTES) return;
    if (this.n === this.buf.length) {
      const grown = new Uint8Array(Math.min(this.buf.length * 2, MAX_STRING_BYTES));
      grown.set(this.buf);
      this.buf = grown;
    }
    this.buf[this.n++] = b;
  }
  done(): Uint8Array {
    return this.buf.slice(0, this.n);
  }
}
const ESCAPES: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };

/**
 * Tokens and values of PDF syntax over a Latin-1 string (one character per
 * byte). Every token is bounded: a string keeps at most MAX_STRING_BYTES, a
 * word at most MAX_WORD, a container at most MAX_ITEMS items and MAX_DEPTH
 * levels, and whatever is past a bound is read over without being kept.
 */
class Lexer {
  constructor(
    readonly s: string,
    public pos = 0,
    readonly stats: PdfStats = freshStats(),
    public mem: Mem = new Mem(MAX_WINDOW, stats),
  ) {}

  /** Keeps `v` if the budget allows, else nothing. */
  private keep(v: Val): Val | undefined {
    return this.mem.take(sizeOf(v)) ? v : undefined;
  }

  private kept(n: number): void {
    if (n > this.stats.longestToken) this.stats.longestToken = n;
  }

  skip(): void {
    const s = this.s;
    while (this.pos < s.length) {
      if (isWs(s, this.pos)) this.pos++;
      else if (s[this.pos] === "%") while (this.pos < s.length && s[this.pos] !== "\n" && s[this.pos] !== "\r") this.pos++;
      else break;
    }
  }

  /** The next token, paid for by the characters it read; nothing once the read's work is spent. */
  token(): Tok | undefined {
    if (this.stats.steps > MAX_WORK) return undefined;
    const from = this.pos;
    const t = this.next();
    this.stats.steps += this.pos - from + 1;
    return t;
  }

  private next(): Tok | undefined {
    this.skip();
    const s = this.s;
    if (this.pos >= s.length) return undefined;
    const c = s[this.pos]!;
    if (c === "[" || c === "]") return (this.pos++, c);
    if (c === "<" && s[this.pos + 1] === "<") return ((this.pos += 2), "<<");
    if (c === ">" && s[this.pos + 1] === ">") return ((this.pos += 2), ">>");
    if (c === "(") return this.literal();
    if (c === "<") return this.hex();
    const start = this.pos;
    if (c === "/") this.pos++;
    while (this.pos < s.length && !isWs(s, this.pos) && !DELIM.has(s[this.pos]!)) this.pos++;
    if (this.pos === start) return (this.pos++, new Kw(c));
    // Nothing real is this long: read past it and keep nothing.
    if (this.pos - start > MAX_WORD) return new Kw("");
    const word = s.slice(start, this.pos);
    this.kept(word.length);
    if (c === "/") return new Name(word.slice(1).replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))));
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return Number(word);
    if (word === "true" || word === "false") return word === "true";
    if (word === "null") return null;
    return new Kw(word);
  }

  private hex(): Uint8Array {
    const s = this.s;
    const out = new Bytes();
    let half = -1;
    this.pos++;
    while (this.pos < s.length) {
      const ch = s.charCodeAt(this.pos++);
      if (ch === 62) break; // ">"
      const v = HEX(ch);
      if (v < 0 || out.n >= MAX_STRING_BYTES) continue;
      if (half < 0) half = v;
      else {
        out.put((half << 4) | v);
        half = -1;
      }
    }
    if (half >= 0) out.put(half << 4);
    this.kept(out.n);
    return out.done();
  }

  private literal(): Uint8Array {
    const s = this.s;
    const out = new Bytes();
    const put = (b: number) => out.put(b);
    let depth = 0;
    this.pos++;
    while (this.pos < s.length) {
      const c = s[this.pos++]!;
      if (c === "(") depth++;
      else if (c === ")" && depth-- === 0) break;
      if (c !== "\\") {
        put(c.charCodeAt(0));
        continue;
      }
      const e = s[this.pos++] ?? "";
      if (e in ESCAPES) put(ESCAPES[e]!);
      else if (e >= "0" && e <= "7") {
        let oct = e;
        while (oct.length < 3 && s[this.pos]! >= "0" && s[this.pos]! <= "7") oct += s[this.pos++];
        put(parseInt(oct, 8) & 0xff);
      } else if (e === "\r") {
        if (s[this.pos] === "\n") this.pos++;
      } else if (e !== "\n") put(e.charCodeAt(0));
    }
    this.kept(out.n);
    return out.done();
  }

  /** Reads to the end of a container whose opening was just read, keeping nothing. */
  private skipContainer(): void {
    for (let open = 1; open > 0; ) {
      const t = this.token();
      if (t === undefined) return;
      if (t === "[" || t === "<<") open++;
      else if (t === "]" || t === ">>") open--;
    }
  }

  /**
   * One value, with `n g R` read as a reference inside arrays and dictionaries, paid for from the lexer's
   * budget item by item. Keywords come back as Kw. Past the budget nothing more is kept: a container is read
   * to its end, and a scalar comes back as null.
   */
  value(depth = 0): Tok | undefined {
    const t = this.token();
    if (t === undefined || t instanceof Kw || t === "]" || t === ">>") return t;
    if (t !== "[" && t !== "<<") return this.keep(t) === undefined ? null : t;
    if (depth >= MAX_DEPTH || !this.mem.take(64)) {
      this.skipContainer();
      return null;
    }
    const items: Val[] = [];
    for (;;) {
      const v = this.value(depth + 1);
      if (v === undefined || v === "]" || v === ">>") break;
      if (v instanceof Kw) {
        if (v.k === "R" && typeof items.at(-1) === "number" && typeof items.at(-2) === "number") {
          items.pop();
          items.push(new Ref(items.pop() as number));
        }
        continue;
      }
      if (v === "[" || v === "<<") continue;
      // Each slot is paid for; the value in it already was. Past the limits the rest is read over.
      if (items.length < MAX_ITEMS && this.mem.take(16)) items.push(v);
    }
    if (t === "[") return items;
    const d: Dict = new Map();
    for (let i = 0; i + 1 < items.length; i += 2) if (items[i] instanceof Name && this.mem.take(48)) d.set((items[i] as Name).n, items[i + 1]!);
    return d;
  }

  /**
   * One operand of a content-stream operator. Only what the text operators use is kept: a string, a number or
   * a name, and of an array (TJ's) only its strings and numbers, one level deep. Dictionaries and nested arrays
   * are read over without being built.
   */
  operand(): Tok | undefined {
    const t = this.token();
    if (t === undefined || t instanceof Kw) return t;
    if (t === "<<") return (this.skipContainer(), null);
    if (t === "]" || t === ">>") return null;
    if (t !== "[") return this.keep(t) === undefined ? null : t;
    const items: Val[] = [];
    if (!this.mem.take(64)) return (this.skipContainer(), null);
    for (;;) {
      const v = this.token();
      if (v === undefined || v === "]") break;
      if (v === "[" || v === "<<") this.skipContainer();
      else if ((v instanceof Uint8Array || typeof v === "number") && items.length < MAX_ITEMS && this.mem.take(sizeOf(v) + 16)) items.push(v);
    }
    return items;
  }
}

const latin1 = (b: Uint8Array): string => {
  let out = "";
  for (let i = 0; i < b.length; i += 8192) out += String.fromCharCode(...b.subarray(i, i + 8192));
  return out;
};

/**
 * Inflates a stream as it arrives and stops at the smaller of the stream's cap
 * and what the document has left, keeping what came before: a stream cut
 * short is read as far as it goes, never past it.
 */
async function inflate(data: Uint8Array, budget: { left: number }, stats: PdfStats): Promise<Uint8Array | null> {
  const cap = Math.min(MAX_STREAM_BYTES, budget.left);
  if (cap <= 0) return null;
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < cap) {
      const { done, value } = await reader.read();
      if (done) break;
      const kept = value.length > cap - total ? value.subarray(0, cap - total) : value;
      chunks.push(kept);
      total += kept.length;
    }
  } catch {
    // A stream with junk after its end still gave its text; one that gave nothing is unreadable.
  }
  await reader.cancel().catch(() => undefined);
  budget.left -= total;
  stats.inflated += total;
  if (!total) return null;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * PDF generators often wrap compressed content in ASCII85 or hex. Decode
 * the outer layer under the same document budget. In particular a single
 * 'z' in ASCII85 represents four zero bytes. Invalid or incomplete data is
 * discarded, so a broken wrapper cannot produce plausible page text.
 */
function unwrapAscii(data: Uint8Array, hex: boolean, budget: { left: number }, stats: PdfStats): Uint8Array | null {
  if (!data.length || !spend(stats, data.length)) return null;
  const cap = Math.min(MAX_STREAM_BYTES, budget.left, data.length * (hex ? 1 : 4));
  if (cap <= 0) return null;
  const out = new Uint8Array(cap);
  let n = 0, count = 0, value = 0;
  const push = (length: number) => {
    if (value > 0xffffffff || n + length > cap) return false;
    for (let j = 0; j < length; j++) out[n++] = value >>> (24 - 8 * j);
    count = value = 0;
    return true;
  };
  for (let i = 0; i < data.length; i++) {
    const c = data[i]!;
    if (WS.has(c)) continue;
    if (hex ? c === 62 : c === 126 && data[i + 1] === 62) {
      if (count) {
        if (hex) {
          if (n >= cap) return null;
          out[n++] = value << 4;
        } else {
          if (count === 1) return null;
          for (let j = count; j < 5; j++) value = value * 85 + 84;
          if (!push(count - 1)) return null;
        }
      }
      budget.left -= n;
      stats.inflated += n;
      return n ? out.subarray(0, n) : null;
    }
    if (hex) {
      const x = HEX(c);
      if (x < 0 || n >= cap) return null;
      if (count) out[n++] = (value << 4) | x;
      else value = x;
      count = 1 - count;
    } else if (c === 122) {
      if (count || !push(4)) return null;
    } else {
      if (c < 33 || c > 117) return null;
      value = value * 85 + c - 33;
      if (++count === 5 && !push(4)) return null;
    }
  }
  return null;
}

/** WinAnsi's printable characters in 0x80 to 0x9f, where it differs from Latin-1. */
const WIN_ANSI: Record<number, string> = { 0x85: "…", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•", 0x96: "-", 0x97: "-", 0x80: "€", 0x99: "™" };

interface Font {
  map: Map<number, string> | null;
  width: number;
  /** A composite font with no ToUnicode map: its codes are glyph ids, not text. */
  opaque: boolean;
}

function utf16be(b: Uint8Array): string {
  let out = "";
  for (let i = 0; i + 1 < Math.min(b.length, MAX_MAPPED_CHARS * 2); i += 2) out += String.fromCharCode((b[i]! << 8) | b[i + 1]!);
  return out;
}
const codeOf = (b: Uint8Array) => b.reduce((n, x) => n * 256 + x, 0);
/** A character code: one to four bytes, so its value is always a safe integer. Anything wider is not a code. */
const isCode = (v: Val | undefined): v is Uint8Array => v instanceof Uint8Array && v.length >= 1 && v.length <= MAX_CODE_BYTES;

function parseCMap(text: string, stats: PdfStats, doc: Mem): { map: Map<number, string>; width: number } {
  // One entry's operands share a window, given back each time an entry is read; the map itself is the document's.
  const win = new Mem(MAX_WINDOW, stats);
  const lx = new Lexer(text, 0, stats, win);
  const map = new Map<number, string>();
  let width = 0;
  let mode = "";
  let args: Val[] = [];
  let entries = 0;
  const set = (code: number, text: string): boolean => doc.take(64 + 2 * text.length) && (map.set(code, text), true);
  for (let t = lx.value(); t !== undefined && entries < MAX_MAP_ENTRIES && doc.used <= doc.cap; t = lx.value()) {
    if (t instanceof Kw) {
      if (t.k.startsWith("begin")) mode = t.k;
      else if (t.k.startsWith("end")) mode = "";
      args = [];
      win.release();
      continue;
    }
    if (typeof t === "string") continue;
    args.push(t);
    if (args.length > MAX_ARGS) args.shift();
    if (mode === "begincodespacerange" && args.length === 2) {
      if (!width && isCode(args[0])) width = args[0].length;
      args = [];
      win.release();
    } else if (mode === "beginbfchar" && args.length === 2) {
      const [src, dst] = args;
      if (isCode(src) && dst instanceof Uint8Array) {
        set(codeOf(src), utf16be(dst));
        if (!width) width = src.length;
        entries++;
      }
      args = [];
      win.release();
    } else if (mode === "beginbfrange" && args.length === 3) {
      const [lo, hi, dst] = args;
      if (isCode(lo) && isCode(hi) && codeOf(lo) <= codeOf(hi)) {
        const a = codeOf(lo);
        // A range spans at most 65,536 codes, and every step of it counts against the map's size and the read's work.
        const z = Math.min(codeOf(hi), a + 0xffff);
        if (!width) width = lo.length;
        if (dst instanceof Uint8Array && dst.length >= 2) {
          const base = utf16be(dst);
          const last = base.charCodeAt(base.length - 1);
          for (let c = a; c <= z && entries < MAX_MAP_ENTRIES && spend(stats); c++, entries++) if (!set(c, base.slice(0, -1) + String.fromCharCode(last + (c - a)))) break;
        } else if (Array.isArray(dst)) {
          for (let i = 0; i < dst.length && a + i <= z && entries < MAX_MAP_ENTRIES && spend(stats); i++, entries++) {
            const d = dst[i];
            if (d instanceof Uint8Array && !set(a + i, utf16be(d))) break;
          }
        }
      }
      args = [];
      win.release();
    }
  }
  return { map, width: width || 1 };
}

/*
 * No regular expression in this reader can backtrack past linear time. The scans over the whole file are
 * written by hand below. What remains runs only on bounded input: a name's #xx escapes and the number test
 * (one word, at most MAX_WORD), the endstream check (20 characters), the object stream's header split (one
 * linear split), the EI search (one forward pass, resumed where the last ended) and the final tidy and
 * readability tests (at most twice maxChars, with runs of spaces collapsed first).
 */

const isDigit = (s: string, i: number) => {
  const c = s.charCodeAt(i);
  return c >= 48 && c <= 57;
};

/** Whether the file names an Encrypt entry: "/Encrypt" followed by whitespace. One forward pass. */
function encrypted(s: string): boolean {
  for (let at = s.indexOf("/Encrypt"); at >= 0; at = s.indexOf("/Encrypt", at + 8)) if (isWs(s, at + 8)) return true;
  return false;
}

/**
 * Where each object's body starts: every "N G obj" header, found by looking back from each "obj" over at
 * most a bounded run of whitespace and digits. Linear in the file, and each header found is paid for.
 */
function objectHeaders(s: string, stats: PdfStats, doc: Mem): Map<number, number> {
  const offsets = new Map<number, number>();
  const back = (i: number, test: (j: number) => boolean, most: number): number => {
    let n = 0;
    while (i - n >= 0 && n <= most && test(i - n)) n++;
    return n;
  };
  for (let at = s.indexOf("obj"); at >= 0; at = s.indexOf("obj", at + 3)) {
    if (!spend(stats)) break;
    const next = s.charCodeAt(at + 3);
    if (at + 3 < s.length && ((next >= 48 && next <= 57) || (next >= 65 && next <= 90) || (next >= 97 && next <= 122) || next === 95)) continue;
    let i = at - 1;
    const w1 = back(i, (j) => isWs(s, j), 32);
    if (w1 === 0 || w1 > 32) continue;
    i -= w1;
    const g = back(i, (j) => isDigit(s, j), 5);
    if (g === 0 || g > 5) continue;
    i -= g;
    const w2 = back(i, (j) => isWs(s, j), 32);
    if (w2 === 0 || w2 > 32) continue;
    i -= w2;
    const n = back(i, (j) => isDigit(s, j), 10);
    if (n === 0 || n > 10) continue;
    const num = Number(s.slice(i - n + 1, i + 1));
    if (!offsets.has(num) && !doc.take(48)) break;
    offsets.set(num, at + 3);
  }
  return offsets;
}

/** The last "/Root N G R" in the file, read with the lexer from each "/Root" backwards. */
function lastRoot(s: string, stats: PdfStats): Ref | null {
  for (let at = s.lastIndexOf("/Root"); at >= 0; at = at > 0 ? s.lastIndexOf("/Root", at - 1) : -1) {
    if (!spend(stats)) return null;
    const lx = new Lexer(s, at + 5, stats);
    const [num, gen, r] = [lx.token(), lx.token(), lx.token()];
    if (typeof num === "number" && Number.isInteger(num) && typeof gen === "number" && r instanceof Kw && r.k === "R") return new Ref(num);
  }
  return null;
}

/**
 * Plain text from a PDF, at most `maxChars` characters, or null when there is
 * none to be had (not a PDF, encrypted, scanned, damaged, or text that does
 * not decode to words).
 */
export async function pdfText(bytes: Uint8Array, maxChars: number, stats: PdfStats = freshStats(), pageText?: string[]): Promise<string | null> {
  try {
    return await extract(bytes, maxChars, stats, pageText);
  } catch {
    return null;
  }
}

async function extract(bytes: Uint8Array, maxChars: number, stats: PdfStats, pageText?: string[]): Promise<string | null> {
  const s = latin1(bytes);
  // The budget pays for every byte from the start: decoding the file and the linear scans over it below.
  if (!s.startsWith("%PDF-") || !spend(stats, s.length) || encrypted(s)) return null;
  // Everything kept from the file's objects, wherever it is kept, is paid for from one budget.
  const doc = new Mem(MAX_RETAINED, stats);
  const offsets = objectHeaders(s, stats, doc);
  const budget = { left: MAX_INFLATED_BYTES };
  const objects = new Map<number, { value: Val; stream?: Uint8Array }>();
  const inStreams = new Map<number, Val>();
  let objStmsRead = false;

  function read(num: number): { value: Val; stream?: Uint8Array } | undefined {
    const seen = objects.get(num);
    if (seen) return seen;
    const at = offsets.get(num);
    if (at === undefined) return inStreams.has(num) ? { value: inStreams.get(num)! } : undefined;
    const lx = new Lexer(s, at, stats, doc);
    const v = lx.value();
    const value: Val = v === undefined || v instanceof Kw || typeof v === "string" ? null : v;
    const out: { value: Val; stream?: Uint8Array } = { value };
    lx.skip();
    if (value instanceof Map && s.startsWith("stream", lx.pos)) {
      let start = lx.pos + 6;
      if (s[start] === "\r") start++;
      if (s[start] === "\n") start++;
      const len = value.get("Length");
      let end = typeof len === "number" && /^\s*endstream/.test(s.slice(start + len, start + len + 20)) ? start + len : s.indexOf("endstream", start);
      if (end < 0) end = s.length;
      out.stream = bytes.subarray(start, end);
    }
    // Remembered only while the budget allows; past it an object is read again when asked for (and costs work).
    if (doc.take(64)) objects.set(num, out);
    return out;
  }
  const get = (v: Val | undefined, depth = 0): Val | undefined => (v instanceof Ref && depth < MAX_DEPTH ? get(read(v.num)?.value, depth + 1) : v);
  const dict = (v: Val | undefined): Dict | undefined => {
    const r = get(v);
    return r instanceof Map ? r : undefined;
  };

  async function decoded(o: { value: Val; stream?: Uint8Array }): Promise<Uint8Array | null> {
    if (!o.stream || !(o.value instanceof Map)) return null;
    const f = get(o.value.get("Filter"));
    const filters = Array.isArray(f) ? f : f === undefined ? [] : [f];
    if (filters.length > 2) return null;
    let stream = o.stream;
    for (const [i, filter] of filters.entries()) {
      const name = get(filter);
      if (!(name instanceof Name)) return null;
      if (name.n === "FlateDecode" || name.n === "Fl") {
        return i === filters.length - 1 ? inflate(stream, budget, stats) : null;
      }
      const hex = name.n === "ASCIIHexDecode" || name.n === "AHx";
      if (i || (!hex && name.n !== "ASCII85Decode" && name.n !== "A85")) return null;
      const raw = unwrapAscii(stream, hex, budget, stats);
      if (!raw) return null;
      stream = raw;
    }
    return stream;
  }

  /** Objects packed into object streams (PDF 1.5): read once, and only when an object is not found directly. */
  async function readObjStms(): Promise<void> {
    if (objStmsRead) return;
    objStmsRead = true;
    for (const num of offsets.keys()) {
      if (!spend(stats, 300)) return;
      const at = offsets.get(num)!;
      if (!s.slice(at, at + 300).includes("/ObjStm")) continue;
      const o = read(num);
      if (!(o?.value instanceof Map) || !(get(o.value.get("Type")) instanceof Name) || (get(o.value.get("Type")) as Name).n !== "ObjStm") continue;
      const data = await decoded(o);
      if (!data) continue;
      const text = latin1(data);
      const n = get(o.value.get("N"));
      const first = get(o.value.get("First"));
      if (typeof n !== "number" || typeof first !== "number") continue;
      // The header is pairs of numbers (object, offset), read one pair at a time rather than split out whole.
      const header = new Lexer(text.slice(0, first), 0, stats);
      for (let i = 0; i < n && spend(stats); i++) {
        const num = header.token();
        const off = header.token();
        if (typeof num !== "number" || typeof off !== "number") break;
        if (offsets.has(num) || inStreams.has(num)) continue;
        const v = new Lexer(text, first + off, stats, doc).value();
        if (v === undefined || v instanceof Kw || typeof v === "string" || !doc.take(48)) continue;
        inStreams.set(num, v);
      }
    }
  }
  async function need(v: Val | undefined): Promise<void> {
    if (v instanceof Ref && !offsets.has(v.num)) await readObjStms();
  }

  const rootRef = lastRoot(s, stats);
  if (!rootRef) return null;
  await need(rootRef);
  const catalog = dict(rootRef);
  await need(catalog?.get("Pages"));

  // The page tree, in order, each page with the resources it inherits.
  const pages: { page: Dict; resources: Dict | undefined }[] = [];
  const seen = new Set<Dict>();
  async function walk(node: Dict | undefined, inherited: Dict | undefined, depth: number): Promise<void> {
    if (!node || seen.has(node) || depth > MAX_DEPTH || pages.length >= MAX_PAGES || !spend(stats)) return;
    seen.add(node);
    await need(node.get("Resources"));
    const resources = dict(node.get("Resources")) ?? inherited;
    const kids = get(node.get("Kids"));
    if (Array.isArray(kids)) {
      for (const k of kids) {
        await need(k);
        await walk(dict(k), resources, depth + 1);
      }
    } else pages.push({ page: node, resources });
  }
  await walk(dict(catalog?.get("Pages")), undefined, 0);

  const fonts = new Map<Dict, Font>();
  async function fontOf(resources: Dict | undefined, name: string): Promise<Font> {
    await need(resources?.get("Font"));
    const table = dict(resources?.get("Font"));
    await need(table?.get(name));
    const f = dict(table?.get(name));
    if (!f) return { map: null, width: 1, opaque: false };
    const known = fonts.get(f);
    if (known) return known;
    let font: Font = { map: null, width: 1, opaque: get(f.get("Subtype")) instanceof Name && (get(f.get("Subtype")) as Name).n === "Type0" };
    const tu = f.get("ToUnicode");
    await need(tu);
    const o = tu instanceof Ref ? read(tu.num) : undefined;
    const data = o && (await decoded(o));
    if (data) {
      const c = parseCMap(latin1(data), stats, doc);
      if (c.map.size) font = { map: c.map, width: c.width, opaque: false };
    }
    if (doc.take(64)) fonts.set(f, font);
    return font;
  }

  // Everything said is counted against one budget, so no file, however its fonts are mapped, makes more text than this.
  const limit = maxChars * 2;
  const out: string[] = [];
  let length = 0;
  const emit = (t: string) => {
    if (length >= limit) return;
    const kept = t.length > limit - length ? t.slice(0, limit - length) : t;
    out.push(kept);
    length += kept.length;
  };
  for (const { page, resources } of pages) {
    if (length >= limit || stats.steps > MAX_WORK) break;
    const first = out.length;
    await need(page.get("Contents"));
    const c = get(page.get("Contents"));
    const parts: Uint8Array[] = [];
    for (const ref of Array.isArray(c) ? c : [page.get("Contents")]) {
      if (!spend(stats)) break;
      if (!(ref instanceof Ref)) continue;
      await need(ref);
      const o = read(ref.num);
      const data = o && (await decoded(o));
      // Reading a stream costs its length, however many pages share it.
      if (data && spend(stats, data.length)) parts.push(data);
    }
    let font: Font = { map: null, width: 1, opaque: false };
    const show = (b: Uint8Array) => {
      if (font.opaque || !spend(stats, b.length)) return;
      let t = "";
      const room = limit - length;
      if (font.map) {
        for (let i = 0; i + font.width <= b.length && t.length < room; i += font.width) {
          const code = codeOf(b.subarray(i, i + font.width));
          t += font.map.get(code) ?? (font.width === 1 && code >= 32 && code < 127 ? String.fromCharCode(code) : "");
        }
      } else for (let i = 0; i < b.length && t.length < room; i++) {
        const x = b[i]!;
        t += WIN_ANSI[x] ?? (x >= 32 && x !== 127 && (x < 0x80 || x >= 0xa0) ? String.fromCharCode(x) : x === 9 ? " " : "");
      }
      emit(t);
    };
    for (const part of parts) {
      if (length >= limit) break;
      // One operator's operands share a window, given back once the operator has used them.
      const win = new Mem(MAX_WINDOW, stats);
      const lx = new Lexer(latin1(part), 0, stats, win);
      let args: Tok[] = [];
      // Parsing stops the moment the budget is spent.
      for (let t = lx.operand(); t !== undefined && length < limit; t = lx.operand()) {
        if (!(t instanceof Kw)) {
          args.push(t);
          if (args.length > MAX_ARGS) args.shift();
          continue;
        }
        const last = args.at(-1);
        switch (t.k) {
          case "Tf": {
            const n = args.at(-2);
            if (n instanceof Name) font = await fontOf(resources, n.n);
            break;
          }
          case "Tj":
            if (last instanceof Uint8Array) show(last);
            break;
          case "'":
          case '"':
            emit("\n");
            if (last instanceof Uint8Array) show(last);
            break;
          case "TJ":
            if (Array.isArray(last)) for (const x of last) if (length < limit) x instanceof Uint8Array ? show(x) : typeof x === "number" && x < -200 && emit(" ");
            break;
          case "Td":
          case "TD":
            emit(args.at(-1) === 0 ? " " : "\n");
            break;
          case "T*":
          case "ET":
            emit("\n");
            break;
          case "Tm":
            emit(" ");
            break;
          case "BI": {
            // An inline image: its bytes run from ID to EI and are not text.
            // Its bytes are skipped where they lie, never copied.
            const id = lx.s.indexOf("ID", lx.pos);
            const end = /\sEI(?=\s|$)/g;
            end.lastIndex = id + 3;
            const m = id < 0 ? null : end.exec(lx.s);
            const to = m ? m.index + m[0].length : lx.s.length;
            spend(stats, to - lx.pos);
            lx.pos = to;
            break;
          }
        }
        args = [];
        win.release();
      }
    }
    if (pageText) pageText.push(out.slice(first).join("").replace(/[ \t ]+/g," ").replace(/ *\n */g,"\n").replace(/\n{3,}/g,"\n\n").trim());
    emit("\n\n");
  }

  const text = out
    .join("")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxChars);
  if (!text) return null;
  // Text that does not read as words (an unmapped font, a broken map) is worse than none.
  const chars = [...text];
  const readable = chars.filter((ch) => /[\p{L}\p{N}\p{P}\p{S}\s]/u.test(ch)).length;
  return /\p{L}/u.test(text) && readable / chars.length >= 0.9 ? text : null;
}
