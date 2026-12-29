import { runnerQuery, grantsQuery, organizationCount } from './grant-queries.js'
import { jwtVerify } from 'jose'
import { AgentTokenClaims } from '@admetos/contracts'
import { keys, member, role, type BrowserIdentity } from './accounts.js'
import {
  allow,
  grantCapabilities,
  type Capability,
  Denied,
  hash,
  issuer,
  random,
  resource,
  scopes,
  type Env,
  type Actor,
  validId,
} from './shared.js'
interface Grant {
  id: string
  org: string
  project: string
  name: string
  issuer: string
  member: string
  membership_version: number
  subject: string | null
  permissions: string
  created: number
  expires: number
  revoked: number | null
}
export type GrantAction = {
  action: 'list' | 'create' | 'revoke' | 'audit' | 'runners'
  connection?: 'direct' | 'agent' | 'user'
  id?: string
  project?: string
  name?: string
  permissions?: Capability[]
  hours?: number
  subject?: string
  key?: string
  receivers?: boolean
  before?: number
}
function expose(g: Grant) {
  return {
    id: g.id,
    name: g.name,
    project: g.project,
    permissions: JSON.parse(g.permissions) as Capability[],
    actor: 'agent:' + g.id,
    subject: g.subject,
    created: g.created,
    expires: g.expires,
    revoked: g.revoked,
    issuer: 'user:' + g.issuer,
  }
}
function authorized(identity: BrowserIdentity) {
  allow(
    identity.actor.browser &&
      identity.actor.kind === 'person' &&
      ['owner', 'admin'].includes(identity.actor.role),
    403,
    'manager_required',
  )
}
export async function control(env: Env, identity: BrowserIdentity, a: GrantAction, now = Date.now()) {
  authorized(identity)
  const org = identity.actor.org,
    user = identity.user
  const db = env.CONTROL
  allow(!a.before || (Number.isSafeInteger(a.before) && a.before > 0), 400, 'invalid_cursor')
  // Select a grant without sending its subject or sponsor to a runner. A page
  // is a list of candidates. An exact check re-reads live membership and the
  // relevant consent, both when issuing a challenge and on its return.
  if (a.action === 'runners') {
    const kind = a.connection
    allow(kind === 'direct' || kind === 'agent' || kind === 'user', 400, 'invalid_connection')
    allow(typeof a.project === 'string' && /^prj_[a-f0-9]{32}$/.test(a.project), 400, 'invalid_project')
    allow(
      a.id === undefined ||
        (typeof a.id === 'string' && /^pga_[a-f0-9]{32}$/.test(a.id) && a.before === undefined),
      400,
      'invalid_grant',
    )
    const { results } = await db
      .prepare(runnerQuery(kind, !!a.id))
      .bind(
        org,
        a.project,
        now,
        ...(kind === 'user' ? ['user:' + user] : []),
        a.id ?? a.before ?? Number.MAX_SAFE_INTEGER,
      )
      .all<Grant & { seq: number }>()
    if (a.id) {
      const g = results[0]
      allow(g, 404, 'grant_not_found')
      await sponsor(env, g)
      if (kind !== 'direct') {
        const granted = await installation(env, org, 'poggle')
        const needsWrite = (JSON.parse(g.permissions) as string[]).some((p) => p !== 'read')
        allow(
          granted.has('context:read') && (!needsWrite || granted.has('context:write')),
          403,
          'scope_required',
        )
        if (kind === 'agent') await governAgent(env, org, g.subject!.slice(6))
        if (kind === 'user') allow(g.issuer === user, 403, 'subject_not_self')
      }
    }
    return {
      items: results.slice(0, 50).map((g) => ({
        id: g.id,
        name: g.name,
        actor: 'agent:' + g.id,
        expires: g.expires,
        permissions: JSON.parse(g.permissions) as Capability[],
      })),
      next: results.length > 50 ? results[49]!.seq : null,
    }
  }
  if (a.action === 'audit') {
    const { results } = await db
      .prepare(
        "SELECT seq,actor,CASE WHEN actor='system:expiry' AND action='grant.revoked' THEN 'grant.expired' ELSE action END action,ref,occurred FROM access_events WHERE org=? AND seq<? ORDER BY seq DESC LIMIT 101",
      )
      .bind(org, a.before ?? Number.MAX_SAFE_INTEGER)
      .all<{ seq: number }>()
    return { items: results.slice(0, 100), next: results.length > 100 ? results[99]!.seq : null }
  }
  if (a.action === 'list') {
    const filtered = a.receivers === true
    allow(
      !filtered || (typeof a.project === 'string' && /^prj_[a-f0-9]{32}$/.test(a.project)),
      400,
      'invalid_project',
    )
    const { results } = await db
      .prepare(grantsQuery(filtered))
      .bind(org, a.before ?? Number.MAX_SAFE_INTEGER, ...(filtered ? [a.project!, now] : []))
      .all<Grant & { seq: number }>()
    return {
      items: results.slice(0, 100).map(expose),
      next: results.length > 100 ? results[99]!.seq : null,
    }
  }
  if (a.action === 'revoke') {
    allow(validId(a.id), 400, 'invalid_grant')
    await db
      .prepare('UPDATE project_grants SET revoked=?,revoked_by=? WHERE org=? AND id=? AND revoked IS NULL')
      .bind(now, user, org, a.id)
      .run()
    const grant = await db
      .prepare(
        'SELECT id,project,name,permissions,created,issuer,subject,expires,revoked FROM project_grants WHERE org=? AND id=?',
      )
      .bind(org, a.id)
      .first<Grant>()
    allow(grant, 404, 'grant_not_found')
    return { grant: expose(grant) }
  }
  allow(
    a.action === 'create' && typeof a.key === 'string' && /^[A-Za-z0-9:._-]{8,120}$/.test(a.key),
    400,
    'invalid_key',
  )
  allow(typeof a.project === 'string' && /^prj_[a-f0-9]{32}$/.test(a.project), 400, 'invalid_project')
  const name = typeof a.name === 'string' ? a.name.trim() : ''
  allow(name && name.length <= 80 && !/[\x00-\x1f]/.test(name), 400, 'invalid_name')
  allow(a.hours && Number.isInteger(a.hours) && a.hours >= 1 && a.hours <= 720, 400, 'invalid_duration')
  allow(
    Array.isArray(a.permissions) &&
      ((a.permissions.includes('read') &&
        a.permissions.length <= grantCapabilities.length &&
        a.permissions.every((p) => grantCapabilities.some((cap) => p === cap))) ||
        (a.permissions.length === 1 && a.permissions[0] === 'witness')),
    400,
    'invalid_scope',
  )
  if (a.subject !== undefined) {
    allow(
      typeof a.subject === 'string' && /^(agent|user):[a-zA-Z0-9_-]{1,128}$/.test(a.subject),
      400,
      'invalid_subject',
    )
    const [kind, target] = a.subject.split(':')
    if (kind === 'user') {
      // A delegated caller works for their own account only. A different
      // manager cannot enroll an unsuspecting person as a contributor.
      allow(target === user, 403, 'subject_not_self')
    } else {
      const known = await env.DIRECTORY.prepare(
        "SELECT agentId FROM agentPrincipal WHERE agentId=? AND organizationId=? AND status='active' AND appId='govern'",
      )
        .bind(target, org)
        .first()
      allow(known, 404, 'agent_unknown')
    }
    // The one-subject index must still protect a live enrollment under races.
    // Release only an already-expired slot in this workspace. Keep the old
    // grant, key and trigger-generated audit trail, even on a duplicate retry.
    await db
      .prepare(
        "UPDATE project_grants SET revoked=expires,revoked_by='system:expiry' WHERE org=? AND subject=? AND expires<=? AND revoked IS NULL",
      )
      .bind(org, a.subject, now)
      .run()
  }
  const id = 'pga_' + crypto.randomUUID().replaceAll('-', '')
  const secret = a.subject ? null : 'pga_' + random()
  const digest = secret ? await hash(secret) : null
  const expires = now + a.hours * 3600000
  const perms = [...new Set(a.permissions)]
  allow(!perms.includes('invoke') || perms.includes('work'), 400, 'work_required')
  // A completed issuance cannot be replayed to retrieve its secret. The
  // listing exposes the grant id so a lost creation can be revoked safely.
  const saved = await db
    .prepare(
      `INSERT INTO project_grants(id,org,project,name,issuer,member,membership_version,token_hash,subject,permissions,created,expires,operation)
  SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE (${organizationCount})<5000
  ON CONFLICT DO NOTHING RETURNING id`,
    )
    .bind(
      id,
      org,
      a.project,
      name,
      user,
      identity.member.member,
      identity.member.version,
      digest,
      a.subject ?? null,
      JSON.stringify(perms),
      now,
      expires,
      a.key,
      org,
      now,
    )
    .first()
  allow(saved, 409, 'check_existing_grants')
  return {
    grant: {
      id,
      project: a.project,
      name,
      permissions: perms,
      issuer: identity.actor.actor,
      created: now,
      expires,
      revoked: null,
      subject: a.subject ?? null,
      actor: 'agent:' + id,
    },
    ...(secret ? { secret } : {}),
  }
}
async function installation(env: Env, org: string, app: string) {
  const row = await env.DIRECTORY.prepare(
    "SELECT scopes FROM appInstallation WHERE organizationId=? AND appId=? AND status='active'",
  )
    .bind(org, app)
    .first<{ scopes: string }>()
  allow(row, 403, 'install_required')
  const list = JSON.parse(row.scopes) as string[]
  allow(Array.isArray(list), 403, 'install_required')
  return new Set(list)
}
async function sponsor(env: Env, grant: Grant) {
  const current = await member(env, grant.issuer, grant.org)
  allow(
    current.member === grant.member &&
      current.version === grant.membership_version &&
      role(current) !== 'member',
  )
  return current
}
async function governAgent(env: Env, org: string, id: string) {
  const authority = await installation(env, org, 'govern')
  allow(authority.has('agents:act'), 403, 'agent_disabled')
  allow(
    await env.DIRECTORY.prepare(
      "SELECT agentId FROM agentPrincipal WHERE agentId=? AND organizationId=? AND status='active' AND appId='govern'",
    )
      .bind(id, org)
      .first(),
  )
}
// An app-audience token from the Admetos MCP gateway or Govern is still a
// machine action. A live installation AND a project assignment are required.
async function federated(env: Env, token: string) {
  const jwks = await keys(env)
  const verified = await jwtVerify(token, jwks, {
    issuer,
    audience: resource,
    typ: 'at+jwt',
    algorithms: ['ES256'],
    requiredClaims: ['exp', 'iat', 'sub', 'jti', 'scope', 'client_id'],
  }).catch(() => null)
  allow(verified)
  const claim = verified.payload
  allow(
    claim.aud === resource ||
      (Array.isArray(claim.aud) && claim.aud.length === 1 && claim.aud[0] === resource),
  )
  const org = claim.org as { id?: string; role?: string; membershipVersion?: number }
  allow(validId(org?.id) && !claim.act && typeof claim.sub === 'string')
  const requested = scopes(claim.scope)
  let subject: string
  if (org.role === 'agent' || claim.sub.startsWith('agent:')) {
    const agent = AgentTokenClaims.safeParse(claim)
    allow(agent.success && agent.data.app === 'govern')
    const id = agent.data.agent.id
    await governAgent(env, org.id, id)
    subject = 'agent:' + id
  } else {
    allow(org.role && ['member', 'owner', 'admin'].includes(org.role) && validId(claim.sub) && !claim.agent)
    const account = await member(env, claim.sub, org.id)
    allow((org.membershipVersion ?? 0) === account.version)
    subject = 'user:' + claim.sub
  }
  const granted = await installation(env, org.id, 'poggle')
  allow(requested.has('context:read') && granted.has('context:read'), 403, 'scope_required')
  return {
    org: org.id,
    subject,
    write: requested.has('context:write') && granted.has('context:write'),
    expires: claim.exp! * 1000,
  }
}

