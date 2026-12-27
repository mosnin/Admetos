import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

/**
 * A D1-compatible adapter over node:sqlite, implementing exactly the subset
 * the worker uses (prepare/bind/first/all/run/batch). Same SQLite dialect as D1.
 */
type Value = string | number | null;

/** https://developers.cloudflare.com/d1/platform/limits/ */
export const D1_MAX_PARAMS = 100;

class Stmt {
  constructor(private db: DatabaseSync, readonly sql: string, private values: Value[] = []) {}
  bind(...values: unknown[]): Stmt {
    // D1 refuses a query with more than 100 bound parameters; so does the shim.
    if (values.length > D1_MAX_PARAMS) throw new Error(`too many SQL variables: ${values.length} > ${D1_MAX_PARAMS}`);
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
    // Local workerd includes writes performed by triggers in this number.
    // StatementSync.run().changes alone would miss the waiting counter.
    const total = this.db.prepare("SELECT total_changes() AS n");
    const before = Number(total.get()!.n);
    const r = this.db.prepare(this.sql).run(...this.values);
    const changes = Number(total.get()!.n) - before;
    return { success: true, results: [], meta: { changes, last_row_id: Number(r.lastInsertRowid) } };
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

export function testD1(): { d1: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) raw.exec(readFileSync(new URL(f, dir), "utf8"));
  const d1 = {
    prepare: (sql: string) => new Stmt(raw, sql),
    async batch(stmts: Stmt[]) {
      raw.exec("BEGIN");
      try {
        const out = stmts.map((s) => (/^\s*select/i.test(s.sql) ? s.allSync() : s.runSync()));
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { d1: d1 as unknown as D1Database, raw };
}
