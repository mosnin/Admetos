import { createHash } from 'node:crypto'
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
type Signals = Record<string, number>
export type Frame = { id: string; org: string; start: number; bins: Bin[]; signals?: Signals }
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
const acceptedSignals = new Set([
  'planned',
  'claims',
  'expired',
  'handoffs',
  'blocks',
  'reviewEntries',
  'autoAccepted',
  'reviewAccepted',
  'returned',
  'retries',
  'requeued',
  'passed',
  'failed',
  'held',
  'witnesses',
  'witnessExpired',
  'matched',
  'mismatch',
  'unresolved',
  'launched',
  'completed',
  'cancelled',
  'invalidated',
  'paused',
  'toolRequests',
  'toolApproved',
  'toolRejected',
  'toolStarted',
  'toolReported',
  'toolUnknown',
  'toolConfirmed',
  'toolNoEffect',
  'rolloutHalted',
  'promoted',
  'undo',
  'skipped',
  'tokens',
  'cents',
  'submissions',
  'missingUsage',
  'audioSeconds',
  'indexInputs',
  'queryInputs',
  'embeddingErrors',
  'deliveryHolds',
  'effectsVerified',
  'effectsRefuted',
  'effectsUnknown',
  'builtinsFinished',
  'builtinsBlocked',
  'readerStarted',
  'readerCompleted',
  'readerBlocked',
  'readerTimeouts',
  'readerNoMatch',
  'readerUnknown',
  'readerApproved',
  'readerReturned',
  'readerInputTokens',
  'readerOutputTokens',
  'readerMicros',
  'readerElapsedMs',
  'receiverReports',
  'busConfirmed',
  'deliveryRetries',
  'incidentsOpened',
  'incidentsAcknowledged',
  'incidentsResolved',
  'incidentsRecovered',
  'incidentsStopped',
])
const bounded = (x: unknown, max: number) => Number.isSafeInteger(x) && Number(x) >= 0 && Number(x) <= max
function cleanSignals(signals?: Signals): Signals | undefined {
  if (signals === undefined) return
  allow(!!signals && typeof signals === 'object' && !Array.isArray(signals), 400, 'invalid_signals')
  const keys = Object.keys(signals).sort()
  allow(
    keys.length &&
      keys.length <= acceptedSignals.size &&
      keys.every((k) => acceptedSignals.has(k) && bounded(signals[k], 1e14)),
    400,
    'invalid_signals',
  )
  return Object.fromEntries(keys.map((k) => [k, signals[k]!]))
}
// Stop before a very large period can lose precision in JSON. The workspace
// still has current pressure and can inspect a shorter period.
function exactSum(a: number, b: number) {
  const sum = a + b
  allow(Number.isSafeInteger(sum), 503, 'aggregate_overflow')
  return sum
}
function addSignals(target: Signals, src: Signals) {
  for (const key of Object.keys(src)) target[key] = exactSum(target[key] || 0, src[key]!)
}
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
  const signals = cleanSignals(frame.signals)
  allow(
    Array.isArray(frame.bins) &&
      (frame.bins.length > 0 || !!signals) &&
      frame.bins.length <= channels.length * operations.length,
    400,
    'invalid_rows',
  )
  const bins = frame.bins.map(clean)
  allow(new Set(bins.map((b) => b.channel + '_' + b.operation)).size === bins.length, 400, 'duplicate_rows')
  const key = await partition(frame.org)
  const payload = JSON.stringify({
    service: 'poggle',
    version: signals ? 2 : 1,
    window: frame.id,
    start: frame.start,
    interval: 60000,
    unit: 'ms',
    bounds,
    bins,
    ...(signals ? { signals } : {}),
  })
  allow(payload.length < 32000, 400, 'window_size')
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
  for (const k of ['calls', 'denied', 'conflicts', 'errors', 'replays', 'elapsed'] as const)
    dst[k] = exactSum(dst[k], b[k])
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
// Closed-range reads are requested by the current workspace Worker only.
// Older callers retain their original response. Keep all per-minute digests
// inside this service binding. No second data query or polling loop is needed.
export async function monitor(
  env: Env,
  org: string,
  minutes: number,
  now = Date.now(),
  closedEnd?: number,
  detail: 'report' | 'totals' = 'report',
) {
  allow([60, 360, 1440].includes(minutes), 400, 'invalid_range')
  const key = await partition(org)
  const latest = Math.floor(now / 60000) * 60000
  const end = closedEnd ?? latest
  allow(
    Number.isSafeInteger(end) && end % 60000 === 0 && end <= latest && end >= latest - 120000,
    400,
    'invalid_range',
  )
  const since = end - minutes * 60000
  const receiptRows: [number, string | null, number][] = []
  let damaged = 0,
    truncated = false
  const summary = empty(),
    channels: Record<string, Counters> = {},
    operations: Record<string, Counters> = {},
    history: Record<string, Counters> = {}
  const signals: Signals = {},
    byTime: Record<string, Signals> = {}
  // Preview uses the same complete minute bins as Poggle. Coarse ranges
  // cannot reconstruct consecutive minutes. Never include dashboard reads
  // or expose routes, actors, embedded identifiers or rule definitions.
  const slices: Record<string, Record<string, Counters>> = {}
  let lastReceipt = 0
  const group = minutes === 60 ? 1 : minutes === 360 ? 5 : 15
  // Read bounded pages in the period index's order. Include rowid so
  // two independent receipts in the same minute cannot hide one another.
  const page = 96
  let before = closedEnd === undefined ? now + 60000 : end - 1,
    rowid = Number.MAX_SAFE_INTEGER,
    total = 0
  while (total < 2000) {
    // Request one extra slot on the last page so an exact fit is conclusive.
    const limit = Math.min(page, 2001 - total)
    const res = await env.METRICS.prepare(
      `SELECT rowid AS seq,start_ms,received,payload,digest FROM poggle_worker_windows
     WHERE partition=? AND start_ms>=? AND (start_ms,rowid)<(?,?)
     ORDER BY start_ms DESC,rowid DESC LIMIT ?`,
    )
      .bind(key, since, before, rowid, limit)
      .all<{ seq: number; start_ms: number; received: number; payload: string; digest: string }>()
    for (const r of res.results) {
      if (total === 2000) {
        truncated = true
        break
      }
      total++
      before = r.start_ms
      rowid = r.seq
      // Recheck the exact retained bytes, tenant partition and time. Discard
      // a changed row before it can affect the counters or a rule preview.
      const actual = createHash('sha256')
        .update(key + '\n' + r.payload)
        .digest('base64url')
      const frame = actual === r.digest ? (JSON.parse(r.payload) as Frame) : null
      const intact = frame?.start === r.start_ms
      if (closedEnd !== undefined) receiptRows.push([r.start_ms, intact ? actual : null, r.received * 1000])
      if (!frame || !intact) {
        damaged++
        continue
      }
      lastReceipt = Math.max(lastReceipt, r.received * 1000)
      // The manager page needs the exact totals, channel split and receipt
      // comparison only. Still validate every retained window in the range.
      if (frame.signals) addSignals(signals, frame.signals)
      if (detail === 'totals') {
        for (const b of frame.bins) {
          add(summary, b)
          add((channels[b.channel] ??= empty()), b)
        }
        continue
      }
      const time = String(Math.floor(r.start_ms / (group * 60000)) * group * 60000)
      if (frame.signals) {
        addSignals((byTime[time] ??= {}), frame.signals)
        history[time] ??= empty()
      }
      for (const b of frame.bins) {
        if (group === 1 && b.operation !== 'monitor') {
          const slice = (slices[time] ??= {})
          add((slice[b.channel] ??= empty()), b)
        }
        add(summary, b)
        add((channels[b.channel] ??= empty()), b)
        add((operations[b.operation] ??= empty()), b)
        add((history[time] ??= empty()), b)
      }
    }
    if (res.results.length < limit) break
  }
  const map = (rows: Record<string, Counters>) =>
    Object.entries(rows).map(([name, data]) => ({ name, ...stats(data) }))
  const warnings = []
  if (summary.errors && summary.errors >= summary.calls * 0.01)
    warnings.push('Service errors exceed 1% of calls.')
  if ((stats(summary).p95UpperMs ?? 0) > 1000) warnings.push('The p95 latency bucket is above one second.')
  if (summary.denied >= 10 && summary.denied >= summary.calls * 0.1)
    warnings.push('Check the permissions of connected clients.')
  if (damaged) warnings.push('Some retained windows failed verification and were excluded from the totals.')
  if (truncated) warnings.push('Showing the 2,000 most recent snapshots.')
  if (signals.mismatch) warnings.push('An independent reproduction disagreed with a submitted result.')
  if (signals.builtinsBlocked)
    warnings.push('A built-in step stopped. Review the workflow inputs and verification results.')
  if (signals.readerUnknown)
    warnings.push('A reader charge is unconfirmed. Compare the reservation with provider usage.')
  if (signals.readerTimeouts)
    warnings.push(
      'An evidence reader timed out. Check workload and service latency before another attempt.',
    )
  if (signals.readerReturned)
    warnings.push('A reviewer returned an evidence selection. Check the approved question and sources.')
  if (signals.deliveryHolds)
    warnings.push('A subscription stopped. Review pending deliveries in Connections.')
  if (signals.effectsRefuted) warnings.push('A destination disagreed with an expected effect.')
  if (signals.rolloutHalted) warnings.push('A rollout halted during this period.')
  if (signals.paused) warnings.push('A scheduled workflow needs attention.')
  if (signals.embeddingErrors) warnings.push('Embedding requests failed. Keyword search remains available.')
  return {
    source: 'Admetos · Cloudflare Workers',
    since,
    minutes,
    group,
    lastReceipt: lastReceipt || null,
    summary: stats(summary),
    channels: map(channels),
    operations: map(operations),
    signals,
    windows: total - damaged,
    ...(closedEnd === undefined
      ? {}
      : { receiptList: { end, rows: receiptRows, truncated }, fetched: total }),
    series: map(history)
      .reverse()
      .map((x) => ({
        ...x,
        signals: byTime[x.name] || {},
        ...(group === 1
          ? {
              objectives: Object.entries(slices[x.name] ?? {}).map(
                ([channel, { calls, errors, conflicts, denied, histogram }]) => ({
                  channel,
                  calls,
                  errors,
                  conflicts,
                  denied,
                  histogram,
                }),
              ),
            }
          : {}),
      })),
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
