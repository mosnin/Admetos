import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from 'jose'
import {
  allow,
  audience,
  callback,
  issuer,
  scope,
  scopes,
  authorizeError,
  type Env,
  type Actor,
  validId,
  capabilities,
} from './shared.js'
export interface Member {
  id: string
  slug: string
  name: string
  personal: number
  role: string
  member: string
  username: string
  version: number
}
export function role(m: Member) {
  const names = m.role.split(',').map((x) => x.trim())
  return names.includes('owner') ? 'owner' : names.includes('admin') ? 'admin' : 'member'
}
// Keep this directory projection inside Admetos. No passwords, addresses,
// provider data, or raw org metadata can be read by a product.
const membership = `SELECT o.id, o.slug, o.name, CASE WHEN json_valid(o.metadata) THEN json_extract(o.metadata,'$.personal')=1 ELSE 0 END personal,
  m.role,m.id member,u.name username,coalesce(v.version,0) version
  FROM member m JOIN organization o ON o.id=m.organizationId JOIN "user" u ON u.id=m.userId
  LEFT JOIN membershipVersion v ON v.organizationId=m.organizationId AND v.userId=m.userId
  WHERE u.emailVerified=1 AND m.userId=?`
export async function member(env: Env, user: string, org: string) {
  const current = await env.DIRECTORY.prepare(membership + ' AND o.id=?')
    .bind(user, org)
    .first<Member>()
  allow(current)
  return current
}
export async function workspaces(env: Env, user: string) {
  const data = await env.DIRECTORY.prepare(
    membership + ' ORDER BY personal DESC,lower(o.name),o.id LIMIT 1001',
  )
    .bind(user)
    .all<Member>()
  return data.results.map((m) => ({
    id: m.id,
    name: m.name,
    role: role(m),
    personal: !!m.personal,
    slug: m.slug,
  }))
}

export async function registerClient(env: Env) {
  const stored = await env.CONTROL.prepare(
    "SELECT client_id FROM oauth_registration WHERE slot='poggle'",
  ).first<string>('client_id')
  if (stored) return stored
  const client = await requestClient(env, 'Poggle Workspace')
  await env.CONTROL.prepare("INSERT INTO oauth_registration VALUES('poggle',?,?)")
    .bind(client, Date.now())
    .run()
  return client
}
export async function requestClient(env: Env, name: 'Poggle Workspace' | 'Poggle Personal Spaces') {
  // Public PKCE clients have one fixed redirect URI. This request
  // goes to Accounts directly through the private service binding.
  const r = await env.ACCOUNTS.fetch(issuer + '/oauth2/register', {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
      response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'],
    }),
  })
  allow(r.ok, 503, 'registration_unavailable')
  const data = await r.json<{
    client_id: string
    redirect_uris: string[]
    token_endpoint_auth_method: string
  }>()
  allow(
    data.client_id &&
      data.token_endpoint_auth_method === 'none' &&
      data.redirect_uris?.length === 1 &&
      data.redirect_uris[0] === callback,
    503,
    'registration_invalid',
  )
  return data.client_id
}
export function loginURL(
  client: string,
  state: string,
  nonce: string,
  challenge: string,
  workspace?: string,
) {
  const url = new URL(issuer + '/oauth2/authorize')
  url.search = new URLSearchParams({
    client_id: client,
    response_type: 'code',
    redirect_uri: callback,
    resource: audience,
    scope,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    ...(workspace ? { org_hint: workspace } : {}),
  }).toString()
  return url.href
}

export interface Tokens {
  access_token: string
  refresh_token?: string
  id_token?: string
  expires_in: number
}
export async function exchange(env: Env, client: string, params: Record<string, string>) {
  const response = await env.ACCOUNTS.fetch(issuer + '/oauth2/token', {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: client, resource: audience, ...params }).toString(),
  })
  authorizeError(response)
  const pair = await response.json<Tokens>()
  allow(typeof pair.access_token === 'string' && pair.access_token.length < 16384)
  return pair
}

