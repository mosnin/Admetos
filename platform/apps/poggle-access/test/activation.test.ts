import { it, expect, vi } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { AppManifest, toolsDigest } from '@admetos/contracts'
import { manifest } from '../../accounts/test/helpers.js'
import { activation, gatewayDiscovery, type Probe } from '../src/activation.js'
import type { BrowserIdentity } from '../src/accounts.js'
import { issuer, callback, type Env } from '../src/shared.js'
import { d1 } from './d1.js'

it('limits a gateway check to public metadata on the selected team, without following redirects or sending credentials', async () => {
  const published = {
    resource: issuer + '/mcp/acme',
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: ['context:read', 'context:write'],
  }
  const request = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe(issuer + '/.well-known/oauth-protected-resource/mcp/acme')
    expect(init?.headers).toEqual({ accept: 'application/json' })
    expect(init?.redirect).toBe('manual')
    expect(init?.signal).toBeTruthy()
    return Response.json(published)
  })
  for (const slug of [
    'apps',
    'outside/path',
    'unknown?value',
    'https://example.invalid',
    '',
    'a',
    'A-b',
    'org_1',
  ])
    expect(await gatewayDiscovery(slug, request as unknown as typeof fetch)).toBe('unsupported')
  expect(request).not.toHaveBeenCalled()
  expect(await gatewayDiscovery('acme', request as unknown as typeof fetch)).toBe('confirmed')
  expect(request).toHaveBeenCalledTimes(1)
  for (const change of [
    { resource: issuer + '/mcp/other' },
    { authorization_servers: [issuer, issuer + '/other'] },
    { bearer_methods_supported: ['body'] },
    { scopes_supported: ['context:read'] },
    { extra: 'x'.repeat(16500) },
  ]) {
    expect(await gatewayDiscovery('acme', async () => Response.json({ ...published, ...change }))).toBe(
      'mismatch',
    )
  }
  expect(await gatewayDiscovery('acme', async () => new Response('', { status: 404 }))).toBe('unpublished')
  expect(await gatewayDiscovery('acme', async () => Response.redirect(issuer))).toBe('unavailable')
  expect(await gatewayDiscovery('acme', async () => new Response(JSON.stringify(published)))).toBe(
    'unavailable',
  )
  expect(
    await gatewayDiscovery('acme', async () => {
      throw Error('no response')
    }),
  ).toBe('unavailable')
})

