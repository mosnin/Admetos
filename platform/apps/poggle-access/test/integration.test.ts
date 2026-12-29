import { describe, it, expect, vi } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { org, setup, follow, consent, cheapPasswordHasher } from '../../accounts/test/helpers.js'
import {
  browserIdentity,
  confirmId,
  exchange,
  loginURL,
  registerClient,
  workspaces,
} from '../src/accounts.js'
import { random, hash, callback, issuer, type Env } from '../src/shared.js'
import { d1 } from './d1.js'

// The shipped issuer overrides the SDK's default origin. Keep Accounts'
// actual provider, adapter, JWT signing, consent, browser and directory.
vi.mock('@admetos/contracts', async (original) => ({
  ...(await original<typeof import('@admetos/contracts')>()),
  ADMETOS_ISSUER: 'https://admetos.si',
}))
export async function world() {
  const auth = await setup({ passwordHasher: cheapPasswordHasher })
  const acme = await org(auth, 'acme')
  const db = new Database(':memory:')
  db.exec(readFileSync(new URL('../migrations/0001_access.sql', import.meta.url), 'utf-8'))
  db.exec(readFileSync(new URL('../migrations/0002_grant_reads.sql', import.meta.url), 'utf-8'))
  const env = {
    ACCOUNTS: {
      fetch: async (url: string, init: RequestInit) =>
        auth.app.request(url, {
          ...init,
          headers: { ...init.headers, 'cf-connecting-ip': '203.0.113.10' },
        } as any),
    },
    DIRECTORY: d1(auth.sqlite),
    CONTROL: d1(db),
  } as unknown as Env
  const client = await registerClient(env)
  expect(await registerClient(env)).toBe(client)
  const verifier = random(),
    state = random(),
    nonce = random()
  const login = loginURL(client, state, nonce, await hash(verifier), acme.id)
  const step = await follow(acme.owner.browser, login)
  expect(new URL(step.url).origin).toBe(issuer)
  expect(new URL(step.url).pathname).toBe('/consent')
  const approved = new URL(await consent(acme.owner.browser, step.url))
  expect(approved.origin + approved.pathname).toBe(callback)
  expect(approved.searchParams.get('state')).toBe(state)
  const code = approved.searchParams.get('code')!
  const pair = await exchange(env, client, {
    grant_type: 'authorization_code',
    redirect_uri: callback,
    code_verifier: verifier,
    code,
  })
  const identity = await browserIdentity(env, pair.access_token, client, acme.id)
  await confirmId(pair, env, client, nonce, identity.user)
  return { auth, db, acme, env, identity, client, code, verifier, pair }
}
describe('the live Accounts implementation', () => {
  it('accepts the registered PKCE browser, verifies identity and refresh, and drops revoked membership', async () => {
    const { auth, acme, env, identity, client, code, verifier, pair } = await world()
    expect(identity.actor.role).toBe('owner')
    expect(identity.actor.org).toBe(acme.id)
    expect(identity.user).toBe(acme.owner.id)
    expect((await workspaces(env, identity.user)).map((o) => o.id)).toContain(acme.id)
    await expect(browserIdentity(env, pair.access_token, client, 'other')).rejects.toThrow(
      'workspace_mismatch',
    )
    await expect(browserIdentity(env, pair.access_token, client + 'x')).rejects.toThrow('reauthorize')
    await expect(confirmId(pair, env, client, 'wrong', identity.user)).rejects.toThrow('reauthorize')
    expect(pair.refresh_token).toBeTruthy()
    const second = await exchange(env, client, {
      grant_type: 'refresh_token',
      refresh_token: pair.refresh_token!,
    })
    expect((await browserIdentity(env, second.access_token, client)).actor.org).toBe(acme.id)
    await expect(
      exchange(env, client, {
        grant_type: 'authorization_code',
        redirect_uri: callback,
        code_verifier: verifier,
        code,
      }),
    ).rejects.toThrow()
    auth.sqlite.prepare('DELETE FROM member WHERE id=?').run(identity.member.member)
    await expect(browserIdentity(env, second.access_token, client)).rejects.toThrow('reauthorize')
  }, 20000)
})

