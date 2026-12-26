import { storageSchema } from "./sqlite-schema.js";

/**
 * A synchronous serializable transaction on one owner. No RPCs, promises or
 * calls to outside systems in a transaction. Use the outbox for those.
 * Keys are exact. A placement coordinate is never a record key.
 */
export interface Schedule {
  readonly queue: string;
  readonly at: number;
}
export interface DueKey {
  readonly key: string;
  readonly at: number;
}
export interface StoreReader {
  get(key: string): string | undefined;
  /** In ascending (at, key) order, exclusive of 'after'. */
  due(queue: string, through: number, limit: number, after?: DueKey): DueKey[];
}
export interface Transaction extends StoreReader {
  /** Replacing a row without a schedule removes its old schedule. */
  put(key: string, value: string, schedule?: Schedule): void;
  delete(key: string): void;
}
export interface AtomicStore {
  transaction<T>(work: (tx: Transaction) => T): T;
}

/** Namespaces beginning with an array are reserved by the SDK. Use app/... for product rows. */
export function storeKey(...parts: string[]): string {
  return JSON.stringify(["admetos", 1, ...parts]);
}

export class StoreFull extends Error {
  constructor() { super("Local store capacity reached"); }
}

const encoder = new TextEncoder();

function size(s: string, max: number): number {
  if (typeof s !== "string" || s.length > max || /[\u0000\ud800-\udfff]/u.test(s)) throw new TypeError("Invalid store string");
  const n = encoder.encode(s).length;
  if (n > max) throw new RangeError("Store string too large");
  return n;
}

function checkKey(key: string) {
  if (!size(key, 4096)) throw new RangeError("Expected a key");
}

function checkTime(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Expected milliseconds since epoch");
}

function scoped<T>(tx: Transaction, work: (tx: Transaction) => T): T {
  let active = true;
  const check = () => { if (!active) throw new Error("Transaction has ended"); };
  try {
    const result = work({
      get(key) { check(); checkKey(key); return tx.get(key); },
      put(key, value, schedule) {
        check();
        checkKey(key);
        size(value, 256 * 1024);
        if (schedule) { checkKey(schedule.queue); checkTime(schedule.at); }
        tx.put(key, value, schedule);
      },
      delete(key) { check(); checkKey(key); tx.delete(key); },
      due(queue, through, limit, after) {
        check();
        checkKey(queue);
        checkTime(through);
        if (after) { checkKey(after.key); checkTime(after.at); }
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("Expected 1 to 500 results");
        return tx.due(queue, through, limit, after);
      },
    });
    if (result && typeof (result as { then?: unknown }).then === "function") {
      void Promise.resolve(result).catch(() => {});
      throw new TypeError("Transactions must be synchronous");
    }
    return result;
  } finally {
    active = false;
  }
}

interface Row {
  value: string;
  schedule?: Schedule;
  bytes: number;
}

