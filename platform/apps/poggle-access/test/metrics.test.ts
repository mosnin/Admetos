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

it('reads committed work across page boundaries, checks the full digest and rejects extra dimensions', async () => {
  const db = new Database(':memory:')
  for (const file of ['0001_poggle_windows.sql', '0002_poggle_receipts.sql'])
    db.exec(readFileSync(new URL('../telemetry/' + file, import.meta.url), 'utf-8'))
  const env = { METRICS: d1(db) } as Env
  const start = Math.floor(Date.now() / 60000) * 60000 - 60000
  const window = {
    id: 'f'.repeat(32),
    org: 'org_private',
    start,
    bins: [],
    signals: { tokens: 12, claims: 3, passed: 1 },
  }
  const receipt = await ingest(env, window)
  expect(await ingest(env, { ...window, signals: { passed: 1, claims: 3, tokens: 12 } })).toEqual(receipt)
  const saved = JSON.parse(
    (db.prepare('SELECT payload FROM poggle_worker_windows').get() as { payload: string }).payload,
  )
  expect(saved).toMatchObject({ version: 2, bins: [], signals: window.signals })
  expect(Object.keys(saved.signals)).toEqual(['claims', 'passed', 'tokens'])
  await expect(ingest(env, { ...window, signals: { tokens: 13 } })).rejects.toThrow()
  for (const signals of [
    { freeform: 123 },
    { tokens: -1 },
    { passed: 3.5 },
    {},
    null,
    { tokens: '123456' },
  ]) {
    await expect(ingest(env, { ...window, signals: signals as any })).rejects.toThrow('invalid_signals')
  }
  const b = {
    channel: 'agent',
    operation: 'workflow',
    calls: 1,
    denied: 0,
    conflicts: 0,
    errors: 0,
    replays: 0,
    elapsed: 80,
    peak: 80,
    histogram: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
  }
  await expect(ingest(env, { ...window, bins: [b, b] })).rejects.toThrow('duplicate_rows')
  // Two minutes with many windows let us exercise the keyset boundary even on a tie.
  for (let n = 0; n < 196; n++)
    await ingest(env, {
      ...window,
      start: start - 60000 * Math.floor(n / 120),
      id: n.toString(16).padStart(32, '0'),
      bins: [b],
    })
  const monitorData = await monitor(env, window.org, 60)
  expect(monitorData.windows).toBe(197)
  expect(monitorData.summary).toMatchObject({ calls: 196, p95UpperMs: 100 })
  expect(monitorData.signals).toEqual({ tokens: 2364, claims: 591, passed: 197 })
  expect(monitorData.series.map((x) => x.signals.claims)).toEqual([228, 363])
  expect((await monitor(env, 'org_elsewhere', 60)).signals).toEqual({})
  expect(monitorData.operations[0]).toMatchObject({ name: 'workflow', calls: 196 })
})

it('monitors processor submissions separately from blocked attempts without accepting an input or processor identifier', async () => {
  const db = new Database(':memory:')
  for (const file of ['0001_poggle_windows.sql', '0002_poggle_receipts.sql'])
    db.exec(readFileSync(new URL('../telemetry/' + file, import.meta.url), 'utf-8'))
  const env = { METRICS: d1(db) } as Env
  const start = Math.floor(Date.now() / 60000) * 60000 - 60000
  const window = {
    id: 'e'.repeat(32),
    org: 'org_build',
    start,
    bins: [],
    signals: { builtinsFinished: 17, builtinsBlocked: 1 },
  }
  await ingest(env, window)
  await ingest(env, window)
  const report = await monitor(env, 'org_build', 60)
  expect(report.signals).toEqual(window.signals)
  expect(report.warnings.some((s) => s.includes('built-in step'))).toBe(true)
  await expect(ingest(env, { ...window, id: 'c'.repeat(32), signals: { rule: 4 } })).rejects.toThrow(
    'invalid_signals',
  )
  expect((await monitor(env, 'org_unrelated', 60)).signals).toEqual({})
})

