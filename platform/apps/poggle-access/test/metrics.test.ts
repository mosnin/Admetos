import { expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { ingest, monitor, prune } from '../src/metrics.js'
import { d1 } from './d1.js'
import type { Env } from '../src/shared.js'
it('accepts only aggregate windows, checks a receipt once, partitions by workspace and prunes old snapshots', async () => {
  const db = new Database(':memory:')
  db.exec(readFileSync(new URL('../telemetry/0001_poggle_windows.sql', import.meta.url), 'utf-8'))
  db.exec(readFileSync(new URL('../telemetry/0002_poggle_receipts.sql', import.meta.url), 'utf-8'))
  const env = { METRICS: d1(db) } as Env
  const start = Math.floor(Date.now() / 60000) * 60000
  const bin = {
    channel: 'mcp',
    operation: 'plan',
    calls: 10,
    denied: 1,
    conflicts: 2,
    errors: 1,
    replays: 1,
    elapsed: 750,
    peak: 200,
    histogram: [4, 1, 4, 1, 0, 0, 0, 0, 0, 0],
    other: 'secret value',
  }
  const frame = { id: 'a'.repeat(32), org: 'org_private', start, bins: [bin] }
  const receipt = await ingest(env, frame)
  expect(await ingest(env, frame)).toMatchObject(receipt)
  await expect(ingest(env, { ...frame, bins: [{ ...bin, denied: 0 }] })).rejects.toThrow()
  const saved = JSON.stringify(db.prepare('SELECT * FROM poggle_worker_windows').all())
  expect(saved).not.toContain('org_private')
  expect(saved).not.toContain('secret value')
  const view = await monitor(env, frame.org, 60)
  expect(view.summary).toMatchObject({ calls: 10, p95UpperMs: 250, average: 75 })
  expect(view.warnings.length).toBe(1)
  expect((await monitor(env, 'another', 60)).summary.calls).toBe(0)
  await expect(ingest(env, { ...frame, bins: [{ ...bin, operation: 'arbitrary' }] })).rejects.toThrow(
    'invalid_dimensions',
  )
  await expect(ingest(env, { ...frame, bins: [{ ...bin, calls: 99 }] })).rejects.toThrow(
    'invalid_histogram',
  )
  await prune(env, start + 31 * 86400000)
  expect(db.prepare('SELECT * FROM poggle_worker_windows').all()).toHaveLength(0)
})
