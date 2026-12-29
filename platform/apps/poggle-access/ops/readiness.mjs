// Deployment evidence is private. Neither the report nor a successful exit
// status grants permission, establishes membership or substitutes for a run.
const minute = 60_000
export const lifetime = 10 * minute
const uuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)
const sha = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const positive = (n) => Number.isSafeInteger(n) && n > 0
const stable = ['project', 'access', 'accounts', 'router', 'gateway']
const label = {
  recent: 'Deployment evidence is complete and less than ten minutes old',
  public_build: 'The live manifest, application redirects, map and agent kit match the release checkout',
  same_release: 'The public response identifies the same Worker version as the control plane',
  telemetry: 'Admetos received a recent, closed identity window with a successful sign-in request',
  project_stable: 'Poggle has one stable production version',
  access_stable: 'The private access service has one stable production version',
  accounts_stable: 'Accounts has one stable production version',
  router_stable: 'The Admetos router has one stable production version',
  gateway_stable: 'The MCP gateway has one stable production version',
  project_private_urls: 'Poggle test subdomain and previews are disabled',
  access_private_urls: 'Private receiver subdomain and previews are disabled',
  project_private_logs: 'Poggle invocation logs are disabled',
  access_private_logs: 'Private invocation logs are disabled',
  storage_boundary: 'The public Worker has no direct data store binding outside workspace objects',
  workspace_store: 'The workspace object namespace is attached',
  session_store: 'The session object namespace is attached',
  version_binding: 'Runner checks use Worker version metadata',
  grant_indexes: 'The project, organization and grant history indexes are present',
  assets: 'Application assets are bound',
  ai: 'Workers AI is attached',
  proof_wrapper: 'The workspace signing key wrapper is stored as a secret',
  rate_limits: 'Sign-in and API requests have separate rate limits',
  private_rpc: 'The public Worker calls the private PoggleAccess entrypoint',
  issuer_service: 'Poggle resolves identity with Admetos Accounts',
  meter_receipts: 'The meter service compares closed minutes with PoggleReceipts',
  manager_view: 'Accounts reads workspace health through PoggleMeters',
  directory_matches: 'The receiver and Accounts use the same directory',
  control: 'The project access database matches the release',
  directory: 'The identity database matches the release',
  metrics: 'The Admetos metrics database matches the release',
  browser_client: 'The browser client slot is populated',
  authority: 'Admetos is the configured issuer',
  issuer_mount: 'The apex router binds the Accounts service',
  app_registration: 'One active first-party Poggle web registration has the expected home address',
  events_service: 'The private receiver binds Admetos Events',
  events_identity: 'Poggle service client and secret are provisioned',
  operate_identity: 'The Operate proof address and verification secret are provisioned',
  resource: 'Accounts issues tokens for the shared MCP address',
  team_mount: 'The apex router binds the MCP gateway',
  gateway_resource: 'The gateway uses the shared address and the Admetos issuer',
  gateway_client: 'The gateway has a non-empty client ID',
  gateway_secret: 'The gateway has a client secret binding',
  govern_policy: 'The gateway points to Govern policy',
}
const checks = (...s) => s.join(' ').split(' ')
const runtime = checks(
  'recent public_build same_release project_stable access_stable accounts_stable router_stable',
  'project_private_urls access_private_urls project_private_logs access_private_logs storage_boundary',
  'workspace_store session_store assets proof_wrapper version_binding rate_limits private_rpc issuer_service',
  'directory_matches control directory metrics browser_client authority issuer_mount telemetry',
)
const team = checks(
  'app_registration gateway_stable resource team_mount gateway_resource gateway_client gateway_secret govern_policy',
)
const bus = checks('app_registration events_service events_identity')
export const paths = {
  platform: {
    name: 'Workspace and direct project access',
    checks: runtime,
    owner: 'Workspace administrator and runner operator',
    acceptance:
      'Complete Admetos sign-in. Check a project grant with the pinned workspace key on the selected transport. Compare an approved task with its signed result and a closed activity window.',
  },
  fleet: {
    name: 'Project access at fleet scale',
    checks: [...runtime, 'grant_indexes'],
    owner: 'Project administrator and fleet operator',
    acceptance:
      'Check every distinct grant and role in a small first group. Confirm leases, limits, coverage, interrupted work and current signed results. Increase the group only while the queue, telemetry and independent review remain within limits. For delegated work, also require the team MCP checks.',
  },
  health: {
    name: 'Poggle health in Admetos',
    checks: [...runtime, 'meter_receipts', 'manager_view'],
    owner: 'Workspace administrator and reliability operator',
    acceptance:
      'Use a manager account and compare a closed minute with Monitoring. Check a second workspace separately. Verify that a regular member cannot see the report and that an incomplete receipt withholds totals.',
  },
  hosted: {
    name: 'Hosted evidence reading',
    checks: [...runtime, 'ai'],
    owner: 'Workspace administrator and reviewer',
    acceptance:
      'Opt in to the approved model and cost ceiling. Verify a bounded reading, exact citations, usage and independent human decision.',
  },
  team: {
    name: 'Admetos team MCP',
    checks: [...runtime, ...team],
    owner: 'Admetos operator and organization administrator',
    acceptance:
      'Review the tool declarations and install the app. Bind an approved subject to one project. Confirm discovery, Govern and the project receipt using a separately issued team credential.',
  },
  events: {
    name: 'Event delivery and graph readback',
    checks: [...runtime, ...bus],
    owner: 'Integration operator and project owner',
    acceptance:
      'Verify each consented scope in Service access. Reconcile one authorized event and read back its exact object in the target organization.',
  },
  operate: {
    name: 'Operate occurrences',
    checks: [...runtime, ...bus, 'operate_identity'],
    owner: 'Operate and Poggle operators',
    acceptance:
      'Configure the organization proof key. Verify a real authorized occurrence, including the original operation and resulting state.',
  },
}
const remediation = [
  [
    'recent public_build same_release',
    'Release operator',
    'Run production verification from the release checkout, then collect a fresh deployment snapshot. Use the version that is receiving traffic.',
  ],
  [
    'project_stable access_stable router_stable accounts_stable gateway_stable',
    'Release operator',
    'Resolve any split or changing deployment and check control-plane read access. Collect again before promotion.',
  ],
  [
    'project_private_urls access_private_urls project_private_logs access_private_logs storage_boundary',
    'Platform operator',
    'Review deployment settings. Disable preview URLs and invocation logging and keep all directory and telemetry access behind the private binding.',
  ],
  [
    'workspace_store session_store private_rpc proof_wrapper version_binding rate_limits assets issuer_service directory_matches control directory metrics browser_client authority issuer_mount',
    'Platform operator',
    'Compare the production bindings with both Worker manifests and the approved database names. Restore the correct bindings without replacing identity, key or workspace storage.',
  ],
  [
    'grant_indexes',
    'Database operator',
    'Check the grant read migration in the private Poggle control store. Confirm the query plans before expanding the fleet.',
  ],
  [
    'meter_receipts manager_view',
    'Reliability operator',
    'Deploy PoggleReceipts on Poggle, then bind it to the private meter service. Bind PoggleMeters to Accounts last. Preserve each existing identity and workspace binding and repeat the receipt check.',
  ],
  [
    'telemetry',
    'Reliability operator',
    'Start sign-in from the release check and wait for the minute to close. Confirm the aggregate in Admetos. Review delivery and retry state if it is absent.',
  ],
  [
    'app_registration',
    'Admetos operator',
    'Review the published Poggle manifest at admetos.si/operator/apps. Register or update the service client. Preserve the separate browser registration.',
  ],
  [
    'gateway_client gateway_secret',
    'Gateway operator',
    'Register the gateway through Accounts. Provision its own client ID and secret in the deployment store.',
  ],
  [
    'govern_policy gateway_resource resource',
    'Gateway operator',
    'Confirm Govern policy and align the Accounts resource and gateway address with https://admetos.si/mcp.',
  ],
  [
    'team_mount',
    'Routing operator',
    'After gateway validation, bind the team route. Preserve the Personal reader, app catalog and direct project endpoint.',
  ],
  [
    'events_service events_identity',
    'Service operator',
    'Bind Admetos Events and the registered Poggle machine identity in the private receiver. Verify read and publish independently.',
  ],
  [
    'operate_identity',
    'Operate operator',
    'Approve the proof service and organization key in the receiver. Keep keys out of client configuration.',
  ],
  ['ai', 'Platform operator', 'Review model policy and cost limits before attaching Workers AI.'],
]

