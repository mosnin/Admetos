import test from 'node:test'
import { strict as assert } from 'node:assert'
import { randomUUID, createHash } from 'node:crypto'
import { writeFile, readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { observeCloudflare } from './cloudflare.mjs'
import { evaluate, lifetime, paths } from './readiness.mjs'
import { report } from './report.mjs'

const server = 'https://admetos.si'
const mount = server + '/mcp'
const secretValue = 'do-not-include-in-diagnostics'
const secret = (name) => ({ name, type: 'secret_text', value: secretValue })
const config = (name, text) => ({ name, type: 'plain_text', text })
const storage = (name, class_name) => ({
  name,
  class_name,
  type: 'durable_object_namespace',
  namespace_id: randomUUID(),
})
const service = (name, target, entrypoint) => ({
  name,
  type: 'service',
  service: 'admetos-' + target,
  entrypoint,
})
const db = (name, database_id) => ({ name, type: 'd1', database_id })
const limit = (name, limit) => ({
  name,
  type: 'ratelimit',
  namespace_id: randomUUID(),
  simple: { period: 60, limit },
})
const marker = createHash('sha256')
  .update('poggle/workspace/v1/poggle_platform_status_v1')
  .digest('base64url')
const dir = randomUUID(),
  control = randomUUID(),
  metric = randomUUID()
const databases = {
  [dir]: 'admetos-accounts',
  [control]: 'admetos-poggle-operations',
  [metric]: 'admetos-telemetry-metrics',
}
const make = () => ({
  'poggle-platform': [
    storage('WORKSPACES', 'Workspace'),
    secret('PROOF_WRAPPER'),
    limit('LOGIN_LIMIT', 30),
    limit('CLIENT_LIMIT', 6000),
    service('ACCESS', 'poggle-access', 'PoggleAccess'),
    { name: 'AI', type: 'ai' },
    { name: 'RELEASE', type: 'version_metadata' },
    { name: 'ASSETS', type: 'assets' },
  ],
  'admetos-poggle-access': [
    storage('BROWSERS', 'BrowserSession'),
    { ...service('POGGLE_RECEIPTS', '', 'PoggleReceipts'), service: 'poggle-platform' },
    service('ACCOUNTS', 'accounts'),
    service('EVENTS', 'events'),
    db('CONTROL', control),
    db('DIRECTORY', dir),
    db('METRICS', metric),
    secret('POGGLE_CLIENT_ID'),
    secret('POGGLE_CLIENT_SECRET'),
    config('OPERATE_PROOF_ORIGIN', 'https://operate.example'),
    secret('OPERATE_PROOF_KEYS'),
  ],
  'admetos-accounts': [
    service('POGGLE_METERS', 'poggle-access', 'PoggleMeters'),
    db('DB', dir),
    config('ISSUER', server),
    config('MCP_ORIGIN', mount),
  ],
  'admetos-mcp': [
    config('ISSUER', server),
    config('PUBLIC_ORIGIN', mount),
    config('POLICY_URL', 'https://govern.sh'),
    config('MCP_CLIENT_ID', secretValue),
    secret('MCP_CLIENT_SECRET'),
  ],
  'admetos-edge': [service('ACCOUNTS', 'accounts'), service('MCP', 'mcp')],
})
async function exercise({ bindings = make(), roll = false, missing = false } = {}) {
  const calls = []
  const versions = Object.fromEntries(Object.keys(bindings).map((k) => [k, randomUUID()]))
  const minute = (Math.floor(Date.now() / 60_000) - 1) * 60_000
  const snapshot = await observeCloudflare(
    {
      async request({ method, path, body }) {
        const [, , account, kind, _, id, command] = path.split('/')
        calls.push({ method, path, body })
        if (!account || account !== secretValue) throw Error('invalid scope')
        if (kind === 'workers') {
          if (command === 'deployments') {
            const version_id = roll && id === 'poggle-platform' ? randomUUID() : versions[id]
            return {
              success: true,
              result: { deployments: [{ versions: [{ version_id, percentage: 100 }] }] },
            }
          }
          if (missing && id === 'admetos-mcp') throw Error(secretValue)
          if (command === 'subdomain')
            return { success: true, result: { enabled: false, previews_enabled: false } }
          if (command === 'settings')
            return {
              success: true,
              result: { observability: { logs: { invocation_logs: false } }, bindings: bindings[id] },
            }
        }
        if (kind === 'd1' && databases[id]) {
          if (!command) return { success: true, result: { name: databases[id] } }
          const row =
            id === metric ? { slot: minute, received: minute / 1000 + 60 } : { ok: 1, grant_indexes: 1 }
          return { success: true, result: [{ success: true, results: [row] }] }
        }
        return { success: false }
      },
    },
    secretValue,
  )
  const release = {
    site: 'production',
    productionPKCE: true,
    version: versions['poggle-platform'],
    catalog: 21,
    tools: 14,
    records: 75,
    skills: 23,
    files: 29,
    operations: 616,
    paths: 38,
    startedAt: minute + 12_000,
    verifiedAt: minute + 24_000,
    manifest: 'c'.repeat(64),
    kit: 'a'.repeat(64),
    map: 'b'.repeat(64),
  }
  return { snapshot, release, calls }
}

test('operator collection keeps only known facts and read-only aggregate evidence', async () => {
  const { snapshot, release, calls } = await exercise()
  assert.ok(calls.length <= 32)
  const sql = calls.filter((c) => c.method !== 'GET')
  assert.equal(sql.length, 3)
  for (const { method, path, body } of sql) {
    assert.equal(method, 'POST')
    assert.match(path, /\/d1\/database\/[\da-f-]+\/query$/)
    assert.match(body.sql, /^SELECT /)
    assert.doesNotMatch(body.sql, /;|\b(INSERT|UPDATE|DELETE|DROP)\b/i)
  }
  assert.ok(sql.some((c) => c.body.sql.includes(marker)))
  const result = evaluate(snapshot, release)
  assert.ok(
    result.decisions.every((p) => p.configuration === 'checked' && p.workspace === 'not_assessed'),
    JSON.stringify(result.next),
  )
  assert.equal(result.next.length, 0)
  for (const text of [JSON.stringify(snapshot), JSON.stringify(result), report(result)]) {
    for (const id of [dir, control, metric, secretValue]) assert.ok(!text.includes(id))
  }
  assert.doesNotMatch(report(result), /<script|src=/i)
})

test('the offline handoff includes only the verified public manifest for a fresh deployed version', async () => {
  const { snapshot, release } = await exercise()
  snapshot.evidence.app_registration = false
  const current = evaluate(snapshot, release)
  const target = 'https://admetos.si/operator/apps?product=poggle&pin=' + release.manifest
  assert.deepEqual(
    current.next.map((a) => a.review),
    [target],
  )
  const html = report(current)
  assert.ok(html.includes(target.replace('&', '&amp;')))
  assert.ok(html.includes('Service manifest SHA-256'))
  assert.doesNotMatch(html, /<script|src=/i)
  for (const item of [
    evaluate(snapshot, { ...release, manifest: undefined }),
    evaluate(snapshot, { ...release, manifest: 'a'.repeat(64) + '&private' }),
    evaluate(snapshot, { ...release, version: randomUUID() }),
    evaluate({ ...snapshot, lastIdentityMinute: null }, release),
    evaluate(snapshot, release, Date.now() + lifetime),
  ]) {
    assert.ok(!item.next.some((a) => a.review))
    assert.ok(!report(item).includes('Review in Admetos'))
  }
  current.next[0].review = 'https://example.com'
  assert.ok(!report(current).includes('Review in Admetos'))
})

test('both manager bindings must point at the intended production service and entrypoint', async () => {
  for (const [worker, name, id] of [
    ['admetos-accounts', 'POGGLE_METERS', 'manager_view'],
    ['admetos-poggle-access', 'POGGLE_RECEIPTS', 'meter_receipts'],
  ]) {
    for (const change of [
      { service: 'other' },
      { entrypoint: 'PoggleAccess' },
      { environment: 'staging' },
      { type: 'plain_text' },
      null,
    ]) {
      const bindings = make()
      const target = bindings[worker].find((b) => b.name === name)
      if (change) Object.assign(target, change)
      else bindings[worker].push({ ...target })
      const { snapshot, release } = await exercise({ bindings })
      assert.equal(snapshot.evidence[id], false)
      const decisions = evaluate(snapshot, release).decisions
      assert.deepEqual(
        decisions.filter((d) => d.configuration === 'hold').map((d) => d.id),
        ['health'],
      )
      assert.deepEqual(decisions.find((d) => d.id === 'health').missing, [id])
    }
  }
})

test('mixed versions and stale evidence hold release, independently for every path', async () => {
  const { snapshot, release } = await exercise()
  const now = Date.now()
  for (const [dep, pub, time] of [
    [(await exercise({ roll: true })).snapshot, release, now],
    [snapshot, { ...release, site: 'loopback' }, now],
    [snapshot, { ...release, manifest: undefined }, now],
    [snapshot, { ...release, manifest: '1' }, now],
    [snapshot, { ...release, version: randomUUID() }, now],
    [snapshot, { ...release, productionPKCE: false }, now],
    [snapshot, { ...release, verifiedAt: now + 10000 }, now],
    [snapshot, { ...release, startedAt: now }, now],
    [snapshot, release, now + lifetime],
    [{ ...snapshot, lastIdentityMinute: now + 60000 }, release, now],
    [{ ...snapshot, since: now + 60000 }, release, now],
  ]) {
    const r = evaluate(dep, pub, time)
    assert.ok(r.decisions.every((p) => p.configuration === 'hold'))
  }
  const keys = new Set(Object.values(paths).flatMap((p) => p.checks))
  assert.equal(keys.size, evaluate(snapshot, release).rows.length)
  for (const id of Object.keys(snapshot.evidence)) {
    assert.ok(keys.has(id), id)
    for (const bad of [false, undefined, null, 1, 'true']) {
      const changed = structuredClone(snapshot)
      changed.evidence[id] = bad
      const result = evaluate(changed, release)
      for (const p of result.decisions) {
        assert.equal(p.configuration === 'hold', paths[p.id].checks.includes(id), id + ' ' + p.id)
      }
      assert.ok(
        result.next.some((row) => row.missing.includes(id)),
        id,
      )
    }
  }
})

test('an unconfigured gateway or an inaccessible source cannot become an approval', async () => {
  for (const missing of [true, false]) {
    const bindings = make()
    bindings['admetos-mcp'] = bindings['admetos-mcp'].filter((b) => b.name !== 'MCP_CLIENT_SECRET')
    bindings['admetos-mcp'].find((b) => b.name === 'MCP_CLIENT_ID').text = ''
    const { snapshot, release } = await exercise({ bindings, missing })
    const r = evaluate(snapshot, release)
    assert.equal(snapshot.evidence.gateway_secret, missing ? null : false)
    assert.equal(snapshot.evidence.gateway_client, missing ? null : false)
    assert.deepEqual(
      r.decisions.filter((p) => p.configuration === 'hold').map((x) => x.id),
      ['team'],
    )
    assert.ok(!report(r).includes(secretValue))
  }
  const bindings = make()
  bindings['admetos-poggle-access'].find((b) => b.name === 'DIRECTORY').database_id = metric
  const { snapshot, calls } = await exercise({ bindings })
  assert.equal(snapshot.evidence.directory_matches, false)
  assert.equal(snapshot.evidence.directory, false)
  assert.ok(!calls.some((c) => c.body?.sql.includes('oauthClient')))
})

test('CLI never overwrites a report or includes source data and uses separate hold and input exit codes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'poggle-ops-'))
  try {
    const { snapshot, release } = await exercise()
    const run = (...args) =>
      spawnSync(process.execPath, [fileURLToPath(new URL('check.mjs', import.meta.url)), ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: {},
      })
    const args = ['--deployment', 'dep.json', '--release', 'rel.json']
    await writeFile(join(dir, 'dep.json'), JSON.stringify({ ...snapshot, unknown: secretValue }))
    await writeFile(join(dir, 'rel.json'), JSON.stringify(release))
    const html = ['--html', 'ops.html']
    assert.equal(run(...args, ...html).status, 0)
    assert.ok(!(await readFile(join(dir, 'ops.html'), 'utf8')).includes(secretValue))
    assert.equal(run(...args, ...html).status, 1)
    assert.equal(run(...args, '--scope', 'constructor').status, 1)
    await writeFile(join(dir, 'rel.json'), JSON.stringify({ ...release, site: 'loopback' }))
    const hold = run(...args, '--scope', 'team', '--compact')
    assert.equal(hold.status, 2)
    assert.equal(JSON.parse(hold.stdout).workspace, 'not_assessed')
    assert.ok(!run('--program').stdout.includes(secretValue))
    assert.equal(run('--program').status, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
