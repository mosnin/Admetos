import type { CoeditBatch, CoeditPlace, Coeditor } from "@admetos/contracts";
import type { Difference, Dispute, Offer, SharedEditor } from "./channel";
import type { Book } from "../workbook/model";
import type { Deck } from "../slides/model";

type Model = Book | Deck;
type Path = (string | number)[];
type Change = [Path, unknown?];
type Row = Record<string, unknown>;
const object = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

// Structural operations replace their containing sequence. A cell or layer
// is a single unit. Row numbers are never used as stable identities across
// a tab rename, insertion, removal or reorder.
function split(path: Path, base: unknown, values: unknown[]): (string | number)[] | undefined {
  const key = path.at(-1);
  if (Array.isArray(base) && (key === "tabs" || key === "slides" || key === "layers")) {
    const fingerprint = key === "tabs" ? (x: Row) => String(x.name) : (x: Row) => JSON.stringify(x);
    const ids = base.map(fingerprint);
    const entries = new Set(ids);
    for (const v of values) {
      if (!Array.isArray(v) || v.length !== base.length) return;
      for (let i = 0; i < v.length; i++) {
        if (v[i] === base[i]) continue;
        const token = fingerprint(v[i]);
        if (token !== ids[i] && (key === "tabs" || entries.has(token))) return;
      }
    }
    return base.map((_, i) => i);
  }
  if ((path.length === 0 || path.length === 2 || key === "cells") && object(base) && values.every(object)) {
    return Array.from(new Set([base, ...values].flatMap((v) => Object.keys(v as Row))));
  }
}
function valueOf(v: unknown, key: number | string) {
  return (v as Row)[key];
}
export function changes(base: Model, value: Model) {
  const all: Change[] = [];
  function visit(p: Path, a: unknown, b: unknown) {
    if (same(a, b)) return;
    const children = split(p, a, [b]);
    if (children) {
      for (const key of children) visit([...p, key], valueOf(a, key), valueOf(b, key));
    } else all.push(b === undefined ? [p] : [p, b]);
  }
  visit([], base, value);
  return all;
}
function pathAllowed(raw: unknown, book: boolean, remove: boolean): raw is Path {
  if (!Array.isArray(raw) || raw[0] !== (book ? "tabs" : "slides")) return false;
  if (raw.length === 1) return !remove;
  const [, i, key, k] = raw;
  if (!Number.isSafeInteger(i) || i < 0 || i > 59) return false;
  if (raw.length === 3)
    return book
      ? key === "chart" || (!remove && ["columns", "rows", "freeze", "rules"].includes(key))
      : !remove && ["theme", "layers", "notes"].includes(key);
  if (raw.length !== 4) return false;
  return book
    ? key === "cells" && typeof k === "string" && /^(0|[1-9]\d{0,5})$/.test(k)
    : !remove && key === "layers" && Number.isSafeInteger(k) && k >= 0 && k < 40;
}
export function applyChanges<T extends Model>(base: T, edit: string, validate: (v: unknown) => T): T {
  const raw: unknown = JSON.parse(edit);
  if (!Array.isArray(raw) || !raw.length || raw.length > 24000) throw Error();
  const result = structuredClone(base);
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 1 || row.length > 2 || !pathAllowed(row[0], "tabs" in base, row.length === 1)) throw Error();
    const path = row[0];
    let target: unknown = result;
    for (const key of path.slice(0, -1)) {
      if (!target || typeof target !== "object" || !Object.hasOwn(target, key)) throw Error();
      target = valueOf(target, key);
    }
    const last = path.at(-1)!;
    if (!target || typeof target !== "object" || (Array.isArray(target) && !Object.hasOwn(target, last))) throw Error();
    if (row.length === 1) delete (target as Row)[last];
    else (target as Row)[last] = row[1];
  }
  return validate(result);
}
function location(base: Model, p: Path) {
  if (p.length === 1) return p[0] === "tabs" ? "Workbook structure" : "Slide order";
  if ("tabs" in base) {
    const sheet = base.tabs[Number(p[1])]!.name;
    if (p[2] !== "cells") return sheet + " · " + p[2];
    const id = Number(p[3]),
      col = id % 64;
    const letter = (v: number) => String.fromCharCode(65 + (v % 26));
    return sheet + " · " + (col < 26 ? "" : letter(Math.floor(col / 26) - 1)) + letter(col) + (Math.floor(id / 64) + 1);
  }
  return "Slide " + (Number(p[1]) + 1) + " · " + (p.length === 4 ? "object " + (Number(p[3]) + 1) : p[2]);
}
function sample(v: unknown) {
  if (v === undefined) return "Removed";
  if (Array.isArray(v)) return v.length + " entries";
  if (object(v)) {
    const s = v.input ?? v.text ?? v.alt ?? v.title;
    if (typeof s !== "string") return typeof v.kind === "string" ? v.kind : "Formatting";
    return s.slice(0, 160) || "Blank";
  }
  return String(v).slice(0, 160) || "Blank";
}
export function reconcile<T extends Model>(original: T, mine: T, shared: T, keepMine = false) {
  const rows: Difference[] = [];
  let count = 0;
  function merge(p: Path, a: unknown, b: unknown, c: unknown): unknown {
    if (same(a, b)) return c;
    if (same(a, c) || same(b, c)) return b;
    const children = split(p, a, [b, c]);
    if (children) {
      const result = Array.isArray(a) ? [] : {};
      for (const key of children) {
        const value = merge([...p, key], valueOf(a, key), valueOf(b, key), valueOf(c, key));
        if (value !== undefined) (result as Row)[key] = value;
      }
      return result;
    }
    if (++count <= 6) rows.push({ label: location(original, p), mine: sample(b), shared: sample(c) });
    return keepMine ? b : c;
  }
  const value = merge([], original, mine, shared);
  return { value, count, rows };
}

