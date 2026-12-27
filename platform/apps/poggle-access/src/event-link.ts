// The only two bus operations permitted through the Poggle binding are
// publishing an immutable verification and observing one approved record.
// No caller chooses a URL, a bearer header, a source app or a token scope.
import { appToken } from '@admetos/sdk/auth'
import { createEvent, eventsClient } from '@admetos/sdk/events'
import { ActivityItem, EVENTS_AUDIENCE, ObjectCard, ObjectUrn, parseUrn } from '@admetos/contracts'
import { jwtVerify } from 'jose'
import { keys } from './accounts.js'
import { allow, Denied, issuer, validId, type Env } from './shared.js'

const eventsOrigin = 'https://events.admetos.si'
type Scope = 'events:publish' | 'events:read'
type Grant = { token: string; until: number }
const cache = new Map<string, Grant>()
export type Verification = {
  id: string
  run: string
  at: number
  subject: string
  suite: string
  verdict: 'pass' | 'fail'
}

export async function connection(env: Env, org: string) {
  allow(validId(org), 400, 'invalid_workspace')
  if (!env.EVENTS || !env.POGGLE_CLIENT_ID || !env.POGGLE_CLIENT_SECRET)
    return { configured: false, read: false, publish: false }
  const row = await env.DIRECTORY.prepare(
    "SELECT scopes FROM appInstallation WHERE organizationId=? AND appId='poggle' AND status='active'",
  )
    .bind(org)
    .first<{ scopes: string }>()
  const list = row ? JSON.parse(row.scopes) : []
  allow(Array.isArray(list), 503, 'installation_unavailable')
  return { configured: true, read: list.includes('events:read'), publish: list.includes('events:publish') }
}
const cacheKey = (env: Env, org: string, scope: Scope) => [env.POGGLE_CLIENT_ID, org, scope].join('/')
async function machine(env: Env, org: string, scope: Scope, fresh = false) {
  const state = await connection(env, org)
  allow(state.configured, 503, 'events_unconfigured')
  allow(scope === 'events:read' ? state.read : state.publish, 403, 'installation_required')
  const key = cacheKey(env, org, scope)
  if (fresh) cache.delete(key)
  const cached = cache.get(key)
  if (!fresh && cached && cached.until > Date.now() + 30000) return cached.token
  const client = env.POGGLE_CLIENT_ID!
  const signal = AbortSignal.timeout(5000)
  const { access_token: token } = await appToken({
    issuer,
    clientId: client,
    clientSecret: env.POGGLE_CLIENT_SECRET!,
    org,
    resource: EVENTS_AUDIENCE,
    scopes: [scope],
    signal,
    fetch: (async (url, init) => {
      allow(url === issuer + '/oauth2/token' && init?.method === 'POST', 403, 'issuer_mismatch')
      const response = await env.ACCOUNTS.fetch(url, { ...init, redirect: 'error', signal })
      allow(
        response.ok,
        response.status >= 500 || response.status === 429 ? 503 : 403,
        'machine_grant_unavailable',
      )
      return response
    }) as typeof fetch,
  })
  const { payload: c } = await jwtVerify(token, await keys(env), {
    issuer,
    audience: EVENTS_AUDIENCE,
    typ: 'at+jwt',
    algorithms: ['ES256'],
    requiredClaims: ['exp', 'iat', 'sub', 'jti', 'scope', 'client_id'],
  })
  const workspace = c.org as { id?: string; role?: string } | undefined
  allow(
    c.app === 'poggle' &&
      c.client_id === client &&
      c.sub === client &&
      c.scope === scope &&
      !c.act &&
      workspace?.id === org &&
      workspace.role === 'app' &&
      (c.aud === EVENTS_AUDIENCE ||
        (Array.isArray(c.aud) && c.aud.length === 1 && c.aud[0] === EVENTS_AUDIENCE)),
    403,
    'events_scope_mismatch',
  )
  if (cache.size >= 64) cache.delete(cache.keys().next().value!)
  cache.set(key, { token, until: c.exp! * 1000 })
  return token
}

