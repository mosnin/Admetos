// Manager-only diagnostics. No part of this report is an authorization
// decision. The receiver revalidates every credential when it is used.
import {
  AppManifest,
  ToolPolicyDeclaration,
  canonicalJson,
  pendingToolChanges,
  toolChanges,
  toolsDigest,
} from '@admetos/contracts'
import { clientAppMetadata } from '../../accounts/src/apps.js'
import { readCapped } from '../../accounts/src/operator.js'
import type { BrowserIdentity } from './accounts.js'
import { allow, callback, issuer, type Env } from './shared.js'
import { checkEventGrant, operateAvailable } from './event-link.js'

export type Probe = 'discovery' | 'graph' | 'publish' | null
type ClientRecord = {
  disabled: number | null
  matches: number
  uri: string | null
  scopes: string | null
  redirectUris: string
  postLogoutRedirectUris: string | null
  metadata: string | null
}
type InstallRecord = { status: string; scopes: string | null; tools: string | null }
type GrantTotals = { direct: number; user: number; agent: number; witness: number }
const decode = (source: string | null) => {
  if (!source) return null
  try {
    return JSON.parse(source) as unknown
  } catch {
    return null
  }
}
function strings(source: string | null) {
  const value = decode(source)
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : []
}
const same = (a: readonly string[], b: readonly string[]) =>
  canonicalJson([...a].sort()) === canonicalJson([...b].sort())
