import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

/**
 * A D1-compatible adapter over node:sqlite, implementing exactly the subset
 * the worker uses (prepare/bind/first/all/run/batch). Same SQLite dialect as D1.
 */
type Value = string | number | null;

class Stmt {
  constructor(private db: DatabaseSync, readonly sql: string, private values: Value[] = []) {}
  bind(...values: unknown[]): Stmt {
    // D1 binds at most 100 parameters to one statement; refuse more here, so a list built into SQL fails a test.
    if (values.length > 100) throw new Error(`D1 binds at most 100 parameters, not ${values.length}`);
    return new Stmt(this.db, this.sql, values.map(toValue));
  }
  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.values) as T | undefined) ?? null;
  }
  async all<T>() {
    return { success: true, results: this.db.prepare(this.sql).all(...this.values) as T[], meta: { changes: 0 } };
  }
  async run() {
    return this.runSync();
  }
  runSync() {
    const r = this.db.prepare(this.sql).run(...this.values);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  allSync() {
    return { success: true, results: this.db.prepare(this.sql).all(...this.values), meta: { changes: 0 } };
  }
}

function toValue(v: unknown): Value {
  if (v === undefined || v === null) return null;
  if (typeof v === "string" || typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  throw new Error(`unsupported bind value: ${typeof v}`);
}

const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** The migration files, in the order D1 applies them. */
export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort();
}

/** Apply migration files to a database, the way `wrangler d1 migrations apply` does: each file once, in order, each in one transaction. */
export function migrate(raw: DatabaseSync, files: string[]) {
  for (const f of files) {
    raw.exec("BEGIN");
    try {
      raw.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
      raw.exec("COMMIT");
    } catch (err) {
      raw.exec("ROLLBACK");
      throw err;
    }
  }
}

/** A database migrated from empty: every migration, or only those before `stopBefore`. */
export function testD1(stopBefore?: string): { d1: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  migrate(raw, migrationFiles().filter((f) => !stopBefore || f < stopBefore));
  return { d1: wrap(raw), raw };
}

export function wrap(raw: DatabaseSync): D1Database {
  const d1 = {
    prepare: (sql: string) => new Stmt(raw, sql),
    async batch(stmts: Stmt[]) {
      raw.exec("BEGIN");
      try {
        // WITH queries can return rows too. Inspect the prepared statement
        // so a batched recursive listing behaves like a D1 read.
        const out = stmts.map((s) => (raw.prepare(s.sql).columns().length ? s.allSync() : s.runSync()));
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return d1 as unknown as D1Database;
}

/** Interrupt exactly one local transaction. Disarm before invoking the
 * callback so a concurrent command can safely match the same SQL.
 * Throw before commit to model a rejected write, or after to lose its reply.
 */
export function interceptBatch(
  db: D1Database,
  match: RegExp,
  run: (commit: () => Promise<D1Result[]>) => Promise<D1Result[]>,
) {
  const batch = db.batch.bind(db);
  let armed = true;
  db.batch = (async (statements: D1PreparedStatement[]) => {
    const commit = () => batch(statements);
    if (!armed || !statements.some((s) => s instanceof Stmt && match.test(s.sql))) return commit();
    armed = false;
    return run(commit);
  }) as D1Database["batch"];
  return () => !armed;
}
