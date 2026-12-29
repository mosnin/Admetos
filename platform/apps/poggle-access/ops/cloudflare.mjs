// Internal operator tool, not imported into either Worker. Keep this method
// self-contained for Cloudflare code mode. Its return type contains no
// account IDs, secret values, client IDs, member or workspace identifiers.
export async function observeCloudflare(cloudflare, accountId) {
  const since = Date.now()
  const names = {
    project: 'poggle-platform',
    access: 'admetos-poggle-access',
    accounts: 'admetos-accounts',
    gateway: 'admetos-mcp',
    router: 'admetos-edge',
  }
  const evidence = {}
  async function read(path, sql) {
    try {
      const r = await cloudflare.request({
        method: sql ? 'POST' : 'GET',
        path: '/accounts/' + accountId + path,
        ...(sql ? { body: { sql } } : {}),
      })
      if (!r?.success) return null
      if (!sql) return r.result ?? null
      const row = r.result?.[0]
      return row?.success && row.results?.length === 1 ? row.results[0] : null
    } catch {
      return null
    }
  }
  const script = (key, path) => read('/workers/scripts/' + names[key] + '/' + path)
  const versions = async () =>
    Object.fromEntries(
      await Promise.all(
        Object.keys(names).map(async (key) => {
          const list = (await script(key, 'deployments'))?.deployments?.[0]?.versions
          const one =
            Array.isArray(list) && list.length === 1 && list[0]?.percentage === 100 ? list[0] : null
          return [key, /^[0-9a-f-]{36}$/i.test(one?.version_id ?? '') ? one.version_id : null]
        }),
      ),
    )
  const start = await versions()
  const reports = Object.fromEntries(
    await Promise.all(Object.keys(names).map(async (key) => [key, await script(key, 'settings')])),
  )
  const byName = (key, name) => {
    const bindings = reports[key]?.bindings
    if (!Array.isArray(bindings)) return null
    const found = bindings.filter((x) => x.name === name)
    return found.length === 1 ? found[0] : null
  }
  const put = (id, key, test) => {
    evidence[id] = Array.isArray(reports[key]?.bindings) ? Boolean(test) : null
  }
  const value = (key, name) => {
    const b = byName(key, name)
    return b?.type === 'plain_text' && typeof b.text === 'string' ? b.text.trim() : ''
  }
  const configured = (key, name) => byName(key, name)?.type === 'secret_text' || !!value(key, name)
  const secret = (key, name) => byName(key, name)?.type === 'secret_text'
  const service = (key, name, target) => {
    const b = byName(key, name)
    return (
      b?.type === 'service' && b.service === target && (!b.environment || b.environment === 'production')
    )
  }
  const object = (key, name, cls) => {
    const b = byName(key, name)
    return (
      b?.type === 'durable_object_namespace' && b.class_name === cls && !!b.namespace_id && !b.script_name
    )
  }
  await Promise.all(
    ['project', 'access'].map(async (key) => {
      const d = await script(key, 'subdomain')
      evidence[key + '_private_urls'] = d ? d.enabled === false && d.previews_enabled === false : null
      put(key + '_private_logs', key, reports[key]?.observability?.logs?.invocation_logs === false)
    }),
  )
  const forbid = ['d1', 'kv_namespace', 'hyperdrive', 'r2_bucket']
  put('storage_boundary', 'project', !reports.project?.bindings?.some((b) => forbid.includes(b.type)))
  put('workspace_store', 'project', object('project', 'WORKSPACES', 'Workspace'))
  put('session_store', 'access', object('access', 'BROWSERS', 'BrowserSession'))
  put('version_binding', 'project', byName('project', 'RELEASE')?.type === 'version_metadata')
  put('assets', 'project', byName('project', 'ASSETS')?.type === 'assets')
  put('ai', 'project', byName('project', 'AI')?.type === 'ai')
  put('proof_wrapper', 'project', secret('project', 'PROOF_WRAPPER'))
  const limit = (name, max) => {
    const b = byName('project', name)
    return (
      b?.type === 'ratelimit' &&
      Boolean(b.namespace_id) &&
      b.simple?.period === 60 &&
      Number.isInteger(b.simple.limit) &&
      b.simple.limit > 0 &&
      b.simple.limit <= max
    )
  }
  put(
    'rate_limits',
    'project',
    limit('LOGIN_LIMIT', 30) &&
      limit('CLIENT_LIMIT', 6000) &&
      byName('project', 'LOGIN_LIMIT').namespace_id !== byName('project', 'CLIENT_LIMIT').namespace_id,
  )
  put(
    'private_rpc',
    'project',
    service('project', 'ACCESS', names.access) &&
      byName('project', 'ACCESS')?.entrypoint === 'PoggleAccess',
  )
  put('issuer_service', 'access', service('access', 'ACCOUNTS', names.accounts))
  put(
    'meter_receipts',
    'access',
    service('access', 'POGGLE_RECEIPTS', names.project) &&
      byName('access', 'POGGLE_RECEIPTS')?.entrypoint === 'PoggleReceipts',
  )
  put(
    'manager_view',
    'accounts',
    service('accounts', 'POGGLE_METERS', names.access) &&
      byName('accounts', 'POGGLE_METERS')?.entrypoint === 'PoggleMeters',
  )
  put('events_service', 'access', service('access', 'EVENTS', 'admetos-events'))
  put(
    'events_identity',
    'access',
    configured('access', 'POGGLE_CLIENT_ID') && secret('access', 'POGGLE_CLIENT_SECRET'),
  )
  put(
    'operate_identity',
    'access',
    configured('access', 'OPERATE_PROOF_ORIGIN') && secret('access', 'OPERATE_PROOF_KEYS'),
  )
  const issuer = 'https://admetos.si'
  put('authority', 'accounts', value('accounts', 'ISSUER') === issuer)
  put('resource', 'accounts', value('accounts', 'MCP_ORIGIN') === issuer + '/mcp')
  put(
    'gateway_resource',
    'gateway',
    value('gateway', 'PUBLIC_ORIGIN') === issuer + '/mcp' && value('gateway', 'ISSUER') === issuer,
  )
  put('gateway_client', 'gateway', configured('gateway', 'MCP_CLIENT_ID'))
  put('gateway_secret', 'gateway', secret('gateway', 'MCP_CLIENT_SECRET'))
  put('govern_policy', 'gateway', value('gateway', 'POLICY_URL') === 'https://govern.sh')
  put('team_mount', 'router', service('router', 'MCP', names.gateway))
  put('issuer_mount', 'router', service('router', 'ACCOUNTS', names.accounts))

  // Only query the expected databases. Never forward a directory member,
  // account identifier or an installation row to the control plane.
  const dbId = (b) => (b?.type === 'd1' ? b.database_id || b.id : null)
  const directory = dbId(byName('access', 'DIRECTORY'))
  evidence.directory_matches =
    reports.accounts && reports.access ? !!directory && directory === dbId(byName('accounts', 'DB')) : null
  const sources = [
    [
      'CONTROL',
      'admetos-poggle-operations',
      'browser_client',
      "SELECT EXISTS(SELECT 1 FROM oauth_registration WHERE slot='poggle' AND length(client_id)>0) AS ok,(SELECT count(*)=3 FROM sqlite_master WHERE type='index' AND tbl_name='project_grants' AND name IN('grants_history_cursor','grants_project_expiry','grants_workspace_expiry')) AS grant_indexes",
    ],
    [
      'DIRECTORY',
      'admetos-accounts',
      'app_registration',
      "SELECT count(*)=1 AND coalesce(max(coalesce(disabled,0)=0 AND uri='https://poggle.admetos.si'),0) AS ok FROM oauthClient WHERE applicationType='web' AND softwareId='poggle'",
    ],
    [
      'METRICS',
      'admetos-telemetry-metrics',
      'telemetry',
      "SELECT max(start_ms) AS slot,received AS received FROM poggle_worker_windows w WHERE partition='Z49_dZdekHRO_tCP_moIQ8C-RlkMxfAVX5Mmq8GsanI' AND source='workers.production' AND start_ms>=(unixepoch()-1800)*1000 AND EXISTS (SELECT 1 FROM json_each(w.payload,'$.bins') b WHERE json_extract(b.value,'$.channel')='browser' AND json_extract(b.value,'$.operation')='identity' AND json_extract(b.value,'$.calls')>json_extract(b.value,'$.errors')+json_extract(b.value,'$.denied'))",
    ],
  ]
  let lastIdentityMinute = null
  await Promise.all(
    sources.map(async ([binding, name, id, sql]) => {
      const db = dbId(byName('access', binding))
      const okId = typeof db === 'string' && /^[a-f0-9-]{36}$/i.test(db)
      const path = okId ? '/d1/database/' + db : ''
      const metadata = okId ? await read(path) : null
      evidence[binding.toLowerCase()] =
        !reports.access || (okId && !metadata) ? null : metadata?.name === name
      const row = metadata?.name === name ? await read(path + '/query', sql) : null
      if (binding === 'CONTROL')
        evidence.grant_indexes = Number.isInteger(row?.grant_indexes) ? row.grant_indexes === 1 : null
      if (id === 'telemetry') {
        lastIdentityMinute = Number.isSafeInteger(row?.slot) ? row.slot : null
        evidence[id] = row
          ? !!lastIdentityMinute &&
            Number.isSafeInteger(row.received) &&
            row.received * 1000 >= lastIdentityMinute + 60000 &&
            row.received * 1000 <= Date.now() + 5000
          : null
      } else evidence[id] = Number.isInteger(row?.ok) ? row.ok === 1 : null
    }),
  )
  const end = await versions()
  const stable = {}
  for (const key of Object.keys(names)) {
    stable[key] = start[key] !== null && start[key] === end[key] ? start[key] : null
    evidence[key + '_stable'] = stable[key] ? true : null
  }
  return {
    schema: 'poggle.deployment/1',
    since,
    at: Date.now(),
    versions: stable,
    lastIdentityMinute,
    evidence,
  }
}
