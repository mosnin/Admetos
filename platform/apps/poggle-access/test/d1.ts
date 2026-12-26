import type Database from 'better-sqlite3'
// Adapt local SQLite to the small subset used by the gateway and directory.
export function d1(db: Database.Database) {
  const prepare = (sql: string, values: unknown[] = []) => {
    const query = () => db.prepare(sql)
    return {
      bind: (...args: unknown[]) => prepare(sql, args),
      first: async (column?: string) => {
        const row = query().get(...values) as Record<string, unknown> | undefined
        return (column ? row?.[column] : row) ?? null
      },
      all: async () => ({ success: true, results: query().all(...values) }),
      run: async () => ({ success: true, meta: { changes: query().run(...values).changes } }),
    }
  }
  return { prepare } as unknown as D1Database
}