it('counts incident transitions once and previews only service traffic in private minute history', async () => {
  const db = new Database(':memory:')
  for (const file of ['0001_poggle_windows.sql', '0002_poggle_receipts.sql'])
    db.exec(readFileSync(new URL('../telemetry/' + file, import.meta.url), 'utf-8'))
  const env = { METRICS: d1(db) } as Env
  const start = Math.floor(Date.now() / 60000) * 60000 - 120000,
    org = 'org_incidents'
  const signals = {
    incidentsOpened: 5,
    incidentsAcknowledged: 3,
    incidentsResolved: 1,
    incidentsRecovered: 2,
    incidentsStopped: 1,
  }
  const b = {
    channel: 'agent',
    operation: 'read',
    calls: 6,
    denied: 1,
    conflicts: 0,
    errors: 1,
    replays: 0,
    elapsed: 900,
    peak: 250,
    histogram: [0, 0, 1, 5, 0, 0, 0, 0, 0, 0],
  }
  const bins = [
    b,
    { ...b, operation: 'dispatch' },
    { ...b, channel: 'mcp' },
    { ...b, channel: 'browser', operation: 'monitor' },
  ]
  const frame = { org, id: 'a'.repeat(32), start, signals, bins }
  const proof = await ingest(env, frame)
  expect(await ingest(env, frame)).toEqual(proof)
  const view = await monitor(env, org, 60)
  expect(view.summary.calls).toBe(24)
  expect(view.signals).toEqual(signals)
  expect(view.series[0]?.objectives).toEqual([
    {
      channel: 'agent',
      calls: 12,
      denied: 2,
      conflicts: 0,
      errors: 2,
      histogram: [0, 0, 2, 10, 0, 0, 0, 0, 0, 0],
    },
    { channel: 'mcp', calls: 6, denied: 1, conflicts: 0, errors: 1, histogram: b.histogram },
  ])
  expect((await monitor(env, org, 360)).series[0]).not.toHaveProperty('objectives')
  expect((await monitor(env, 'org_another', 60)).series).toEqual([])
  for (const extra of [
    { incidentId: 1 },
    { objective: 1 },
    { incidentsOpened: 'token' },
    { incidentsResolved: -1 },
  ]) {
    await expect(ingest(env, { ...frame, signals: { ...signals, ...extra } as any })).rejects.toThrow(
      'invalid_signals',
    )
  }
  db.close()
})

it('accepts only aggregate reader usage and outcomes, emits operator warnings and isolates organizations', async () => {
  const db = new Database(':memory:')
  for (const file of ['0001_poggle_windows.sql', '0002_poggle_receipts.sql'])
    db.exec(readFileSync(new URL('../telemetry/' + file, import.meta.url), 'utf-8'))
  const env = { METRICS: d1(db) } as Env
  const org = 'org_evidence'
  const signals = {
    readerStarted: 9,
    readerCompleted: 6,
    readerBlocked: 2,
    readerTimeouts: 1,
    readerNoMatch: 1,
    readerUnknown: 1,
    readerApproved: 3,
    readerReturned: 2,
    readerInputTokens: 6000,
    readerOutputTokens: 60,
    readerMicros: 397,
    readerElapsedMs: 9024,
  }
  const frame = {
    id: 'd'.repeat(32),
    start: Math.floor(Date.now() / 60000) * 60000 - 60000,
    org,
    bins: [],
    signals,
  }
  const receipt = await ingest(env, frame)
  expect(await ingest(env, frame)).toEqual(receipt)
  const report = await monitor(env, org, 60)
  expect(report.signals).toEqual(signals)
  expect(report.warnings).toHaveLength(3)
  expect((await monitor(env, 'org_unrelated', 60)).signals).toEqual({})
  for (const k of [
    'question',
    'passages',
    'source',
    'readerActor',
    'readerProject',
    'readerId',
    'selection',
  ])
    await expect(ingest(env, { ...frame, id: 'e'.repeat(32), signals: { [k]: 1 } })).rejects.toThrow(
      'invalid_signals',
    )
  db.close()
})