it('distinguishes registration, installation, current catalog, permissions and issuance, and never substitutes a different workspace', async () => {
  const db = new Database(':memory:')
  const homepage = 'https://poggle.admetos.si'
  const scopes = ['openid', 'org:read', 'context:read', 'context:write', 'events:read', 'events:publish']
  const agentScopes = ['context:read', 'context:write']
  const expected = AppManifest.parse({
    ...(manifest({ id: 'poggle', firstParty: true }) as object),
    homepage,
    auth: {
      redirectUris: [callback],
      postLogoutRedirectUris: [homepage + '/'],
      scopes,
      agents: { scopes: agentScopes },
    },
    mcp: {
      url: homepage + '/api/mcp',
      tools: [
        { name: 'view', effect: 'read' },
        { name: 'claim', effect: 'write' },
      ],
    },
  })
  const target = 'org_acme'
  const project = 'prj_' + '4'.repeat(32)
  const id: BrowserIdentity = {
    user: 'operator',
    member: {
      id: target,
      slug: 'acme',
      role: 'admin',
      name: 'Acme',
      username: 'Operator',
      version: 7,
      member: 'mem_first',
      personal: 0,
    },
    actor: {
      actor: 'user:operator',
      org: target,
      role: 'admin',
      browser: true,
      kind: 'person',
      workspace: 'Acme',
      personal: false,
      name: 'Operator',
      grantVersion: 7,
      expires: Date.now() + 30000,
      permissions: ['read'],
      gateway: {
        listed: true,
        read: true,
        write: true,
        pinned: ['claim', 'view'],
        registeredEndpoint: true,
        slug: 'acme',
      },
    },
  }
  const token = vi.fn(async () => new Response('', { status: 403 }))
  const events = vi.fn(async () => new Response('', { status: 500 }))
  const env = {
    DIRECTORY: d1(db),
    CONTROL: d1(db),
    ACCOUNTS: { fetch: token },
    EVENTS: { fetch: events },
    POGGLE_CLIENT_ID: 'service-test',
    POGGLE_CLIENT_SECRET: 'fixture',
  } as unknown as Env
  const probe = (mode: Probe = null) => activation(env, id, target, expected, project, mode)
  const check = (
    value: BrowserIdentity,
    org = target,
    release: unknown = expected,
    scope: string | null = project,
  ) => activation(env, value, org, release, scope, null)
  try {
    db.exec(readFileSync(new URL('../migrations/0001_access.sql', import.meta.url), 'utf8'))
    db.exec(readFileSync(new URL('../migrations/0002_grant_reads.sql', import.meta.url), 'utf8'))
    db.exec(
      'CREATE TABLE oauthClient(softwareId,applicationType,clientId,disabled,uri,scopes,redirectUris,postLogoutRedirectUris,metadata);CREATE TABLE appInstallation(organizationId,appId,status,scopes,tools)',
    )
    await expect(check({ ...id, actor: { ...id.actor, role: 'member' } })).rejects.toThrow(
      'manager_required',
    )
    await expect(check({ ...id, actor: { ...id.actor, browser: false } })).rejects.toThrow(
      'manager_required',
    )
    await expect(check(id, 'org_other')).rejects.toThrow('workspace_changed')
    await expect(check(id, target, expected, 'wrong')).rejects.toThrow('invalid_project')
    await expect(check(id, target, {})).rejects.toThrow('manifest_invalid')
    await expect(check(id, target, { ...expected, homepage: 'https://example.invalid' })).rejects.toThrow(
      'manifest_invalid',
    )
    const insert = db.prepare('INSERT INTO appInstallation VALUES (?,?,?,?,?)')
    const declarations = expected.mcp!.tools
    insert.run('org_other', 'poggle', 'active', JSON.stringify(scopes), JSON.stringify(declarations))
    insert.run('org_other', 'govern', 'active', '["agents:act"]', '[]')
    expect(await probe('graph')).toMatchObject({
      registration: 'missing',
      installation: 'missing',
      govern: false,
      tools: { pending: 0 },
      services: { read: 'blocked' },
    })
    const metadata = {
      admetos: {
        appId: 'poggle',
        firstParty: true,
        agentScopes,
        mcpUrl: expected.mcp!.url,
        mcpTools: declarations,
        objects: expected.objects,
      },
    }
    db.prepare('INSERT INTO oauthClient VALUES (?,?,?,?,?,?,?,?,?)').run(
      'poggle',
      'web',
      'service-test',
      1,
      homepage,
      JSON.stringify([...scopes].reverse()),
      JSON.stringify([callback]),
      JSON.stringify([homepage + '/']),
      JSON.stringify(metadata),
    )
    expect((await probe()).registration).toBe('disabled')
    db.exec('UPDATE oauthClient SET disabled=0')
    const fresh = await check(id, target, expected, null)
    expect(fresh.counts).toBeNull()
    expect(fresh.tools.digest).toBe(await toolsDigest(declarations))
    expect(fresh.registration).toBe('current')
    insert.run(
      target,
      'poggle',
      'active',
      '["context:read","events:publish"]',
      JSON.stringify(declarations.slice(0, 1)),
    )
    insert.run(target, 'govern', 'active', '["agents:read"]', '[]')
    expect(await probe('graph')).toMatchObject({
      installation: 'active',
      services: { read: 'blocked', publish: 'unchecked' },
      govern: false,
      scopes: { read: true, write: false },
      tools: { pending: 1, aligned: ['view'] },
    })
    expect(token).not.toHaveBeenCalled()
    expect((await probe('publish')).services.publish).toBe('denied')
    expect(token).toHaveBeenCalledTimes(1)
    token.mockResolvedValueOnce(new Response('', { status: 429 }))
    expect((await probe('publish')).services.publish).toBe('unavailable')
    expect(events).not.toHaveBeenCalled()
    db.prepare("UPDATE appInstallation SET scopes=?,tools=? WHERE appId='poggle' AND organizationId=?").run(
      JSON.stringify(scopes),
      JSON.stringify(declarations),
      target,
    )
    db.prepare("UPDATE appInstallation SET scopes=? WHERE appId='govern' AND organizationId=?").run(
      '["agents:act"]',
      target,
    )
    expect(await probe()).toMatchObject({ govern: true, tools: { pending: 0, aligned: ['view', 'claim'] } })
    const grant = db.prepare(
      "INSERT INTO project_grants(id,org,project,name,issuer,member,membership_version,token_hash,subject,permissions,created,expires,operation) VALUES(?,?,?,'Name','operator','mem_first',?, ?,?,?,0,?,?)",
    )
    for (const [key, who, permissions, org, which] of [
      ['one', null, ['read', 'work'], target, project],
      ['two', null, ['read'], target, project],
      ['three', 'user:operator', ['read', 'work'], target, project],
      ['four', 'user:member', ['read', 'work'], target, project],
      ['five', 'agent:runner', ['read', 'work'], target, project],
      ['six', 'agent:reader', ['read'], target, project],
      ['seven', null, ['witness'], target, project],
      ['other', null, ['read', 'work'], 'org_other', project],
      ['else', null, ['read', 'work'], target, 'another'],
    ] as const)
      grant.run(
        key,
        org,
        which,
        7,
        who ? null : key,
        who,
        JSON.stringify(permissions),
        Date.now() + 60000,
        key,
      )
    expect((await probe()).counts).toEqual({ direct: 1, user: 1, agent: 1, witness: 1 })
    db.exec(
      "UPDATE project_grants SET membership_version=8 WHERE id='three';UPDATE project_grants SET revoked=1,revoked_by='operator' WHERE id='one';UPDATE project_grants SET expires=1 WHERE id='five'",
    )
    expect((await probe()).counts).toEqual({ direct: 0, user: 0, agent: 0, witness: 1 })
    db.exec("UPDATE oauthClient SET clientId='other'")
    expect(await probe('graph')).toMatchObject({ services: { credentials: 'mismatch', read: 'blocked' } })
    db.prepare('UPDATE oauthClient SET metadata=?').run(
      JSON.stringify({ admetos: { ...metadata.admetos, mcpTools: declarations.slice(0, 1) } }),
    )
    expect(await probe()).toMatchObject({
      registration: 'changed',
      tools: { changes: 1, aligned: ['view'] },
      checks: { declarations: false },
    })
    db.exec("UPDATE oauthClient SET metadata='invalid';UPDATE appInstallation SET status='inactive'")
    expect(await probe('graph')).toMatchObject({
      registration: 'invalid',
      installation: 'inactive',
      govern: false,
      services: { read: 'blocked' },
      tools: { aligned: [] },
    })
    expect(token).toHaveBeenCalledTimes(2)
  } finally {
    db.close()
  }
})
