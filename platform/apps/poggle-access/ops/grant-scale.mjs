// Synthetic rehearsal on an isolated SQLite database. No D1 or network.
// Replay the same reads before and after applying the additive migration.
// Time is diagnostic. Exact projected data and bounded query plans are gates.
import { runnerQuery, grantsQuery, grantCounts, organizationCount } from '../src/grant-queries.ts'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
const db = new Database(':memory:')
const ddl = (name) => readFileSync(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8')
db.exec(ddl('0001_access'))
const now = 1800000000000
const org = 'test-team'
const project = 'task-000'
const history = 150000
const active = 4999
const rowid = Number.MAX_SAFE_INTEGER
const insert = db.prepare(`INSERT INTO project_grants
  (id,org,project,name,issuer,member,membership_version,token_hash,subject,permissions,created,expires,revoked,operation)
  VALUES(?,?,?,'Review','Test','member',1,?,?,?,?,?,?,?)`)
const mint = (n, team, series, live) => {
  const id = 'sample-' + n
  const subject = n % 5 === 0 ? 'agent:' + id : null
  const perms = n % 9 === 0 ? '["witness"]' : n % 7 === 0 ? '["read","deliver"]' : '["read","work"]'
  const key = 'task-' + String(series).padStart(3, '0')
  insert.run(
    id,
    team,
    key,
    subject ? null : id,
    subject,
    perms,
    now - 700000 + n,
    live ? now + 1 + n : now - n,
    !live && n % 3 === 0 ? now - 200000 : null,
    id,
  )
}
db.transaction(() => {
  for (let n = 0; n < history; n++) mint(n, n % 4 ? org : 'team-' + (n % 257), n % 100, false)
  for (let n = 1; n <= active; n++) mint(history + n, org, Math.floor(n / 7) % 50, true)
})()
const reads = [
  ['runners', runnerQuery('direct', false), [org, project, now, rowid], 'grants_project_expiry'],
  ['delegated', runnerQuery('agent', false), [org, project, now, rowid], 'grants_project_expiry'],
  ['missing', runnerQuery('direct', false), [org, 'task-091', now, rowid], 'grants_project_expiry'],
  ['receivers', grantsQuery(true), [org, rowid, project, now], 'grants_project_expiry'],
  ['active', grantCounts, ['user:Test', 1, 'member', 'Test', org, project, now], 'grants_project_expiry'],
  ['admission', organizationCount, [org, now], 'grants_workspace_expiry'],
  ['absent', grantsQuery(false), ['no-active-work', rowid], 'grants_history_cursor'],
  ['other', grantsQuery(false), ['team-198', history / 2], 'grants_history_cursor'],
  ['history', grantsQuery(false), [org, history / 2], 'grants_history_cursor'],
]
function measure(indexed) {
  const values = {},
    ms = {},
    indexes = {}
  for (const [key, source, args, expected] of reads) {
    const query = indexed ? source : source.replace('ORDER BY +rowid', 'ORDER BY rowid')
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + query)
      .all(...args)
      .map((p) => p.detail)
    indexes[key] = plan.join(' / ')
    if (indexed) {
      assert.ok(
        // After ANALYZE, SQLite can seek the dense tenant's primary rowid
        // range (three of every four historical rows). Sparse and absent
        // tenants must still use the organization-specific cursor index.
        plan.some(
          (p) =>
            p.includes(expected) ||
            (key === 'history' && p.includes('USING INTEGER PRIMARY KEY (rowid<?)')),
        ),
        key + ' ' + plan,
      )
      assert.ok(plan.every((p) => !p.startsWith('SCAN project_grants')))
    }
    const stmt = db.prepare(query)
    values[key] = stmt.all(...args)
    const times = []
    for (let i = 0; i < (indexed ? 25 : 5); i++) {
      const t = performance.now()
      const items = stmt.all(...args)
      times.push(performance.now() - t)
      assert.deepEqual(items, values[key])
    }
    ms[key] = +times.sort((a, b) => a - b)[Math.floor(times.length / 2)].toFixed(4)
  }
  return { values, indexes, ms }
}
const storage = () => db.pragma('page_count', { simple: true }) * db.pragma('page_size', { simple: true })
const old = measure(false)
const initial = storage()
const migration = ddl('0002_grant_reads')
db.exec(migration)
db.exec(migration)
const current = measure(true)
assert.deepEqual(current.values, old.values)
db.exec('ANALYZE')
const optimized = measure(true)
assert.deepEqual(optimized.values, old.values)
assert.equal(current.values.admission[0].n, active)
assert.equal(current.values.runners.length, 51)
assert.equal(current.values.missing.length, 0)
assert.equal(current.values.absent.length, 0)
assert.equal(current.values.history.length, 101)
assert.ok(current.values.other.length > 0 && current.values.other.length < 101)
assert.equal(db.prepare('SELECT count(*) n FROM access_events').get().n, active + history)
console.log(
  JSON.stringify({
    synthetic: true,
    history,
    active,
    addedBytes: storage() - initial,
    beforeMedianMs: old.ms,
    afterMedianMs: current.ms,
    plans: current.indexes,
    optimizedPlans: optimized.indexes,
  }),
)
db.close()
