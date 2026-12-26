import { decodeJwt } from 'jose'
import { confirmId, exchange } from './accounts.js'
import { allow, audience, callback, hash, issuer, random, scopes, type Env } from './shared.js'

const endpoint = issuer + '/mcp'
export interface PendingSpaces {
  client: string
  state: string
  verifier: string
  nonce: string
  write: boolean
  until: number
}
export interface Link {
  token: string
  expires: number
  write: boolean
  user: string
  org: string
}
export type SpaceInput = {
  action: 'status' | 'authorize' | 'disconnect' | 'spaces' | 'search' | 'read' | 'recent' | 'checkpoint'
  write?: boolean
  args?: Record<string, unknown>
}
type BoundUser = { workspace: string; user: string; until: number }
const routes = {
  spaces: 'poggle_spaces',
  search: 'poggle_search',
  read: 'poggle_read',
  recent: 'poggle_recent',
  checkpoint: 'poggle_checkpoint',
}
// Separate PKCE client, no refresh token, and no shared project permissions.
// The normal workspace credential is never offered to the personal reader.
export async function spacesRequest(client: string, workspace: string, write: boolean) {
  const pending: PendingSpaces = {
    client,
    write,
    nonce: random(),
    verifier: random(),
    state: 'spaces.' + random(),
    until: Date.now() + 600000,
  }
  const target = new URL(issuer + '/oauth2/authorize')
  target.search = new URLSearchParams({
    client_id: client,
    redirect_uri: callback,
    resource: endpoint,
    response_type: 'code',
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: await hash(pending.verifier),
    code_challenge_method: 'S256',
    org_hint: workspace,
    scope: 'openid poggle:read' + (write ? ' poggle:checkpoint' : ''),
  }).toString()
  return { pending, target: target.href }
}
async function request(env: Env, token: string, method: string, params?: Record<string, unknown>) {
  const id = random()
  const response = await env.ACCOUNTS.fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }),
  })
  allow(response.status !== 401, 403, 'library_reconnect')
  allow(response.status !== 403 && response.status !== 404, 403, 'library_unavailable')
  allow(response.ok, 503, 'library_offline')
  const msg = await response.json<{
    id: string
    jsonrpc: string
    error?: unknown
    result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }
  }>()
  allow(msg.jsonrpc === '2.0' && msg.id === id && !msg.error && msg.result, 400, 'library_input')
  return msg.result
}
export async function connectSpaces(env: Env, p: PendingSpaces, identity: BoundUser, code: string) {
  allow(code && code.length <= 2048 && p.until > Date.now(), 403, 'library_reconnect')
  const pair = await exchange(env, p.client, {
    grant_type: 'authorization_code',
    code_verifier: p.verifier,
    code,
    resource: endpoint,
    redirect_uri: callback,
  })
  await confirmId(pair, env, p.client, p.nonce, identity.user)
  // Accounts checks signature, current owner status, verified Personal org and
  // consent on every MCP request including this handshake.
  const list = await request(env, pair.access_token, 'tools/list')
  const claims = decodeJwt(pair.access_token)
  const org = claims.org as { id?: string; role?: string }
  const targets = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  const permissions = scopes(claims.scope)
  const expires = Math.min((claims.exp || 0) * 1000, identity.until)
  allow(
    claims.iss === issuer &&
      claims.sub === identity.user &&
      claims.client_id === p.client &&
      org?.id === identity.workspace &&
      org.role === 'owner' &&
      !claims.act &&
      !claims.agent &&
      expires > Date.now() &&
      targets.includes(audience) &&
      targets.every((x) => x === audience || x === issuer + '/oauth2/userinfo') &&
      permissions.has('poggle:read') &&
      list.tools?.some((t) => t.name === 'poggle_read'),
    403,
    'library_unavailable',
  )
  allow(
    !p.write ||
      (permissions.has('poggle:checkpoint') && list.tools?.some((t) => t.name === 'poggle_checkpoint')),
    403,
    'library_unavailable',
  )
  return {
    user: identity.user,
    org: identity.workspace,
    token: pair.access_token,
    expires,
    write: p.write,
  } satisfies Link
}
export async function callSpaces(env: Env, link: Link, a: SpaceInput) {
  allow(link.expires > Date.now(), 403, 'library_reconnect')
  allow(typeof a.action === 'string' && Object.hasOwn(routes, a.action), 400, 'library_input')
  const key = a.action as keyof typeof routes
  const input = a.args || {}
  allow(typeof input === 'object' && !Array.isArray(input), 400, 'library_input')
  if (key === 'checkpoint') {
    allow(link.write, 403, 'library_read_only')
    allow(
      typeof input.key === 'string' &&
        /^[A-Za-z0-9_:.]{8,100}$/.test(input.key) &&
        typeof input.page === 'string' &&
        typeof input.title === 'string' &&
        input.title.trim().length > 0 &&
        input.title.length <= 150 &&
        typeof input.body === 'string' &&
        input.body.trim().length > 0 &&
        input.body.length <= 6000,
      400,
      'library_input',
    )
  }
  const result = await request(env, link.token, 'tools/call', { name: routes[key], arguments: input })
  allow(
    !result.isError,
    key === 'checkpoint' ? 409 : 404,
    key === 'checkpoint' ? 'checkpoint_conflict' : 'page_unavailable',
  )
  const text = result.content?.[0]?.text
  allow(typeof text === 'string' && text.length <= 800000, 503, 'library_offline')
  return JSON.parse(text) as unknown
}