// Explicit manager check. Request the same two least-privilege grants
// separately. Never read a record, publish an event, or return a token.
export async function checkEventGrant(env: Env, org: string, scope: Scope) {
  try {
    await machine(env, org, scope, true)
    return 'confirmed' as const
  } catch (e) {
    if (e instanceof Denied && e.status === 403) return 'denied' as const
    return 'unavailable' as const
  }
}
async function bus(env: Env, org: string, scope: Scope, path: string, init: RequestInit) {
  const res = await env.EVENTS!.fetch(eventsOrigin + path, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  if (res.status === 401 || res.status === 403) cache.delete(cacheKey(env, org, scope))
  if (res.status !== 404 || scope === 'events:publish') {
    allow(res.ok, res.status === 429 || res.status >= 500 || res.status === 401 ? 503 : 403, 'bus_refused')
  }
  return res
}

export function verificationEnvelope(org: string, row: Verification, now = Date.now()) {
  const passed = row.verdict === 'pass'
  allow(
    validId(org) &&
      (passed || row.verdict === 'fail') &&
      validId(row.run) &&
      /^run_[A-Za-z0-9_-]+$/.test(row.run) &&
      typeof row.id === 'string' &&
      /^[0-9A-HJKMNP-TV-Z]{26}$/.test(row.id) &&
      Number.isSafeInteger(row.at) &&
      row.at > 0 &&
      row.at <= now + 10000 &&
      ObjectUrn.safeParse(row.subject).success &&
      typeof row.suite === 'string' &&
      /^[a-z0-9][a-z0-9_-]{0,63}$/.test(row.suite),
    400,
    'invalid_verification',
  )
  return createEvent({
    id: row.id,
    source: 'adm://poggle',
    type: 'com.admetos.poggle.verification.' + (passed ? 'passed' : 'failed'),
    time: new Date(row.at).toISOString(),
    subject: 'urn:admetos:poggle:run:' + row.run,
    orgid: org,
    actortype: 'system',
    actorid: 'poggle',
    idempotencykey: 'verification:' + row.run,
    data: {
      subjectUrn: row.subject,
      suite: row.suite,
      object: { is: 'run', title: 'Poggle verification', state: passed ? 'succeeded' : 'failed' },
      links: [{ rel: 'about', urn: row.subject }],
    },
  })
}
export async function publish(env: Env, org: string, batch: Verification[]) {
  allow(Array.isArray(batch) && batch.length > 0 && batch.length <= 32, 400, 'invalid_batch')
  const envelopes = batch.map((row) => verificationEnvelope(org, row))
  allow(new Set(envelopes.map((x) => x.id)).size === batch.length, 400, 'duplicate_event')
  const scope = 'events:publish'
  const token = await machine(env, org, scope)
  const client = eventsClient({
    baseUrl: eventsOrigin,
    token,
    fetch: (async (url, init) => {
      allow(url === eventsOrigin + '/v1/events' && init?.method === 'POST', 403, 'event_endpoint')
      return bus(env, org, scope, '/v1/events', init)
    }) as typeof fetch,
  })
  const { accepted } = await client.publish(envelopes)
  allow(
    Array.isArray(accepted) &&
      accepted.length === envelopes.length &&
      accepted.every((id, i) => id === envelopes[i]!.id),
    409,
    'event_receipt_mismatch',
  )
  return { accepted }
}
type Raw = Record<string, any>
const visibleFields = ['is', 'state', 'status', 'outcome', 'due', 'bytes']
function project(urn: string, raw: Raw) {
  const owner = parseUrn(urn)!
  allow(
    raw &&
      raw.urn === urn &&
      Array.isArray(raw.urns) &&
      raw.urns.includes(urn) &&
      !raw.truncated &&
      Array.isArray(raw.records) &&
      Array.isArray(raw.recent),
    503,
    'incomplete_graph',
  )
  const records = raw.records
    .filter((r: Raw) => r.urn === urn)
    .map((r: Raw) => {
      const card = ObjectCard.safeParse(r.card)
      allow(
        card.success &&
          r.app === owner.app &&
          r.kind === owner.kind &&
          typeof r.time === 'string' &&
          Number.isFinite(Date.parse(r.time)),
        503,
        'incomplete_graph',
      )
      return {
        urn,
        app: r.app as string,
        kind: r.kind as string,
        time: r.time,
        card: Object.fromEntries(Object.entries(card.data).filter(([k]) => visibleFields.includes(k))),
      }
    })
  allow(records.length <= 1, 503, 'incomplete_graph')
  const recent = raw.recent
    .filter((e: Raw) => e.subject === urn)
    .map((e: Raw) => {
      const item = ActivityItem.safeParse(e)
      allow(item.success, 503, 'incomplete_graph')
      const { source, id, type, time } = item.data
      if (source !== 'adm://' + owner.app || !type.startsWith('com.admetos.' + owner.app + '.')) return null
      return { id, type, time, subject: urn }
    })
    .filter(Boolean)
  return { id: urn, urns: [urn], records, recent }
}
export async function observe(env: Env, org: string, urn: string) {
  allow(ObjectUrn.safeParse(urn).success, 400, 'invalid_reference')
  const token = await machine(env, org, 'events:read')
  const res = await bus(env, org, 'events:read', '/v1/graph/nodes/' + encodeURIComponent(urn), {
    headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
  })
  if (res.status === 404) return { kind: 'absent' as const }
  const data = project(urn, await res.json<Raw>())
  return { kind: 'found' as const, node: data }
}

// Optional source-owner equality check. Only the exact occurrence can
// establish an Operate task transition, even if a card shows the same state.
function operateConfig(env: Env, org: string) {
  if (!env.OPERATE_PROOF_ORIGIN || !env.OPERATE_PROOF_KEYS || !/^org_[A-Za-z0-9_-]{1,120}$/.test(org))
    return false
  const base = new URL(env.OPERATE_PROOF_ORIGIN)
  allow(
    base.protocol === 'https:' &&
      base.href === base.origin + '/' &&
      (base.hostname === 'operate.admetos.si' || /^[a-z0-9-]+[.]convex[.]site$/.test(base.hostname)) &&
      !base.port,
    503,
    'operate_not_configured',
  )
  const key = JSON.parse(env.OPERATE_PROOF_KEYS)[org]
  if (typeof key !== 'string' || key.length < 32) return false

  return { base, key }
}
export function operateAvailable(env: Env, org: string) {
  try {
    return !!operateConfig(env, org)
  } catch {
    return false
  }
}
export async function confirm(env: Env, org: string, proof: { urn: string; state: string; event: string }) {
  const id = /^urn:admetos:operate:task:([a-zA-Z0-9_-]{1,128})$/.exec(proof.urn)?.[1]
  if (
    !id ||
    !/^org_[A-Za-z0-9_-]{1,120}$/.test(org) ||
    !env.OPERATE_PROOF_ORIGIN ||
    !env.OPERATE_PROOF_KEYS
  )
    return false
  if (
    !['open', 'active', 'done', 'canceled', 'deleted'].includes(proof.state) ||
    !/^(?:[A-Za-z0-9._~-]{1,128}|version:[0-9]{1,16})$/.test(proof.event)
  )
    return false
  const checked = operateConfig(env, org)
  if (!checked) return false
  const { base, key } = checked
  if (!(await connection(env, org)).read) return false
  const response = await fetch(base.origin + '/admetos/task-proof', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
    headers: { authorization: 'Bearer ' + key, 'X-Admetos-Org': org, 'content-type': 'application/json' },
    body: JSON.stringify({ id, state: proof.state, event: proof.event }),
  })
  return response.status === 204
}

