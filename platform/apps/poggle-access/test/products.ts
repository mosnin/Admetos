// Exercise the released host through real Accounts, consent-scoped exchange,
// gateway and Govern. Only the external business records are synthetic.
import { expect } from 'vitest'
import { createLocalJWKSet, type JSONWebKeySet } from 'jose'
import { verifyAgentToken } from '@admetos/sdk'
import { appAudience, manifest, register, ISSUER, type Env } from '../../accounts/test/helpers.js'
import { installFirstPartyApp } from '../../accounts/src/clients.js'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'

type Route = { app: string; name: string; args: object; data: object; schema: object }
export async function productFixtures(auth: Env, team: { id: string; slug: string }, project: string) {
  const path = pathToFileURL(resolve(project, 'test/product-fixtures.mjs')).href
  const { fixtures, checks, privateText } = await import(/* @vite-ignore */ path)
  const profiles = process.env.POGGLE_PRODUCT_CONTRACTS
    ? (Object.values(
        JSON.parse(readFileSync(resolve(project, 'generated/contracts/product-tools.json'), 'utf8')),
      ) as { name: string; inputSchema: object }[])
    : []
  // Register an app once even if a host reads several of its record kinds.
  const sites = new Map<string, Route[]>()
  const routes = Object.values(fixtures) as Route[]
  for (const app of new Set(routes.map((x) => x.app))) {
    const url = 'https://' + app + '.example.com/mcp'
    const group = routes.filter((x) => x.app === app)
    const base = manifest({
      id: app,
      firstParty: true,
      scopes: ['openid', 'org:read', 'context:read'],
      agentScopes: ['context:read'],
    })
    await register(auth, {
      ...(base as object),
      mcp: { url, tools: group.map(({ name }) => ({ name, effect: 'read', output: 'untrusted' })) },
    })
    await installFirstPartyApp(
      auth.auth,
      auth.config,
      { org: team.slug, appId: app },
      { headers: auth.operator },
    )
    sites.set(
      url,
      group.map((item) => {
        const published = profiles.find((x) => x.name === item.name)
        if (process.env.POGGLE_PRODUCT_CONTRACTS) expect(published?.inputSchema).toBeDefined()
        return { ...item, schema: published?.inputSchema ?? item.schema }
      }),
    )
  }
  const jwks = createLocalJWKSet(
    (await (await auth.app.request(ISSUER + '/.well-known/jwks.json')).json()) as JSONWebKeySet,
  )
  const called: string[] = []
  const send = async (req: Request) => {
    const site = sites.get(req.url)
    if (!site) throw Error('Unknown test app')
    const { app } = site[0]!
    const access = await verifyAgentToken(req.headers.get('authorization')!.slice(7), {
      issuer: ISSUER,
      audience: appAudience(app),
      jwks,
    })
    expect(access.org.id).toBe(team.id)
    expect(access.scope.split(' ')).toEqual(['context:read'])
    const { method, id, params } = await req.json<{
      method: string
      id: number | string
      params: { name: string; arguments: object }
    }>()
    const answer = (result: object) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize')
      return answer({
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: app, version: '1.0.0' },
      })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list')
      return answer({
        tools: site.map(({ name, schema }) => ({
          name,
          inputSchema: schema,
          annotations: { readOnlyHint: true },
          _meta: { 'com.admetos/scopes': ['context:read'] },
        })),
      })
    expect(method).toBe('tools/call')
    const matched = site.find((s) => s.name === params.name)
    if (!matched) throw Error('Unexpected product tool')
    const { name, args, data } = matched
    expect(params.name).toBe(name)
    expect(params.arguments).toEqual(args)
    called.push(app + '.' + name)
    return answer({
      content: [{ type: 'text', text: JSON.stringify(data) }],
      ...(app === 'scalar' ? {} : { structuredContent: data }),
    })
  }
  return { checks, called, tools: routes.map((r) => r.app + '.' + r.name), privateText, send }
}
