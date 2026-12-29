import { member, role } from './accounts.js'
import { monitor } from './metrics.js'
import { validId, type Env } from './shared.js'

/** Named service owned by the project Worker. Only the meter service
 * receives this binding. The customer page never receives either list. */
export interface WorkspaceReceipts {
  compare(
    org: string,
    minutes: number,
    central: { end: number; truncated: boolean; rows: [number, string | null, number][] },
    fetched: number,
  ): Promise<unknown>
}
type Readback = {
  schema: 'poggle.meter-check/1'
  org: string
  minutes: number
  end: number
  checked: number
  status: 'empty' | 'waiting' | 'matched' | 'review'
  matched: number
  unobserved: number
  outstanding: number
  discrepancies: number
  p95DelayMs: number | null
}
const minute = 60000
const counted = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0
const states = ['empty', 'waiting', 'matched', 'review']
function consistent(
  data: unknown,
  org: string,
  minutes: number,
  end: number,
  now: number,
): data is Readback {
  if (!data || typeof data !== 'object') return false
  const r = data as Readback
  if (
    r.schema !== 'poggle.meter-check/1' ||
    r.org !== org ||
    r.minutes !== minutes ||
    r.end !== end ||
    !states.includes(r.status) ||
    !counted(r.checked) ||
    r.checked < end ||
    r.checked > now + 5000 ||
    now - r.checked > minute ||
    now >= end + 2 * minute ||
    ![r.matched, r.unobserved, r.outstanding, r.discrepancies].every(counted) ||
    r.matched + r.unobserved + r.outstanding + r.discrepancies !== minutes ||
    (r.matched
      ? !counted(r.p95DelayMs) || r.p95DelayMs > minutes * minute + 2 * minute
      : r.p95DelayMs !== null)
  )
    return false
  return (
    r.status === (r.discrepancies ? 'review' : r.outstanding ? 'waiting' : r.matched ? 'matched' : 'empty')
  )
}

// Deliberately narrower than the in-product monitor. Every label is local.
// Cost and outcome counts are separate. A passing check is not an acceptance.
const fields = [
  'planned',
  'claims',
  'expired',
  'blocks',
  'submissions',
  'autoAccepted',
  'reviewAccepted',
  'reviewEntries',
  'returned',
  'invalidated',
  'passed',
  'failed',
  'held',
  'matched',
  'mismatch',
  'incidentsOpened',
  'incidentsAcknowledged',
  'incidentsResolved',
  'incidentsRecovered',
  'incidentsStopped',
  'effectsVerified',
  'effectsRefuted',
  'effectsUnknown',
  'toolUnknown',
  'rolloutHalted',
  'deliveryHolds',
  'tokens',
  'cents',
  'missingUsage',
  'readerUnknown',
  'readerMicros',
] as const
const channels = ['browser', 'agent', 'mcp', 'product', 'system'] as const
function summary(view: Awaited<ReturnType<typeof monitor>>) {
  const { calls, errors, denied, conflicts, p95UpperMs, replays } = view.summary
  const traffic = Object.fromEntries(
    channels.map((c) => [c, view.channels.find((r) => r.name === c)?.calls ?? 0]),
  )
  const signals = Object.fromEntries(fields.map((k) => [k, view.signals[k] ?? 0]))
  if (
    ![
      calls,
      errors,
      denied,
      conflicts,
      replays,
      ...Object.values(traffic),
      ...Object.values(signals),
    ].every(counted) ||
    errors + denied + conflicts > calls ||
    replays > calls ||
    Object.values(traffic).reduce((n, c) => n + c, 0) !== calls ||
    (calls ? !counted(p95UpperMs) || p95UpperMs > 60000 : p95UpperMs !== null)
  )
    return
  return { calls, errors, denied, conflicts, replays, p95UpperMs, traffic, signals }
}

export async function workspaceMeters(
  env: Env,
  user: string,
  org: string,
  minutes: number,
  clock = Date.now,
) {
  try {
    if (
      !validId(user) ||
      !validId(org) ||
      org === 'poggle_platform_status_v1' ||
      ![60, 360, 1440].includes(minutes) ||
      !env.POGGLE_RECEIPTS
    )
      return null
    const grant = await member(env, user, org)
    if (role(grant) === 'member') return null
    const start = clock()
    const end = Math.floor(start / minute) * minute
    const central = await monitor(env, org, minutes, start, end, 'totals')
    if (!central.receiptList || central.receiptList.truncated || central.fetched === undefined) return null
    const checked = await env.POGGLE_RECEIPTS.compare(org, minutes, central.receiptList, central.fetched)
    // Membership can change while a long period is being read. Do not
    // disclose even empty-period information across an authority change.
    const current = await member(env, user, org)
    const now = clock()
    if (
      role(current) === 'member' ||
      current.member !== grant.member ||
      current.version !== grant.version ||
      now < start ||
      now - start >= minute ||
      !consistent(checked, org, minutes, end, now)
    )
      return null
    const { status, matched, unobserved, outstanding, discrepancies, p95DelayMs } = checked
    const result = {
      schema: 'poggle.workspace-meters/1' as const,
      org,
      minutes,
      end,
      at: now,
      status,
      matched,
      unobserved,
      outstanding,
      discrepancies,
      p95DelayMs,
    }
    if (status === 'empty') return !central.fetched ? result : null
    if (status !== 'matched') return result
    if (matched !== central.fetched || central.windows !== matched) return null
    const values = summary(central)
    return values ? { ...result, values } : null
  } catch {
    return null
  }
}
