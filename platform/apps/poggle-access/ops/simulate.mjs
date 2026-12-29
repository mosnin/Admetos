// Exhaustive synthetic deployment exercise. No network or credentials.
// Expected outcomes use the product's six independent rollout rules,
// not the evaluator's generated checklist or remediation mapping.
import { strict as assert } from 'node:assert'
import { evaluate, lifetime } from './readiness.mjs'

const minute = 60000
const slot = 1800000000000
const now = slot + minute + 15000
const names = ['project', 'access', 'accounts', 'router', 'gateway']
const versions = Object.fromEntries(names.map((k, i) => [k, '00000000-0000-4000-8000-00000000000' + i]))
const release = {
  site: 'production',
  version: versions.project,
  productionPKCE: true,
  catalog: 21,
  files: 30,
  records: 75,
  skills: 23,
  tools: 14,
  operations: 625,
  paths: 38,
  manifest: '3'.repeat(64),
  kit: '1'.repeat(64),
  map: '2'.repeat(64),
  startedAt: slot + 111,
  verifiedAt: slot + 2222,
}
const source = {
  schema: 'poggle.deployment/1',
  since: now - 5000,
  at: now - 1000,
  lastIdentityMinute: slot,
  versions,
  evidence: Object.fromEntries(
    [
      'project_stable',
      'access_stable',
      'accounts_stable',
      'router_stable',
      'gateway_stable',
      'project_private_urls',
      'project_private_logs',
      'access_private_urls',
      'access_private_logs',
      'storage_boundary',
      'workspace_store',
      'session_store',
      'grant_indexes',
      'assets',
      'version_binding',
      'ai',
      'proof_wrapper',
      'rate_limits',
      'private_rpc',
      'issuer_service',
      'meter_receipts',
      'manager_view',
      'directory_matches',
      'control',
      'directory',
      'metrics',
      'browser_client',
      'authority',
      'issuer_mount',
      'telemetry',
      'app_registration',
      'events_service',
      'events_identity',
      'operate_identity',
      'resource',
      'team_mount',
      'gateway_resource',
      'gateway_client',
      'gateway_secret',
      'govern_policy',
    ].map((k) => [k, true]),
  ),
}
const counts = { platform: 0, health: 0, fleet: 0, hosted: 0, team: 0, events: 0, operate: 0 }
const checks = [
  // Global prerequisites. A release mismatch, stale window or privacy change
  // affects every use. A shared gateway outage leaves direct paths alone.
  {
    id: 'build',
    mutate: (d, r) => {
      r.productionPKCE = false
    },
  },
  {
    id: 'manifest',
    mutate: (d, r) => {
      delete r.manifest
    },
  },
  {
    id: 'drift',
    mutate: (d) => {
      d.versions.project = versions.access
    },
  },
  {
    id: 'stale',
    mutate: (d) => {
      d.lastIdentityMinute = slot - minute
    },
  },
  {
    id: 'split',
    mutate: (d) => {
      d.versions.access = null
    },
  },
  { id: 'storage_boundary' },
  { id: 'version_binding' },
  { id: 'meter_receipts' },
  { id: 'manager_view' },
  { id: 'grant_indexes' },
  { id: 'ai' },
  { id: 'app_registration' },
  { id: 'events_identity' },
  { id: 'events_service' },
  { id: 'operate_identity' },
  { id: 'resource' },
  {
    id: 'gateway',
    mutate: (d) => {
      d.versions.gateway = null
    },
  },
  { id: 'team_mount' },
  { id: 'gateway_client' },
  { id: 'govern_policy' },
]
const scenarios = 2 ** checks.length
const start = performance.now()
for (let mask = 0; mask < scenarios; mask++) {
  const d = { ...source, versions: { ...versions }, evidence: { ...source.evidence } },
    r = { ...release }
  const bad = new Set()
  for (let i = 0; i < checks.length; i++)
    if (mask & (1 << i)) {
      const c = checks[i]
      bad.add(c.id)
      if (c.mutate) c.mutate(d, r)
      else d.evidence[c.id] = mask % 3 === 0 ? false : mask % 3 === 1 ? null : undefined
    }
  const passes = (...list) => list.every((id) => !bad.has(id))
  const base = passes('build', 'manifest', 'drift', 'stale', 'split', 'storage_boundary', 'version_binding')
  const app = base && passes('app_registration')
  const events = app && passes('events_service', 'events_identity')
  const expected = {
    platform: base,
    health: base && passes('meter_receipts', 'manager_view'),
    fleet: base && passes('grant_indexes'),
    hosted: base && passes('ai'),
    team: app && passes('resource', 'gateway', 'team_mount', 'gateway_client', 'govern_policy'),
    events,
    operate: events && passes('operate_identity'),
  }
  const result = evaluate(d, r, now)
  const review = result.next.find((a) => a.review)
  const expectedReview = bad.has('app_registration') && passes('build', 'manifest', 'stale', 'drift')
  if (
    !!review !== expectedReview ||
    (review && review.review !== 'https://admetos.si/operator/apps?product=poggle&pin=' + release.manifest)
  )
    throw Error('Inconsistent release handoff on scenario ' + mask)
  const planned = new Set(result.next.flatMap((v) => v.missing))
  const assessed = new Set()
  for (const v of result.decisions) {
    assessed.add(v.id)
    if (expected[v.id] !== (v.configuration === 'checked') || v.workspace !== 'not_assessed')
      throw Error('Unexpected decision for scenario ' + mask + ' on ' + v.id)
    if (v.configuration === 'checked') counts[v.id]++
    for (const k of v.missing) if (!planned.has(k)) throw Error('Remediation missing for ' + k)
  }
  assert.equal(assessed.size, Object.keys(expected).length)
}
const validBefore = evaluate(source, release, slot + lifetime - 1)
assert.equal(validBefore.expiresAt, slot + lifetime)
assert.ok(validBefore.decisions.every((p) => p.configuration === 'checked'))
assert.ok(evaluate(source, release, slot + lifetime).decisions.every((p) => p.configuration === 'hold'))
console.log(
  JSON.stringify({
    synthetic: true,
    scenarios,
    decisions: scenarios * Object.keys(counts).length,
    configurationChecked: counts,
    workspaceApprovals: 0,
    elapsedMs: Math.round(performance.now() - start),
  }),
)
