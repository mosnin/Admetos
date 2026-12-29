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

it('returns only the closed range to the trusted binding, rechecks stored receipts and excludes changed rows', async () => {
  const db = new Database(':memory:')
  for (const name of ['0001_poggle_windows', '0002_poggle_receipts'])
    db.exec(readFileSync(new URL('../telemetry/' + name + '.sql', import.meta.url), 'utf8'))
  const env = { METRICS: d1(db) } as Env
  const org = 'org_history',
    now = Date.now(),
    end = Math.floor(now / 60000) * 60000
  const emit = async (index: number, owner = org) =>
    ingest(
      env,
      {
        org: owner,
        start: end - index * 60000,
        id: crypto.randomUUID().replaceAll('-', ''),
        bins: [],
        signals: { passed: 1 },
      },
      now,
    )
  await emit(61)
  const earliest = await emit(60)
  const last = await emit(1)
  await emit(0)
  await emit(2, 'org_unrelated')
  const view = await monitor(env, org, 60, now, end)
  expect(view).toMatchObject({ since: end - 60 * 60000, windows: 2, fetched: 2, signals: { passed: 2 } })
  expect(view.receiptList).toMatchObject({ end, truncated: false })
  expect(view.receiptList!.rows.map(([t, k]) => [t, k])).toEqual([
    [end - 60000, last.digest],
    [end - 3600000, earliest.digest],
  ])
  const legacy = await monitor(env, org, 60, now)
  expect(legacy.windows).toBe(3)
  expect(legacy).not.toHaveProperty('receiptList')
  expect(JSON.stringify(view)).not.toContain(org)
  expect(JSON.stringify(view)).not.toContain(last.id)
  await expect(monitor(env, org, 60, now, end + 60000)).rejects.toThrow('invalid_range')
  await expect(monitor(env, org, 60, now, end - 180000)).rejects.toThrow('invalid_range')
  // Simulate a restore from a different snapshot in the isolated database.
  db.prepare(
    "UPDATE poggle_worker_windows SET payload=json_set(payload,'$.signals.passed',47) WHERE digest=?",
  ).run(last.digest)
  const restored = await monitor(env, org, 60, now, end)
  expect(restored).toMatchObject({ windows: 1, fetched: 2, signals: { passed: 1 } })
  expect(restored.receiptList!.rows[0]![1]).toBeNull()
  expect(restored.warnings.join(' ')).toContain('excluded from the totals')
  expect((await monitor(env, 'org_unrelated', 60, now, end)).signals).toEqual({ passed: 1 })
  db.close()
})

it('checks a complete day with bounded keyset reads and the same cost as the standard chart', async () => {
  const db = new Database(':memory:')
  try {
    for (const name of ['0001_poggle_windows', '0002_poggle_receipts'])
      db.exec(readFileSync(new URL('../telemetry/' + name + '.sql', import.meta.url), 'utf8'))
    const store = d1(db)
    let reads = 0
    const env = {
      METRICS: {
        prepare(sql: string) {
          if (sql.startsWith('SELECT')) reads++
          return store.prepare(sql)
        },
      },
    } as unknown as Env
    const now = Date.now(),
      end = Math.floor(now / 60000) * 60000,
      org = 'org_day'
    const shape = Array.from({ length: 25 }, (_, i) => ({
      channel: ['agent', 'browser', 'product', 'system', 'mcp'][i % 5]!,
      operation: ['plan', 'read', 'review', 'dispatch', 'verify'][Math.floor(i / 5)]!,
      calls: 10000,
      denied: 1,
      conflicts: 2,
      errors: 1,
      replays: 30,
      elapsed: 1000000,
      peak: 100,
      histogram: [0, 0, 10000, 0, 0, 0, 0, 0, 0, 0],
    }))
    for (let i = 0; i <= 1441; i++) {
      await ingest(
        env,
        {
          org,
          start: end - i * 60000,
          id: crypto.randomUUID().replaceAll('-', ''),
          bins: shape,
          signals: { planned: 5, claims: 11, passed: 8, tokens: 30000000 },
        },
        now,
      )
    }
    reads = 0
    const t = performance.now()
    const report = await monitor(env, org, 1440, now, end)
    const ms = Math.round(performance.now() - t)
    const pages = reads
    const list = report.receiptList!
    const bytes = JSON.stringify(list).length
    expect(report.windows).toBe(1440)
    expect(report.signals.tokens).toBe(43200000000)
    expect(report.summary.calls).toBe(360000000)
    expect(report.summary.errors).toBe(36000)
    expect(new Set(list.rows.map((row) => row[0])).size).toBe(1440)
    expect(list.rows.every((row, i) => row[0] === end - (i + 1) * 60000 && row[1]?.length === 43)).toBe(
      true,
    )
    expect(list.truncated).toBe(false)
    expect(bytes).toBeLessThan(128 * 1024)
    expect(pages).toBeLessThanOrEqual(16)
    reads = 0
    await monitor(env, org, 1440, now)
    expect(pages).toBeLessThanOrEqual(reads)
    if (process.env.POGGLE_METRICS_BENCH)
      console.log(
        JSON.stringify({
          synthetic: true,
          minutes: list.rows.length,
          operations: report.summary.calls,
          pages,
          bytes,
          localMs: ms,
        }),
      )
  } finally {
    db.close()
  }
}, 30000)

it('detects an incomplete period and never returns rounded signal counters', async () => {
  const db = new Database(':memory:')
  try {
    for (const name of ['0001_poggle_windows', '0002_poggle_receipts'])
      db.exec(readFileSync(new URL('../telemetry/' + name + '.sql', import.meta.url), 'utf8'))
    const env = { METRICS: d1(db) } as Env
    const now = Date.now(),
      end = Math.floor(now / 60000) * 60000
    const emit = async (org: string, tokens: number) =>
      ingest(
        env,
        {
          org,
          start: end - 60000,
          id: crypto.randomUUID().replaceAll('-', ''),
          bins: [],
          signals: { tokens },
        },
        now,
      )
    for (let i = 0; i < 2000; i++) await emit('org_full', 1)
    expect((await monitor(env, 'org_full', 60, now, end)).receiptList?.truncated).toBe(false)
    await emit('org_full', 1)
    const partial = await monitor(env, 'org_full', 60, now, end)
    expect(partial.receiptList?.truncated).toBe(true)
    expect(partial.windows).toBe(2000)
    for (let i = 0; i < 90; i++) await emit('org_large', 1e14)
    expect((await monitor(env, 'org_large', 60, now, end)).signals.tokens).toBe(9e15)
    await emit('org_large', 1e14)
    await expect(monitor(env, 'org_large', 60, now, end)).rejects.toThrow('aggregate_overflow')
  } finally {
    db.close()
  }
}, 30000)
