import { allow, hash, type Env, validId } from './shared.js'
export const bounds = [25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000]
export type Counters = {
  calls: number
  denied: number
  conflicts: number
  errors: number
  replays: number
  elapsed: number
  peak: number
  histogram: number[]
}
export type Bin = Counters & { channel: string; operation: string }
export type Frame = { id: string; org: string; start: number; bins: Bin[] }
const channels = ['browser', 'agent', 'mcp', 'product', 'system']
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
]
const bounded = (x: unknown, max: number) => Number.isSafeInteger(x) && Number(x) >= 0 && Number(x) <= max
function clean(b: Bin) {
  allow(channels.includes(b.channel) && operations.includes(b.operation), 400, 'invalid_dimensions')
  const { calls, denied, conflicts, errors, replays, elapsed, peak, histogram } = b
  allow(
    bounded(calls, 10000000) &&
      calls > 0 &&
      [denied, conflicts, errors, replays].every((x) => bounded(x, calls)),
    400,
    'invalid_counts',
  )
  allow(
    denied + conflicts + errors <= calls && bounded(peak, 60000) && bounded(elapsed, peak * calls),
    400,
    'invalid_interval',
  )
  allow(
    Array.isArray(histogram) &&
      histogram.length === bounds.length &&
      histogram.every((x) => bounded(x, calls)) &&
      histogram.reduce((a, b) => a + b, 0) === calls,
    400,
    'invalid_histogram',
  )
  // Rebuild the record with a closed list of low-cardinality dimensions. No
  // request identifiers, network addresses, principals, URLs or inputs.
  return {
    channel: b.channel,
    operation: b.operation,
    calls,
    denied,
    conflicts,
    errors,
    replays,
    elapsed,
    peak,
    histogram,
  }
}
export async function partition(org: string) {
  return hash('poggle/workspace/v1/' + org)
}
export async function ingest(env: Env, frame: Frame, now = Date.now()) {
  allow(frame && validId(frame.org) && /^[a-f0-9]{32}$/.test(frame.id), 400, 'invalid_window')
  allow(
    bounded(frame.start, now + 60000) && frame.start % 60000 === 0 && frame.start >= now - 30 * 86400000,
    400,
    'invalid_time',
  )
  allow(Array.isArray(frame.bins) && frame.bins.length > 0 && frame.bins.length <= 60, 400, 'invalid_rows')
  const key = await partition(frame.org)
  const payload = JSON.stringify({
    service: 'poggle',
    version: 1,
    window: frame.id,
    start: frame.start,
    interval: 60000,
    unit: 'ms',
    bounds,
    bins: frame.bins.map(clean),
  })
  const digest = await hash(key + '\n' + payload)
  const db = env.METRICS
  await db
    .prepare(
      "INSERT INTO poggle_worker_windows(digest,source,partition,start_ms,payload) VALUES(?,'workers.production',?,?,?) ON CONFLICT(digest) DO NOTHING",
    )
    .bind(digest, key, frame.start, payload)
    .run()
  const stored = await db
    .prepare('SELECT payload FROM poggle_worker_windows WHERE partition=? AND digest=?')
    .bind(key, digest)
    .first<string>('payload')
  allow(stored === payload, 503, 'receipt_missing')
  return { digest, id: frame.id }
}
function empty(): Counters {
  return {
    calls: 0,
    denied: 0,
    conflicts: 0,
    errors: 0,
    replays: 0,
    elapsed: 0,
    peak: 0,
    histogram: bounds.map(() => 0),
  }
}
function add(dst: Counters, b: Counters) {
  for (const k of ['calls', 'denied', 'conflicts', 'errors', 'replays', 'elapsed'] as const) dst[k] += b[k]
  dst.peak = Math.max(dst.peak, b.peak)
  b.histogram.forEach((n, i) => {
    dst.histogram[i] = dst.histogram[i]! + n
  })
}
function stats(b: Counters) {
  const { histogram, elapsed, ...rest } = b
  let sum = 0
  const p95 = b.calls ? (bounds.find((_, i) => (sum += histogram[i]!) >= b.calls * 0.95) ?? null) : null
  return { ...rest, average: b.calls ? Math.round(elapsed / b.calls) : null, p95UpperMs: p95 }
}
export async function monitor(env: Env, org: string, minutes: number, now = Date.now()) {
  allow([60, 360, 1440].includes(minutes), 400, 'invalid_range')
  const key = await partition(org)
  const since = Math.floor(now / 60000) * 60000 - minutes * 60000
  const res = await env.METRICS.prepare(
    `SELECT start_ms,received,payload FROM poggle_worker_windows
  WHERE partition=? AND start_ms>=? ORDER BY start_ms DESC LIMIT 2001`,
  )
    .bind(key, since)
    .all<{ start_ms: number; received: number; payload: string }>()
  const summary = empty(),
    channels: Record<string, Counters> = {},
    operations: Record<string, Counters> = {},
    history: Record<string, Counters> = {}
  let lastReceipt = 0
  const group = minutes === 60 ? 1 : minutes === 360 ? 5 : 15
  for (const r of res.results.slice(0, 2000)) {
    lastReceipt = Math.max(lastReceipt, r.received * 1000)
    const time = String(Math.floor(r.start_ms / (group * 60000)) * group * 60000)
    for (const b of (JSON.parse(r.payload) as { bins: Bin[] }).bins) {
      add(summary, b)
      add((channels[b.channel] ??= empty()), b)
      add((operations[b.operation] ??= empty()), b)
      add((history[time] ??= empty()), b)
    }
  }
  const map = (rows: Record<string, Counters>) =>
    Object.entries(rows).map(([name, data]) => ({ name, ...stats(data) }))
  const warnings = []
  if (summary.errors && summary.errors >= summary.calls * 0.01)
    warnings.push('Service errors exceed 1% of calls.')
  if ((stats(summary).p95UpperMs ?? 0) > 1000) warnings.push('The p95 latency bucket is above one second.')
  if (summary.denied >= 10 && summary.denied >= summary.calls * 0.1)
    warnings.push('Check the permissions of connected clients.')
  if (res.results.length > 2000) warnings.push('Showing the 2,000 most recent snapshots.')
  return {
    source: 'Admetos · Cloudflare Workers',
    since,
    minutes,
    group,
    lastReceipt: lastReceipt || null,
    summary: stats(summary),
    channels: map(channels),
    operations: map(operations),
    series: map(history).reverse(),
    warnings,
  }
}
export async function prune(env: Env, now = Date.now()) {
  await env.METRICS.prepare(
    'DELETE FROM poggle_worker_windows WHERE digest IN (SELECT digest FROM poggle_worker_windows WHERE start_ms<? LIMIT 2000)',
  )
    .bind(now - 30 * 86400000)
    .run()
}
