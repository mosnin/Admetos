import { expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { ingest, monitor } from '../src/metrics.js'
import { workspaceMeters } from '../src/workspace-meters.js'
import { d1 } from './d1.js'
import type { Env } from '../src/shared.js'

const minute = 60000
const end = Math.floor(Date.now() / minute) * minute
const subject = 'manager'
const org = 'engineering'
const clock = () => end + 23500
const metrics = {
  channel: 'mcp',
  operation: 'dispatch',
  calls: 10,
  denied: 1,
  conflicts: 2,
  errors: 1,
  replays: 1,
  elapsed: 750,
  peak: 170,
  histogram: [4, 1, 4, 1, 0, 0, 0, 0, 0, 0],
}

function fixture() {
  const db = new Database(':memory:')
  db.exec(`CREATE TABLE user(id TEXT,name TEXT,emailVerified INTEGER);
   CREATE TABLE member(id TEXT,userId TEXT,organizationId TEXT,role TEXT);
   CREATE TABLE organization(id TEXT,slug TEXT,name TEXT,metadata TEXT);
   CREATE TABLE membershipVersion(organizationId TEXT,userId TEXT,version INTEGER);
   INSERT INTO user VALUES ('manager','Hidden name',1),('viewer','Private user',1),('former','Former',0);
   INSERT INTO member VALUES ('a','manager','engineering','owner'),('b','viewer','engineering','member'),('c','former','engineering','admin'),('d','manager','other','admin');
   INSERT INTO organization VALUES ('engineering','eng','Engineering','{}'),('other','other','Other','{}');
   INSERT INTO membershipVersion VALUES ('engineering','manager',1);`)
  for (const name of ['0001_poggle_windows', '0002_poggle_receipts'])
    db.exec(readFileSync(new URL('../telemetry/' + name + '.sql', import.meta.url), 'utf8'))
  const requests: { org: string; minutes: number; rows: number }[] = []
  const env = { DIRECTORY: d1(db), METRICS: d1(db) } as Env
  env.POGGLE_RECEIPTS = {
    compare: async (org, minutes, central, fetched) => {
      expect(fetched).toBe(central.rows.length)
      requests.push({ org, minutes, rows: fetched })
      const bad = central.rows.filter(([, digest]) => !digest).length
      const matched = fetched - bad
      return {
        schema: 'poggle.meter-check/1',
        org,
        minutes,
        end,
        checked: clock(),
        status: bad ? 'review' : fetched ? 'matched' : 'empty',
        matched,
        discrepancies: bad,
        unobserved: minutes - fetched,
        outstanding: 0,
        p95DelayMs: matched ? 13000 : null,
      }
    },
  }
  const read = (user = subject, workspace = org, minutes = 60) =>
    workspaceMeters(env, user, workspace, minutes, clock)
  return { env, db, read, requests }
}
async function seed(env: Env, n: number, workspace = org) {
  return ingest(
    env,
    {
      id: n.toString(16).padStart(32, '0'),
      org: workspace,
      start: end - n * minute,
      bins: [metrics],
      signals: {
        claims: 3,
        planned: 2,
        passed: 2,
        held: 1,
        reviewAccepted: 1,
        cents: 8,
        tokens: 51,
        incidentsOpened: 1,
      },
    },
    clock(),
  )
}
it('authorizes a current manager twice, separates workspaces and sends no private data to Accounts', async () => {
  const { env, read, requests, db } = fixture()
  const receipt = await seed(env, 1)
  await seed(env, 0)
  await seed(env, 61)
  await seed(env, 1, 'other')
  for (const [id, scope] of [
    ['viewer', org],
    ['former', org],
    ['unknown', org],
    [subject, 'missing'],
    [subject, 'poggle_platform_status_v1'],
  ] as const)
    expect(await read(id, scope)).toBeNull()
  expect(await read(subject, org, 15)).toBeNull()
  expect(requests).toHaveLength(0)
  const result = await read()
  expect(result).toMatchObject({
    schema: 'poggle.workspace-meters/1',
    minutes: 60,
    end,
    status: 'matched',
    matched: 1,
    values: {
      calls: 10,
      errors: 1,
      denied: 1,
      conflicts: 2,
      p95UpperMs: 250,
      traffic: { mcp: 10, agent: 0 },
      signals: { claims: 3, passed: 2, held: 1, reviewAccepted: 1, planned: 2 },
    },
  })
  expect(await read(subject, 'other', 1440)).toMatchObject({ status: 'matched', matched: 1, org: 'other' })
  expect(await read(subject, org, 360)).toMatchObject({ matched: 2, values: { calls: 20 } })
  for (const k of [
    subject,
    receipt.digest,
    receipt.id,
    'Hidden name',
    'payload',
    'digest',
    'receiptList',
    'dispatch',
  ])
    expect(JSON.stringify(result)).not.toContain(k)
  const compare = env.POGGLE_RECEIPTS!.compare
  env.POGGLE_RECEIPTS!.compare = async (...args) => {
    const answer = await compare(...args)
    db.exec('UPDATE membershipVersion SET version=version+1')
    return answer
  }
  expect(await read()).toBeNull()
  env.POGGLE_RECEIPTS!.compare = async (...args) => {
    db.exec("UPDATE member SET role='member' WHERE id='a'")
    return compare(...args)
  }
  expect(await read()).toBeNull()
  db.close()
})
it('withholds all totals on incomplete collection, damaged storage, scope changes and service loss', async () => {
  const { env, read, db } = fixture()
  expect(await read()).toMatchObject({ status: 'empty', unobserved: 60 })
  const { digest } = await seed(env, 1)
  const compare = env.POGGLE_RECEIPTS!.compare
  for (const x of [
    { org: 'other' },
    { end: end - minute },
    { checked: clock() - minute * 2 },
    { unobserved: 8 },
    { matched: 0, unobserved: 60, status: 'empty', p95DelayMs: null },
    { minutes: 1440 },
    { discrepancies: 1 },
    { status: 'review' },
  ]) {
    env.POGGLE_RECEIPTS!.compare = async (...args) => Object.assign({}, await compare(...args), x)
    expect(await read()).toBeNull()
  }
  env.POGGLE_RECEIPTS!.compare = async (...args) =>
    Object.assign({}, await compare(...args), {
      status: 'waiting',
      outstanding: 1,
      matched: 0,
      p95DelayMs: null,
    })
  const partial = await read()
  expect(partial).toMatchObject({ status: 'waiting', outstanding: 1 })
  expect(partial).not.toHaveProperty('values')
  env.POGGLE_RECEIPTS!.compare = compare
  db.prepare(
    "UPDATE poggle_worker_windows SET payload=replace(payload,'claims','missed') WHERE digest=?",
  ).run(digest)
  const damaged = await read()
  expect(damaged).toMatchObject({ status: 'review', discrepancies: 1 })
  expect(damaged).not.toHaveProperty('values')
  env.POGGLE_RECEIPTS!.compare = async () => {
    throw new Error('Private service detail')
  }
  expect(await read()).toBeNull()
  delete env.POGGLE_RECEIPTS
  expect(await read()).toBeNull()
  db.close()
})
it('compares a full day of minute evidence across storage pages with a fixed response size', async () => {
  const { env, read, requests, db } = fixture()
  for (let i = 1; i <= 1440; i++) await seed(env, i)
  for (const minutes of [60, 360, 1440]) {
    const answer = await read(subject, org, minutes)
    expect(answer).toMatchObject({
      matched: minutes,
      unobserved: 0,
      status: 'matched',
      values: {
        calls: 10 * minutes,
        signals: {
          reviewAccepted: minutes,
          claims: 3 * minutes,
          planned: 2 * minutes,
          incidentsOpened: minutes,
        },
      },
    })
    expect(JSON.stringify(answer).length).toBeLessThan(1800)
  }
  expect(requests.map((r) => r.rows)).toEqual([60, 360, 1440])
  db.close()
}, 45000)

it('compares the manager projection with the full monitor under heavy mixed traffic', async () => {
  const { env, db, read } = fixture()
  const depths = process.env.POGGLE_METRICS_BENCH ? [60, 360, 1440] : [60]
  const operations = [
    'read',
    'dispatch',
    'progress',
    'verify',
    'review',
    'plan',
    'settings',
    'events',
    'identity',
    'maintenance',
    'other',
    'proof',
    'tool',
    'rollout',
    'workflow',
    'search',
    'library',
    'voice',
    'change',
    'monitor',
    'graph',
    'memory',
    'witness',
    'handoff',
    'delivery',
  ]
  const bins = ['browser', 'mcp', 'agent', 'system', 'product'].flatMap((channel) =>
    operations.map((operation, i) => ({ ...metrics, channel, operation, replays: i % 10 })),
  )
  let seeded = 0
  for (const minutes of depths) {
    for (; seeded < minutes; seeded++) {
      await ingest(
        env,
        {
          org,
          start: end - (seeded + 1) * minute,
          id: seeded.toString(16).padStart(32, '0'),
          bins,
          signals: { planned: 4, passed: 5, held: 1, tokens: 1753, cents: 37, readerMicros: 1211 },
        },
        clock(),
      )
    }
    const fullStart = performance.now()
    const full = await monitor(env, org, minutes, clock(), end)
    const commonStart = performance.now()
    const totals = await monitor(env, org, minutes, clock(), end, 'totals')
    const checkedStart = performance.now()
    const dashboard = await read(subject, org, minutes)
    const checked = performance.now()
    for (const field of ['summary', 'channels', 'signals', 'receiptList', 'windows', 'fetched'] as const)
      expect(totals[field]).toEqual(full[field])
    expect(totals.series).toEqual([])
    expect(totals.operations).toEqual([])
    expect(dashboard).toMatchObject({
      status: 'matched',
      matched: minutes,
      values: {
        calls: minutes * bins.length * 10,
        p95UpperMs: 250,
        signals: {
          held: minutes,
          planned: minutes * 4,
          tokens: minutes * 1753,
          readerMicros: minutes * 1211,
        },
      },
    })
    const responseBytes = Buffer.byteLength(JSON.stringify(dashboard))
    expect(responseBytes).toBeLessThan(1800)
    if (process.env.POGGLE_METRICS_BENCH) {
      const payloadBytes = (
        db.prepare('SELECT SUM(length(payload)) AS bytes FROM poggle_worker_windows').get() as {
          bytes: number
        }
      ).bytes
      console.log(
        'Workspace meters',
        JSON.stringify({
          minutes,
          bins: bins.length * minutes,
          calls: full.summary.calls,
          payloadBytes,
          fullBytes: Buffer.byteLength(JSON.stringify(full)),
          responseBytes,
          fullMs: Math.round(commonStart - fullStart),
          totalsMs: Math.round(checkedStart - commonStart),
          managerMs: Math.round(checked - checkedStart),
        }),
      )
    }
  }
  db.close()
}, 60000)