import { control, resolveToken } from '../src/grants.js'
const request = {
  action: 'create' as const,
  project: 'prj_' + 'a'.repeat(32),
  key: 'op_grant1',
  name: 'Build fleet',
  hours: 24,
  permissions: ['read' as const, 'work' as const],
}
it('rotates a project secret exactly once, never lists it, and audits revocation', async () => {
  const { env, identity, db } = await world()
  const result = await control(env, identity, request)
  if (!('secret' in result && result.secret)) throw new Error('Expected one-time grant')
  const grant = result.grant!
  const principal = await resolveToken(env, result.secret)
  expect(principal).toMatchObject({
    kind: 'agent',
    role: 'agent',
    browser: false,
    project: request.project,
    sponsor: identity.actor.actor,
    permissions: request.permissions,
  })
  expect(JSON.stringify(db.prepare('SELECT * FROM project_grants').all())).not.toContain(result.secret)
  expect(JSON.stringify(await control(env, identity, { action: 'list' }))).not.toContain(result.secret)
  await expect(control(env, identity, request)).rejects.toThrow('check_existing_grants')
  await expect(
    control(env, { ...identity, actor: { ...identity.actor, role: 'member' } }, { action: 'list' }),
  ).rejects.toThrow('manager_required')
  await expect(resolveToken(env, result.secret, Date.now() + 86400001)).rejects.toThrow('reauthorize')
  await control(env, identity, { action: 'revoke', id: grant.id })
  await control(env, identity, { action: 'revoke', id: grant.id })
  await expect(resolveToken(env, result.secret)).rejects.toThrow('reauthorize')
  const audit = await control(env, identity, { action: 'audit' })
  expect(audit.items?.length).toBe(2)
}, 20000)
it('rechecks the membership epoch before each delegated action', async () => {
  const { env, identity, auth } = await world()
  const result = await control(env, identity, request)
  if (!('secret' in result && result.secret)) throw new Error('No secret')
  const check = {
    action: 'runners' as const,
    connection: 'direct' as const,
    project: request.project,
    id: result.grant.id,
  }
  expect((await control(env, identity, check)).items?.length).toBe(1)
  auth.sqlite
    .prepare(
      'INSERT INTO membershipVersion VALUES(?,?,?) ON CONFLICT(organizationId,userId) DO UPDATE SET version=version+1',
    )
    .run(identity.actor.org, identity.user, 1)
  await expect(resolveToken(env, result.secret)).rejects.toThrow('reauthorize')
  await expect(control(env, identity, check)).rejects.toThrow('reauthorize')
}, 20000)

import {
  AGENT_TOKEN_GRANT,
  ACCESS_TOKEN_TYPE,
  TOKEN_EXCHANGE_GRANT,
  MCP_AUDIENCE,
} from '@admetos/contracts'
import { installFirstPartyApp } from '../../accounts/src/clients.js'
import { register, manifest, tokenRequest, appAudience } from '../../accounts/test/helpers.js'
it('accepts Admetos MCP exchange only after installation and explicit project assignment', async () => {
  const { env, identity, auth, acme } = await world()
  const govern = await register(
    auth,
    manifest({
      id: 'govern',
      firstParty: true,
      scopes: ['openid', 'org:read', 'agents:read', 'agents:act'],
    }),
  )
  const gateway = await register(auth, manifest({ id: 'mcp', firstParty: true, scopes: ['openid'] }))
  const delegates = ['context:read', 'context:write']
  await register(auth, {
    ...(manifest({
      id: 'poggle',
      firstParty: true,
      scopes: ['openid', 'org:read', ...delegates],
      agentScopes: delegates,
    }) as object),
    mcp: {
      url: 'https://poggle.admetos.si/api/mcp',
      tools: [
        { name: 'view', effect: 'read' },
        { name: 'claim', effect: 'write' },
      ],
    },
  })
  for (const appId of ['poggle', 'govern'])
    await installFirstPartyApp(
      auth.auth,
      auth.config,
      { org: acme.slug, appId },
      { headers: auth.operator },
    )
  const id = 'agt_live_poggle_01'
  const options = {
    grant_type: AGENT_TOKEN_GRANT,
    org: acme.slug,
    agent_id: id,
    agent_name: 'Runner',
    resource: MCP_AUDIENCE,
  }
  const outer = await tokenRequest(auth, govern, new URLSearchParams(options))
  expect(outer.status).toBe(200)
  const subject = String(outer.json.access_token)
  const redeem = async (scope: string) => {
    const result = await tokenRequest(
      auth,
      gateway,
      new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT,
        subject_token: subject,
        subject_token_type: ACCESS_TOKEN_TYPE,
        resource: appAudience('poggle'),
        scope,
      }),
    )
    expect(result.status).toBe(200)
    return String(result.json.access_token)
  }
  const token = await redeem(delegates.join(' '))
  await expect(resolveToken(env, subject)).rejects.toThrow('reauthorize')
  await expect(resolveToken(env, token)).rejects.toThrow('project_grant_required')
  const enrolled = await control(env, identity, { ...request, subject: 'agent:' + id })
  expect('secret' in enrolled).toBe(false)
  const current = await resolveToken(env, token)
  expect(current.project).toBe(request.project)
  expect(current.permissions).toEqual(['read', 'work'])
  expect((await resolveToken(env, await redeem('context:read'))).permissions).toEqual(['read'])
  const check = {
    action: 'runners' as const,
    connection: 'agent' as const,
    project: request.project,
    id: enrolled.grant?.id,
  }
  const fresh = await control(env, identity, check)
  expect(fresh.items).toEqual([
    {
      actor: current.actor,
      id: enrolled.grant?.id,
      name: request.name,
      expires: enrolled.grant?.expires,
      permissions: request.permissions,
    },
  ])
  await expect(control(env, identity, { ...check, connection: 'user' })).rejects.toThrow('grant_not_found')
  auth.sqlite.prepare("UPDATE agentPrincipal SET status='revoked' WHERE agentId=?").run(id)
  await expect(resolveToken(env, token)).rejects.toThrow('reauthorize')
  await expect(control(env, identity, check)).rejects.toThrow('reauthorize')
}, 20000)