export function evaluate(deployment, release, now = Date.now()) {
  if (deployment?.schema !== 'poggle.deployment/1' || !positive(now)) throw Error('invalid_snapshot')
  const { since, at, evidence, lastIdentityMinute: slot } = deployment
  const versions = Object.fromEntries(
    stable.map((key) => {
      const v = deployment.versions?.[key]
      return [key, uuid(v) ? v : null]
    }),
  )
  const valid = (t) => positive(t) && now - t >= -5000 && now - t < lifetime
  const recent = valid(since) && valid(at) && since <= at && at - since <= minute
  const published =
    release?.site === 'production' &&
    release.productionPKCE === true &&
    valid(release.verifiedAt) &&
    release.verifiedAt <= at + 5000 &&
    ['catalog', 'records', 'tools', 'files', 'skills', 'operations', 'paths'].every((k) =>
      positive(release[k]),
    ) &&
    sha(release.manifest) &&
    sha(release.kit) &&
    sha(release.map)
  const values = Object.fromEntries(
    Object.keys(label).map((k) => [k, typeof evidence?.[k] === 'boolean' ? evidence[k] : null]),
  )
  for (const key of stable) if (!versions[key]) values[key + '_stable'] = null
  values.recent = recent
  values.public_build = published
  values.same_release = published && !!versions.project && release.version === versions.project
  values.telemetry =
    values.telemetry === null
      ? null
      : values.telemetry &&
        valid(slot) &&
        slot % minute === 0 &&
        slot + minute <= at &&
        published &&
        slot >= Math.floor(release.startedAt / minute) * minute &&
        positive(release.startedAt) &&
        release.startedAt <= release.verifiedAt &&
        release.verifiedAt - release.startedAt <= 5 * minute
  const rows = Object.entries(values).map(([id, v]) => ({
    id,
    requirement: label[id],
    status: v === null ? 'unknown' : v ? 'confirmed' : 'hold',
  }))
  const decisions = Object.entries(paths).map(([id, p]) => {
    const missing = p.checks.filter((k) => values[k] !== true)
    return {
      id,
      name: p.name,
      configuration: missing.length ? 'hold' : 'checked',
      missing,
      owner: p.owner,
      acceptance: p.acceptance,
      workspace: 'not_assessed',
    }
  })
  const next = remediation.flatMap(([list, owner, action]) => {
    const missing = list.split(' ').filter((k) => values[k] !== true)
    if (!missing.length) return []
    const item = { owner, action, missing }
    if (
      missing.includes('app_registration') &&
      values.same_release &&
      values.project_stable &&
      recent &&
      values.telemetry
    )
      item.review = 'https://admetos.si/operator/apps?product=poggle&pin=' + release.manifest
    return [item]
  })
  return {
    schema: 'poggle.readiness/1',
    assessedAt: now,
    observedAt: valid(at) ? at : null,
    identityMinute: values.telemetry ? slot : null,
    expiresAt: values.telemetry && recent ? Math.min(since, release.verifiedAt, slot) + lifetime : null,
    versions,
    release: published
      ? { revision: release.catalog, manifest: release.manifest, kit: release.kit, map: release.map }
      : null,
    decisions,
    next,
    rows,
  }
}
