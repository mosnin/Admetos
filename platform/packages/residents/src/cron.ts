/**
 * Five-field cron in UTC (minute hour day-of-month month day-of-week), the
 * schedule wake of ADR 0054. No seconds, no names, no `L`/`W`/`#`: a
 * schedule a person can read at a glance, and at most one fire a minute.
 * Day-of-month and day-of-week combine as classic cron does: when both are
 * restricted, either matching fires.
 */

export interface Cron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

const FIELDS: [lo: number, hi: number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

function field(src: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of src.split(",")) {
    const m = /^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!m) return null;
    const step = m[4] ? Number(m[4]) : 1;
    let a = lo;
    let b = hi;
    if (m[1] !== "*") {
      a = Number(m[2]);
      b = m[3] !== undefined ? Number(m[3]) : m[4] ? hi : a;
    }
    if (step < 1 || a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

/** The parsed schedule, or null when it is not one this grammar accepts. */
export function parseCron(expr: string): Cron | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const sets: Set<number>[] = [];
  for (let i = 0; i < 5; i++) {
    const s = field(parts[i]!, FIELDS[i]![0], FIELDS[i]![1]);
    if (!s) return null;
    sets.push(s);
  }
  const dow = sets[4]!;
  if (dow.has(7)) dow.add(0); // 7 is Sunday too
  return { minute: sets[0]!, hour: sets[1]!, dom: sets[2]!, month: sets[3]!, dow, domAny: parts[2] === "*", dowAny: parts[4] === "*" };
}

export function cronMatches(c: Cron, ms: number): boolean {
  const d = new Date(ms);
  if (!c.minute.has(d.getUTCMinutes()) || !c.hour.has(d.getUTCHours()) || !c.month.has(d.getUTCMonth() + 1)) return false;
  return dayMatches(c, d);
}

const MINUTE = 60_000;
/** How far ahead the next fire is looked for: a schedule that never fires within this (Feb 30) is treated as never. */
const HORIZON_MINUTES = 366 * 24 * 60;

function dayMatches(c: Cron, d: Date): boolean {
  const dom = c.dom.has(d.getUTCDate());
  const dow = c.dow.has(d.getUTCDay());
  if (c.domAny && c.dowAny) return true;
  if (c.domAny) return dow;
  if (c.dowAny) return dom;
  return dom || dow;
}

/**
 * The first whole minute strictly after `after` that the schedule matches,
 * or null. Skips whole months, days and hours that cannot match, so even a
 * yearly schedule is a few hundred steps.
 */
export function nextFire(c: Cron, after: number): number | null {
  let t = Math.floor(after / MINUTE) * MINUTE + MINUTE;
  const end = t + HORIZON_MINUTES * MINUTE;
  while (t < end) {
    const d = new Date(t);
    if (!c.month.has(d.getUTCMonth() + 1)) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    } else if (!dayMatches(c, d)) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    } else if (!c.hour.has(d.getUTCHours())) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() + 1);
    } else if (!c.minute.has(d.getUTCMinutes())) {
      t += MINUTE;
    } else {
      return t;
    }
  }
  return null;
}