export async function resolveToken(env: Env, token: string, now = Date.now()): Promise<Actor> {
  allow(typeof token === 'string' && token.length <= 16000)
  let grant: Grant | null,
    expires = Infinity,
    write = true
  const fields =
    'id,org,project,name,permissions,created,issuer,subject,member,membership_version,expires,revoked'
  if (/^pga_[a-zA-Z0-9_-]{43}$/.test(token)) {
    grant = await env.CONTROL.prepare(
      'SELECT ' + fields + ' FROM project_grants WHERE token_hash=? AND revoked IS NULL AND expires>?',
    )
      .bind(await hash(token), now)
      .first<Grant>()
  } else if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    const f = await federated(env, token)
    grant = await env.CONTROL.prepare(
      'SELECT ' +
        fields +
        ' FROM project_grants WHERE org=? AND subject=? AND revoked IS NULL AND expires>?',
    )
      .bind(f.org, f.subject, now)
      .first<Grant>()
    expires = f.expires
    write = f.write
    allow(grant, 403, 'project_grant_required')
  } else throw new Denied(401, 'invalid_token')
  allow(grant)
  const current = await sponsor(env, grant)
  const permitted = JSON.parse(grant.permissions) as Capability[]
  // A blind check may see only pinned inputs. Never downgrade this grant
  // into general read access when consent is narrowed to context:read.
  if (permitted.includes('witness')) allow(write && permitted.length === 1, 403, 'scope_required')
  return {
    org: grant.org,
    workspace: current.name,
    personal: !!current.personal,
    kind: 'agent',
    grantVersion: grant.membership_version,
    role: 'agent',
    browser: false,
    name: grant.name,
    actor: 'agent:' + grant.id,
    sponsor: 'user:' + grant.issuer,
    ...(grant.subject ? { subject: grant.subject } : {}),
    project: grant.project,
    expires: Math.min(grant.expires, expires),
    permissions: write ? permitted : ['read'],
  }
}

/** Activation checks one exact receiver. Each read and acknowledgment still
 * resolves the actual token, membership and active installation afresh. */
export async function deliveryTarget(env: Env, org: string, project: string, agent: string) {
  allow(
    validId(org) && /^prj_[a-f0-9]{32}$/.test(project) && /^agent:pga_[a-f0-9]{32}$/.test(agent),
    400,
    'invalid_target',
  )
  const target = await env.CONTROL.prepare(
    'SELECT permissions,issuer,member,membership_version FROM project_grants WHERE org=? AND project=? AND id=? AND revoked IS NULL AND expires>?',
  )
    .bind(org, project, agent.slice(6), Date.now())
    .first<Grant>()
  allow(target, 403, 'delivery_grant_required')
  const permissions = JSON.parse(target.permissions)
  allow(
    Array.isArray(permissions) && permissions.includes('read') && permissions.includes('deliver'),
    403,
    'delivery_grant_required',
  )
  const current = await member(env, target.issuer, org)
  allow(
    current.member === target.member &&
      current.version === target.membership_version &&
      role(current) !== 'member',
    403,
    'delivery_grant_required',
  )
  return true
}