export class StructuredEditor<T extends Model> implements SharedEditor {
  readonly kind: "workbook" | "presentation";
  private confirmed: T;
  private current: T;
  private place: CoeditPlace | undefined;
  private notice: string | undefined;
  private tab = "";
  private tell: (() => void) | undefined;
  private install: ((value: T) => void) | undefined;
  private paint: ((peers: Coeditor[]) => void) | undefined;
  private last = "";
  private proposal: Offer | undefined;
  constructor(
    start: T,
    private validate: (v: unknown) => T,
  ) {
    this.confirmed = this.current = start;
    this.kind = "tabs" in start ? "workbook" : "presentation";
  }
  observe(value: T, place: CoeditPlace, install: (v: T) => void, paint: (peers: Coeditor[]) => void, notice?: string) {
    this.place = place;
    this.install = install;
    this.paint = paint;
    if (this.current !== value || this.notice !== notice) {
      this.current = value;
      this.notice = notice;
      this.proposal = undefined;
      this.tell?.();
    }
  }
  connect(tab: string, change: () => void) {
    this.tab = tab;
    this.tell = change;
  }
  disconnect() {
    this.tell = undefined;
    this.paint?.([]);
  }
  offer(): Offer {
    if (!this.proposal) {
      if (this.notice) this.proposal = { pending: true, warning: this.notice };
      else if (this.current === this.confirmed) this.proposal = { pending: false };
      else {
        try {
          const valid = this.validate(this.current);
          const delta = changes(this.confirmed, valid);
          this.proposal = delta.length ? { pending: false, edit: JSON.stringify(delta) } : { pending: false };
        } catch {
          this.proposal = { pending: true, warning: "Finish the current value or correct the highlighted error to resume sharing." };
        }
      }
    }
    return { ...this.proposal, ...(this.place ? { place: this.place } : {}) };
  }
  private adopt(shared: T, value: T) {
    this.confirmed = shared;
    this.proposal = undefined;
    if (!same(this.current, value)) {
      this.current = value;
      this.install?.(value);
    }
  }
  receive(batches: CoeditBatch[], peers: Coeditor[]): Dispute | undefined {
    const signature = JSON.stringify(peers);
    if (signature !== this.last) {
      this.last = signature;
      this.paint?.(peers);
    }
    if (!batches.length) return;
    let base = this.confirmed,
      next = base;
    for (const item of batches) {
      next = applyChanges(next, item.edit, this.validate);
      if (item.tab === this.tab) base = next;
    }
    if (base === next) {
      this.confirmed = next;
      this.proposal = undefined;
      return;
    }
    const mine = this.current;
    const result = reconcile(base, mine, next);
    // Both inputs can be valid in isolation but incompatible together
    // (for example a formula referencing a renamed tab). Keep the local
    // snapshot untouched if either merge would be invalid.
    let useShared: T, useMine: T;
    try {
      useShared = this.validate(result.value);
      if (!result.count) {
        this.adopt(next, useShared);
        return;
      }
      useMine = this.validate(reconcile(base, mine, next, true).value);
    } catch {
      return {
        count: 1,
        sample: [{ label: "Incompatible changes", mine: "Current local version", shared: "Current shared version" }],
        canKeep: false,
        choose: () => this.adopt(next, next),
      };
    }
    return { count: result.count, sample: result.rows, canKeep: true, choose: (keep) => this.adopt(next, keep ? useMine : useShared) };
  }
}