// SQLite BINARY orders well-formed UTF-8 by code point. Match that order here
// too, including supplementary characters vs characters in the BMP.
function compareKeys(a: string, b: string): number {
  const left = encoder.encode(a), right = encoder.encode(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return left.length - right.length;
}

/** Local runs only. Never evicts a receipt to admit a new operation. Byte limit covers payload, keys and queue names. */
export function memoryStore(opts: { maxRows?: number; maxBytes?: number } = {}): AtomicStore & {
  stats(): { rows: number; bytes: number };
  /** Sensitive, includes every row. Use only with synthetic fixtures in offline conformance tests. */
  snapshotForTests(): { key: string; value: string; schedule?: Schedule }[];
} {
  const { maxRows = 10_000, maxBytes = 16 * 1024 * 1024 } = opts;
  if (![maxRows, maxBytes].every((x) => Number.isSafeInteger(x) && x > 0)) throw new RangeError("Expected positive limits");
  const rows = new Map<string, Row>();
  let bytes = 0;
  let busy = false;
  return {
    stats: () => ({ rows: rows.size, bytes }),
    snapshotForTests() {
      if (busy) throw new Error("Complete the transaction before taking a snapshot");
      return [...rows.entries()].sort(([a], [b]) => compareKeys(a, b))
        .map(([key, { value, schedule }]) => ({ key, value, schedule: schedule && { ...schedule } }));
    },
    transaction<T>(work: (tx: Transaction) => T) {
      if (busy) throw new Error("Nested transactions are not supported");
      busy = true;
      const changes = new Map<string, Row | null>();
      const read = (key: string) => changes.has(key) ? changes.get(key) : rows.get(key);
      let count = rows.size, used = bytes;
      function write(key: string, next: Row | null) {
        const old = read(key);
        const nextSize = used + (next?.bytes ?? 0) - (old?.bytes ?? 0);
        const nextCount = count + Number(!!next) - Number(!!old);
        if (nextCount > maxRows || nextSize > maxBytes) throw new StoreFull();
        used = nextSize;
        count = nextCount;
        changes.set(key, next);
      }
      try {
        const result = scoped({
          get: (key) => read(key)?.value,
          put(key, value, schedule) {
            const bytes = encoder.encode(key).length + encoder.encode(value).length + (schedule ? encoder.encode(schedule.queue).length : 0);
            write(key, { value, bytes, schedule: schedule && { ...schedule } });
          },
          delete: (key) => write(key, null),
          due(queue, through, limit, after) {
            const found: DueKey[] = [];
            for (const key of new Set([...rows.keys(), ...changes.keys()])) {
              const due = read(key)?.schedule;
              if (!due || due.queue !== queue || due.at > through) continue;
              if (after && (due.at < after.at || (due.at === after.at && compareKeys(key, after.key) <= 0))) continue;
              found.push({ at: due.at, key });
            }
            return found.sort((a, b) => a.at - b.at || compareKeys(a.key, b.key)).slice(0, limit);
          },
        }, work);
        for (const [key, row] of changes) {
          if (row) rows.set(key, row);
          else rows.delete(key);
        }
        bytes = used;
        return result;
      } finally {
        busy = false;
      }
    },
  };
}

// Both drivers accept positional strings and numbers. Use SQL NULL for
// unscheduled rows so better-sqlite3's named-parameter overload is unambiguous.
type Binding = string | number;
type Query = (statement: string, ...params: Binding[]) => unknown[];

const due = "SELECT k, at FROM admetos_sdk_v1 WHERE queue = ? AND at <= ?";

function sqlStore(query: Query, run: <T>(work: () => T) => T): AtomicStore {
  for (const sql of storageSchema()) query(sql);
  let busy = false;
  const tx: Transaction = {
    get(key) {
      const row = query("SELECT v FROM admetos_sdk_v1 WHERE k = ?", key)[0] as { v: string } | undefined;
      return row?.v;
    },
    put(key, value, schedule) {
      const insert = "INSERT INTO admetos_sdk_v1(k, v, queue, at) VALUES ";
      const update = " ON CONFLICT(k) DO UPDATE SET v=excluded.v, queue=excluded.queue, at=excluded.at";
      if (schedule) query(insert + "(?, ?, ?, ?)" + update, key, value, schedule.queue, schedule.at);
      else query(insert + "(?, ?, NULL, NULL)" + update, key, value);
    },
    delete(key) { query("DELETE FROM admetos_sdk_v1 WHERE k = ?", key); },
    due(queue, through, limit, after) {
      const tail = " ORDER BY at, k LIMIT ?";
      const rows = after
        ? query(due + " AND (at, k) > (?, ?)" + tail, queue, through, after.at, after.key, limit)
        : query(due + tail, queue, through, limit);
      return (rows as { k: string; at: number }[]).map(({ k, at }) => ({ key: k, at }));
    },
  };
  return {
    transaction<T>(work: (tx: Transaction) => T) {
      if (busy) throw new Error("Nested transactions are not supported");
      busy = true;
      try { return run(() => scoped(tx, work)); }
      finally { busy = false; }
    },
  };
}

/** The subset shared by node:sqlite DatabaseSync and better-sqlite3. The caller owns the connection. */
export interface SQLiteConnection {
  exec(sql: string): unknown;
  prepare(sql: string): {
    all(...bindings: Binding[]): unknown[];
    run(...bindings: Binding[]): unknown;
  };
}

/** A dedicated connection. BEGIN IMMEDIATE obtains the writer lock before any read or grant check. */
export function sqliteStore(db: SQLiteConnection): AtomicStore {
  const statements = new Map<string, ReturnType<SQLiteConnection["prepare"]>>();
  return sqlStore((sql, ...params) => {
    let stmt = statements.get(sql);
    if (!stmt) { stmt = db.prepare(sql); statements.set(sql, stmt); }
    if (sql.startsWith("SELECT")) return stmt.all(...params);
    stmt.run(...params);
    return [];
  }, (work) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* SQLite may have already rolled back */ }
      throw error;
    }
  });
}

export interface DurableStorage {
  sql: { exec(sql: string, ...bindings: Binding[]): Iterable<unknown> };
  transactionSync<T>(work: () => T): T;
}

/** SQLite-backed Durable Objects own their transaction boundaries. No manual BEGIN in a Worker. */
export function durableObjectStore(storage: DurableStorage): AtomicStore {
  return sqlStore((sql, ...params) => Array.from(storage.sql.exec(sql, ...params)), (work) => storage.transactionSync(work));
}