export async function keys(env: Env) {
  const response = await env.ACCOUNTS.fetch(issuer + '/.well-known/jwks.json', { redirect: 'error' })
  authorizeError(response)
  return createLocalJWKSet(await response.json<JSONWebKeySet>())
}
export async function confirmId(pair: Tokens, env: Env, client: string, nonce: string, sub: string) {
  allow(pair.id_token)
  const verified = await jwtVerify(pair.id_token, await keys(env), {
    issuer,
    audience: client,
    algorithms: ['ES256'],
    requiredClaims: ['iat', 'exp', 'sub', 'nonce'],
  }).catch(() => null)
  allow(verified && verified.payload.nonce === nonce && verified.payload.sub === sub)
}

export interface BrowserIdentity {
  actor: Actor
  user: string
  member: Member
}
export async function browserIdentity(
  env: Env,
  token: string,
  client: string,
  expected?: string,
): Promise<BrowserIdentity> {
  // /mcp/apps verifies the signature, issuer, token type, gateway audience,
  // current consent, enabled client and live membership, for every request.
  const check = await env.ACCOUNTS.fetch(issuer + '/mcp/apps', {
    headers: { authorization: 'Bearer ' + token },
    redirect: 'error',
  })
  authorizeError(check)
  const info = await check.json<{
    org?: { id?: string }
    apps?: Array<{
      id: string
      mcp: string
      scopes?: string[]
      tools?: Array<{ name: string; effect: string }>
    }>
  }>()
  const claims = decodeJwt(token)
  const org = claims.org as { id?: string; membershipVersion?: number; role?: string }
  const granted = scopes(claims.scope)
  const expires = (claims.exp ?? 0) * 1000
  // Better Auth adds its userinfo endpoint for openid requests. Allow only
  // that companion audience, never an arbitrary second resource server.
  const targets = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  allow(
    claims.iss === issuer &&
      targets.includes(audience) &&
      targets.every((a) => a === audience || a === issuer + '/oauth2/userinfo'),
  )
  allow(
    claims.client_id === client &&
      validId(claims.sub) &&
      !claims.agent &&
      !claims.act &&
      expires > Date.now(),
  )
  allow(
    ['context:read', 'context:write', 'org:read'].every((x) => granted.has(x)),
    403,
    'consent_required',
  )
  allow(
    org &&
      validId(org.id) &&
      org.id === info.org?.id &&
      org.role &&
      ['admin', 'member', 'owner'].includes(org.role),
  )
  allow(!expected || expected === org.id, 403, 'workspace_mismatch')
  const account = await member(env, claims.sub, org.id)
  if (org.membershipVersion != null) allow(org.membershipVersion === account.version)
  // Reuse Accounts' live consent ∩ installation and pinned declarations. Never
  // disclose other installed apps or use this summary to authorize a call.
  const app = Array.isArray(info.apps) ? info.apps.find((a) => a.id === 'poggle') : undefined
  const registeredEndpoint = app?.mcp === 'https://poggle.admetos.si/api/mcp'
  const eligible = registeredEndpoint && Array.isArray(app?.scopes)
  const gateway = {
    slug: account.slug,
    listed: !!app,
    registeredEndpoint,
    read: !!(eligible && app?.scopes?.includes('context:read')),
    write: !!(eligible && app?.scopes?.includes('context:write')),
    pinned:
      registeredEndpoint && Array.isArray(app?.tools)
        ? app.tools
            .filter((t) => /^[a-z_]{1,48}$/.test(t.name) && ['read', 'write'].includes(t.effect))
            .slice(0, 100)
            .map((t) => t.name)
        : [],
  }
  return {
    user: claims.sub,
    member: account,
    actor: {
      org: account.id,
      workspace: account.name,
      actor: 'user:' + claims.sub,
      name: account.username || 'Member',
      kind: 'person',
      grantVersion: account.version,
      permissions: [...capabilities],
      gateway,
      browser: true,
      role: role(account),
      personal: !!account.personal,
      expires,
    },
  }
}