const names = (list: readonly { name: string }[]) => list.map((t) => t.name)
const tools = ToolPolicyDeclaration.array().max(500)
const restricted = (scopes: string[]) => ({
  read: scopes.includes('context:read'),
  write: scopes.includes('context:write'),
  graph: scopes.includes('events:read'),
  publish: scopes.includes('events:publish'),
})
const teamSlug = (s: string) => s !== 'apps' && /^[a-z][a-z0-9-]{0,38}[a-z0-9]$/.test(s)
export async function gatewayDiscovery(slug: string, request: typeof fetch = fetch) {
  if (!teamSlug(slug)) return 'unsupported' as const
  // Only the team selected by Accounts. No forwarded headers, bearer, cookies,
  // custom origins, tool arguments, redirect hops or calls to a business app.
  const target = issuer + '/.well-known/oauth-protected-resource/mcp/' + slug
  try {
    const response = await request(target, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    })
    if (
      response.status !== 200 ||
      response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
    ) {
      await response.body?.cancel()
      return response.status === 404 ? ('unpublished' as const) : ('unavailable' as const)
    }
    const text = await readCapped(response, 16384)
    if (!text) return 'mismatch' as const
    const p = JSON.parse(text)
    return p?.resource === issuer + '/mcp/' + slug &&
      Array.isArray(p.authorization_servers) &&
      p.authorization_servers.length === 1 &&
      p.authorization_servers[0] === issuer &&
      Array.isArray(p.bearer_methods_supported) &&
      p.bearer_methods_supported.includes('header') &&
      Array.isArray(p.scopes_supported) &&
      p.scopes_supported.includes('context:read') &&
      p.scopes_supported.includes('context:write')
      ? ('confirmed' as const)
      : ('mismatch' as const)
  } catch {
    return 'unavailable' as const
  }
}
export async function activation(
  env: Env,
  identity: BrowserIdentity,
  org: string,
  expected: unknown,
  project: string | null,
  probe: Probe,
) {
  const { actor } = identity
  allow(actor.org === org, 409, 'workspace_changed')
  allow(
    actor.kind === 'person' && actor.browser && (actor.role === 'owner' || actor.role === 'admin'),
    403,
    'manager_required',
  )
  allow(
    project === null || (typeof project === 'string' && /^prj_[a-f0-9]{32}$/.test(project)),
    400,
    'invalid_project',
  )
  allow(
    probe === null || probe === 'discovery' || probe === 'graph' || probe === 'publish',
    400,
    'invalid_action',
  )
  const pin = AppManifest.safeParse(expected)
  allow(pin.success, 503, 'manifest_invalid')
  const release = pin.data
  allow(
    release.id === 'poggle' &&
      release.publisher.firstParty &&
      release.homepage === 'https://poggle.admetos.si' &&
      release.mcp?.url === release.homepage + '/api/mcp' &&
      release.mcp.tools.length > 0 &&
      same(release.auth.redirectUris, [callback]),
    503,
    'manifest_invalid',
  )
  const wanted = release.mcp!.tools
  const wantedNames = names(wanted)
  const at = Date.now()
  // The query compares the configured client ID in place. No client ID or
  // credential column is projected into the result, even for an operator.
  const [client, install, govern, counts] = await Promise.all([
    env.DIRECTORY.prepare(
      `SELECT disabled,uri,redirectUris,postLogoutRedirectUris,scopes,metadata,
    CASE WHEN clientId=? THEN 1 ELSE 0 END AS matches
    FROM oauthClient WHERE applicationType='web' AND softwareId='poggle'`,
    )
      .bind(env.POGGLE_CLIENT_ID ?? '')
      .first<ClientRecord>(),
    env.DIRECTORY.prepare(
      "SELECT status,scopes,tools FROM appInstallation WHERE organizationId=? AND appId='poggle'",
    )
      .bind(org)
      .first<InstallRecord>(),
    env.DIRECTORY.prepare(
      "SELECT scopes FROM appInstallation WHERE organizationId=? AND appId='govern' AND status='active'",
    )
      .bind(org)
      .first<{ scopes: string }>(),
    project
      ? env.CONTROL.prepare(
          `SELECT
    count(*) FILTER (WHERE subject IS NULL AND instr(permissions,'"work"')>0) AS direct,
    count(*) FILTER (WHERE subject=? AND membership_version=? AND member=? AND issuer=? AND instr(permissions,'"work"')>0) AS user,
    count(*) FILTER (WHERE subject LIKE 'agent:%' AND instr(permissions,'"work"')>0) AS agent,
    count(*) FILTER (WHERE permissions = '["witness"]') AS witness
    FROM project_grants WHERE org=? AND project=? AND revoked IS NULL AND expires>?`,
        )
          .bind(
            actor.actor,
            identity.member.version,
            identity.member.member,
            identity.user,
            org,
            project,
            at,
          )
          .first<GrantTotals>()
      : null,
  ])
  const current = client && !client.disabled ? clientAppMetadata(client.metadata) : undefined
  const meta = current?.appId === 'poggle' ? current : undefined
  const registered = meta?.mcpTools ?? []
  const installActive = install?.status === 'active'
  const parsed = tools.safeParse(installActive && install?.tools ? decode(install.tools) : [])
  const approved = parsed.success ? parsed.data : []
  const distinct = (rows: typeof approved) => new Set(names(rows)).size === rows.length
  const scopeSet = client ? strings(client.scopes) : []
  const service = restricted(scopeSet)
  const grant = restricted(installActive ? strings(install.scopes) : [])
  const checks = {
    origin: !!client && client.uri === release.homepage && meta?.firstParty === true,
    redirects:
      !!client &&
      same(strings(client.redirectUris), release.auth.redirectUris) &&
      same(strings(client.postLogoutRedirectUris), release.auth.postLogoutRedirectUris),
    endpoint: !!meta && meta.mcpUrl === release.mcp!.url,
    scopes: same(scopeSet, release.auth.scopes),
    delegation: !!meta && same(meta.agentScopes ?? [], release.auth.agents?.scopes ?? []),
    objects: !!meta && canonicalJson(meta.objects ?? []) === canonicalJson(release.objects),
    declarations: distinct(registered) && toolChanges(registered, wanted).length === 0,
  }
  const registration = !client
    ? 'missing'
    : client.disabled
      ? 'disabled'
      : !meta
        ? 'invalid'
        : Object.values(checks).every(Boolean)
          ? 'current'
          : 'changed'
  const changes = toolChanges(registered, wanted)
  const needsReview = installActive ? pendingToolChanges(approved, registered) : []
  const changesFromPin = toolChanges(approved, wanted)
  const gateway = actor.gateway
  const visible = new Set(gateway?.pinned ?? [])
  const agreed = wantedNames.filter(
    (name) =>
      visible.has(name) &&
      !changes.some((c) => c.tool === name) &&
      !changesFromPin.some((c) => c.tool === name),
  )
  const credentials =
    !env.EVENTS || !env.POGGLE_CLIENT_ID || !env.POGGLE_CLIENT_SECRET
      ? 'unconfigured'
      : !client?.matches
        ? 'mismatch'
        : 'configured'
  const issuerCheck = (action: 'graph' | 'publish') => {
    if (
      registration !== 'current' ||
      !installActive ||
      !service[action] ||
      !grant[action] ||
      credentials !== 'configured'
    )
      return 'blocked' as const
    return probe === action
      ? checkEventGrant(env, org, action === 'graph' ? 'events:read' : 'events:publish')
      : ('unchecked' as const)
  }
  const slug = identity.member.slug
  const [digest, discovery, readGrant, publishGrant] = await Promise.all([
    toolsDigest(wanted),
    !teamSlug(slug)
      ? ('unsupported' as const)
      : probe === 'discovery'
        ? gatewayDiscovery(slug)
        : ('unchecked' as const),
    issuerCheck('graph'),
    issuerCheck('publish'),
  ])
  return {
    version: 1,
    at,
    registration,
    checks,
    installation: !install ? 'missing' : installActive ? 'active' : 'inactive',
    scopes: grant,
    govern: strings(govern?.scopes ?? null).includes('agents:act'),
    consent: {
      listed: !!gateway?.listed,
      endpoint: !!gateway?.registeredEndpoint,
      read: !!gateway?.read,
      write: !!gateway?.write,
    },
    tools: {
      digest,
      expected: wantedNames,
      aligned: installActive && parsed.success && distinct(approved) ? agreed : [],
      pending: needsReview.length,
      changes: changes.length,
      valid: parsed.success && distinct(approved),
    },
    counts,
    discovery,
    services: { credentials, read: readGrant, publish: publishGrant, operate: operateAvailable(env, org) },
  }
}
