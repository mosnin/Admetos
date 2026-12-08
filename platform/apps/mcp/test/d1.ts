import { DatabaseSync } from "node:sqlite";
import autonomy from "../migrations/0001_autonomy.sql?raw";
import decisions from "../migrations/0002_decisions.sql?raw";

/**
 * Enough of D1 for the meters, over Node's SQLite with the real migrations:
 * prepare, bind, all and batch (in one transaction, as D1 runs it). `down`
 * makes every call fail, as an unreachable database would; `batches` counts
 * round trips, which is what the meters promise to keep few.
 */
export function sqliteD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(autonomy);
  sqlite.exec(decisions);
  const state = { down: false, batches: 0, statements: 0 };
  const run = (sql: string, values: unknown[]) => ({ results: sqlite.prepare(sql).all(...values), success: true, meta: {} });
  const prepare = (sql: string) => {
    const statement = (values: unknown[]) => ({
      sql,
      values,
      bind: (...more: unknown[]) => statement([...values, ...more]),
      all: async () => {
        if (state.down) throw new Error("D1 is unreachable");
        state.batches++;
        state.statements++;
        return run(sql, values);
      },
      first: async () => {
        if (state.down) throw new Error("D1 is unreachable");
        state.batches++;
        state.statements++;
        return run(sql, values).results[0] ?? null;
      },
      run: async () => {
        if (state.down) throw new Error("D1 is unreachable");
        state.batches++;
        state.statements++;
        return run(sql, values);
      },
    });
    return statement([]);
  };
  const db = {
    prepare,
    async batch(statements: { sql: string; values: unknown[] }[]) {
      if (state.down) throw new Error("D1 is unreachable");
      state.batches++;
      state.statements += statements.length;
      sqlite.exec("BEGIN");
      try {
        const out = statements.map((s) => run(s.sql, s.values));
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { db: db as unknown as D1Database, sqlite, state, rows: (table: string) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all() };
}