it('preserves the old identity and audit trail when renewing one expired subject', async () => {
  const { env, identity, db } = await world()
  const start = Date.now()
  const op = { ...request, hours: 1, subject: 'user:' + identity.user }
  const original = await control(env, identity, op, start)
  expect(original.grant?.subject).toBe(op.subject)
  expect('secret' in original).toBe(false)
  const replacement = { ...op, key: 'replacement-key-001', project: 'prj_' + 'b'.repeat(32) }
  await expect(control(env, identity, replacement, start + 3599999)).rejects.toThrow(
    'check_existing_grants',
  )
  const current = await control(env, identity, replacement, start + 3600000)
  expect(current.grant?.id).not.toBe(original.grant?.id)
  expect(current.grant?.project).toBe(replacement.project)
  await expect(control(env, identity, replacement, start + 3600001)).rejects.toThrow(
    'check_existing_grants',
  )
  const rows = db.prepare('SELECT id,revoked FROM project_grants ORDER BY created').all()
  expect(rows).toEqual([
    { id: original.grant?.id, revoked: start + 3600000 },
    { id: current.grant?.id, revoked: null },
  ])
  const audit = await control(env, identity, { action: 'audit' })
  expect(audit.items?.map((x: any) => x.action)).toEqual([
    'grant.created',
    'grant.expired',
    'grant.created',
  ])
}, 20000)

it('keeps blind witness credentials exclusive and subject to issuer membership', async () => {
  const { env, identity } = await world()
  await expect(control(env, identity, { ...request, permissions: ['read', 'witness'] })).rejects.toThrow(
    'invalid_scope',
  )
  await expect(control(env, identity, { ...request, permissions: ['work', 'witness'] })).rejects.toThrow(
    'invalid_scope',
  )
  const result = await control(env, identity, { ...request, permissions: ['witness'] })
  if (!('secret' in result && result.secret)) throw Error('Expected one-time grant')
  const a = await resolveToken(env, result.secret)
  expect(a.permissions).toEqual(['witness'])
  expect(a.sponsor).toBe(identity.actor.actor)
  await control(env, identity, { action: 'revoke', id: result.grant!.id })
  await expect(resolveToken(env, result.secret)).rejects.toThrow('reauthorize')
})

it('grants permission to stage proposals separately from execution and witness access', async () => {
  const { env, identity } = await world()
  const issue = { ...request, permissions: ['read', 'propose'] as ('read' | 'propose')[] }
  const result = await control(env, identity, issue)
  if (!('secret' in result && result.secret)) throw Error('Expected one-time grant')
  const a = await resolveToken(env, result.secret)
  expect(a.permissions).toEqual(['read', 'propose'])
  expect(a.sponsor).toBe(identity.actor.actor)
  await expect(control(env, identity, { ...request, permissions: ['propose', 'witness'] })).rejects.toThrow(
    'invalid_scope',
  )
  await control(env, identity, { action: 'revoke', id: result.grant!.id })
  await expect(resolveToken(env, result.secret)).rejects.toThrow('reauthorize')
})

it('paginates only the selected project and connection for a manager, then rechecks the exact runner', async () => {
  const { env, identity } = await world()
  const now = Date.now()
  const query = { action: 'runners' as const, connection: 'direct' as const, project: request.project }
  const ids = []
  for (let i = 0; i < 57; i++) {
    const grant = await control(env, identity, { ...request, key: 'fleet-issue-' + i }, now)
    ids.unshift(grant.grant!.id)
  }
  await control(env, identity, { ...request, key: 'other-project', project: 'prj_' + 'b'.repeat(32) }, now)
  await control(env, identity, { ...request, key: 'witness-only', permissions: ['witness'] }, now)
  await control(env, identity, { ...request, key: 'user-only', subject: 'user:' + identity.user }, now)
  const first = await control(env, identity, query, now)
  const next = (first as { next: number }).next
  expect(next).toBeGreaterThan(0)
  const tail = await control(env, identity, { ...query, before: next }, now)
  expect([...(first.items || []), ...(tail.items || [])].map((x: any) => x.id)).toEqual(ids)
  expect(tail.items).toHaveLength(7)
  expect(JSON.stringify(first)).not.toContain(identity.user)
  await expect(
    control(env, { ...identity, actor: { ...identity.actor, role: 'member' } }, query),
  ).rejects.toThrow('manager_required')
  expect((await control(env, identity, { ...query, connection: 'user' })).items).toHaveLength(1)
  expect((await control(env, identity, { ...query, connection: 'agent' })).items).toHaveLength(0)
  await expect(control(env, identity, { ...query, id: ids[0] }, now + 86400000)).rejects.toThrow(
    'grant_not_found',
  )
  await control(env, identity, { action: 'revoke', id: ids[0] })
  await expect(control(env, identity, { ...query, id: ids[0] })).rejects.toThrow('grant_not_found')
  await expect(control(env, identity, { ...query, id: ids[1], before: next })).rejects.toThrow(
    'invalid_grant',
  )
}, 20000)