// The verifier exposes only two read-only first-party public documents.
// Bodies never cross the binding. A partial read cannot refute a text claim.
export async function inspectDocument(target: 'issuer' | 'docs', contains: string | undefined, env: Env) {
  allow(
    ['issuer', 'docs'].includes(target) &&
      (!contains || (typeof contains === 'string' && contains.length <= 160)),
    400,
    'invalid_document',
  )
  const options: RequestInit = {
    method: 'GET',
    redirect: 'manual',
    headers: { accept: target === 'docs' ? 'text/html' : 'application/json' },
    signal: AbortSignal.timeout(6500),
  }
  const r =
    target === 'issuer'
      ? await env.ACCOUNTS.fetch('https://admetos.si/.well-known/openid-configuration', options)
      : await fetch('https://docs.admetos.si/poggle', options)
  if (r.status === 429 || r.status >= 500) {
    await r.body?.cancel()
    throw Error('Document unavailable')
  }
  const contentType = (r.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase() || null
  const supported =
    contentType === 'application/json' || contentType === 'text/html' || contentType === 'text/plain'
  if (!contains || r.status !== 200) {
    await r.body?.cancel()
    return { status: r.status, contentType: supported ? contentType : null, bytes: 0, found: false }
  }
  allow(supported && r.body, 503, 'document_unavailable')
  const reader = r.body!.getReader()
  const decoder = new TextDecoder()
  let text = '',
    bytes = 0
  try {
    while (bytes < 256000) {
      const { value, done } = await reader.read()
      if (done) break
      const part = value.subarray(0, 256000 - bytes)
      bytes += part.length
      text += decoder.decode(part, { stream: true })
    }
    text += decoder.decode()
  } finally {
    await reader.cancel()
  }
  return { status: r.status, contentType, bytes, found: text.includes(contains) }
}
