import { productFixtures } from './products.js'
import { httpGraph } from '../../mcp/src/graph.js'
import { localBus } from './events.js'
import { dispatch as apex } from '../../edge/src/apex.js'
import Database from 'better-sqlite3'
import { createLocalJWKSet, type JSONWebKeySet } from 'jose'
import { AGENT_TOKEN_GRANT, EventObjectData, MCP_AUDIENCE } from '@admetos/contracts'
import { register, manifest, tokenRequest, operatorBrowser, textById } from '../../accounts/test/helpers.js'
import { installFirstPartyApp } from '../../accounts/src/clients.js'
import { createGateway, gatewayTokenVerifier } from '../../mcp/src/gateway.js'
import { httpAccounts } from '../../mcp/src/accounts.js'
import { memoryApprovals } from '../../mcp/src/govern.js'
import { memoryWaitpoints } from '../../mcp/src/waitpoint.js'
import { memoryPolicy } from '../../mcp/src/policy.js'
import { d1 } from './d1.js'
import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { org, setup, follow, consent, cheapPasswordHasher } from '../../accounts/test/helpers.js'
vi.mock('@admetos/contracts', async (original) => ({
  ...(await original<typeof import('@admetos/contracts')>()),
  ADMETOS_ISSUER: 'https://admetos.si',
}))

// Opt in with the checked-out Poggle worker and this package's dry-run
// bundle. All requests stay inside workerd or the real local Accounts app.
const project = process.env.POGGLE_RUNTIME
it.skipIf(!project)(
  'signs in via Accounts and performs a full workspace action over both Workers and D1',
  async () => {
    const personalDB = new Database(':memory:')
    personalDB.exec(
      readFileSync(new URL('../../accounts/scripts/poggle-library.sql', import.meta.url), 'utf-8'),
    )
    const operatorReview = process.env.POGGLE_OPERATOR_E2E === '1'
    let fetchPoggle: (target: string) => Promise<Response> = async () => new Response(null, { status: 503 })
    let throughWorker: (viewer: string, org: string, minutes: number) => Promise<unknown> = async () => null
    const auth = await setup({
      poggleMeters: { overview: (viewer, org, minutes) => throughWorker(viewer, org, minutes) },
      ...(operatorReview
        ? {
            manifestFetcher: {
              resolve: async (host: string) => (host === 'poggle.admetos.si' ? ['93.184.216.34'] : []),
              fetch: (async (url: RequestInfo | URL, init?: RequestInit) => {
                expect(init?.redirect).toBe('manual')
                return fetchPoggle(String(url))
              }) as typeof fetch,
            },
          }
        : {}),
      passwordHasher: cheapPasswordHasher,
      library: d1(personalDB),
      mcpOrigin: 'https://admetos.si/mcp',
      poggle: async () => null,
    })
    const team = await org(auth, 'orion')
    auth.config.PLATFORM_OWNER_IDS = team.owner.id
    const home = auth.sqlite
      .prepare('SELECT organizationId id FROM member WHERE userId=? AND organizationId<>?')
      .get(team.owner.id, team.id) as { id: string }
    personalDB.prepare('INSERT INTO poggle_library VALUES(?,?,?)').run(home.id, team.owner.id, 'r1')
    const put = personalDB.prepare('INSERT INTO poggle_pages VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    for (const id of ['start', 'source'])
      put.run(
        home.id,
        team.owner.id,
        'r1',
        id,
        'Poggle',
        id,
        'PRIVATE SOURCE ' + id,
        3,
        '2026-12-26',
        null,
        '',
      )
    const path = pathToFileURL(resolve(project!, 'test/runtime.mjs')).href
    const { runtime, http, origin } = await import(/* @vite-ignore */ path)
    const root = process.cwd()
    const discovery = await runtime({ artifact: resolve(project!, 'dist/index.js') })
    const manifestUrl = origin + '/.well-known/admetos-app.json'
    const wire = await discovery.dispatchFetch(manifestUrl)
    const pin = wire.headers.get('x-poggle-manifest-sha256')
    const exposed = await wire.json()
    const machine = await (async () => {
      try {
        if (!operatorReview) return await register(auth, exposed)
        expect(pin).toMatch(/^[0-9a-f]{64}$/)
        let reads = 0
        fetchPoggle = async (target) => {
          expect(target).toBe('https://poggle.admetos.si/.well-known/admetos-app.json')
          const r = await discovery.dispatchFetch(manifestUrl)
          expect(r.status).toBe(200)
          expect(r.headers.get('x-poggle-manifest-sha256')).toBe(pin)
          reads++
          return new Response(await r.text(), { headers: { 'content-type': 'application/json' } })
        }
        const op = await operatorBrowser(auth)
        const start = await op.fetch('/operator/apps?product=poggle&pin=' + pin)
        expect(start.status).toBe(200)
        expect(textById(await start.text(), 'manifest-fingerprint')).toBe(pin)
        expect(reads).toBe(0)
        const reviewed = await op.post('/operator/apps/review', { guided: 'poggle', pin: pin! })
        expect(reviewed.status).toBe(200)
        const fields = Object.fromEntries(
          Array.from(
            (await reviewed.text()).matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g),
            (m) => [m[1]!, m[2]!],
          ),
        )
        expect(fields.pin).toBe(pin)
        const done = await op.post('/operator/apps', { ...fields, confirmed: 'yes' })
        expect(done.status).toBe(200)
        expect(done.headers.get('cache-control')).toContain('no-store')
        expect(reads).toBe(2)
        const page = await done.text()
        const clientId = textById(page, 'client-id')
        const clientSecret = textById(page, 'client-secret')
        if (!clientId || !clientSecret)
          throw new Error('Fresh registration did not issue service credentials')
        expect(auth.sqlite.prepare('SELECT count(*) n FROM appInstallation').get()).toEqual({ n: 0 })
        return { clientId, clientSecret }
      } finally {
        await discovery.dispose()
      }
    })()
    const bus = await localBus(auth)
    const fixture = async (req: Request) => {
      const headers = new Headers(req.headers)
      headers.set('cf-connecting-ip', '203.0.113.42')
      const body = req.method === 'POST' ? await req.text() : undefined
      const r = await auth.app.request(req.url, { headers, method: req.method, body })
      return new Response(await r.arrayBuffer(), { headers: r.headers, status: r.status })
    }
    let discoveryRequest: (req: Request) => Promise<Response> = async () =>
      new Response(null, { status: 404 })
    let attempts = 0
    const access = {
      outboundService: async (req: Request) => {
        attempts++
        expect(req.headers.get('authorization')).toBeNull()
        expect(req.headers.get('cookie')).toBeNull()
        expect(req.method).toBe('GET')
        expect(req.url).toBe('https://admetos.si/.well-known/oauth-protected-resource/mcp/' + team.slug)
        return discoveryRequest(req)
      },
      script: readFileSync(resolve(root, 'dist/index.js'), 'utf-8'),
      bindings: { POGGLE_CLIENT_ID: machine.clientId, POGGLE_CLIENT_SECRET: machine.clientSecret! },
      serviceBindings: {
        POGGLE_RECEIPTS: { name: 'poggle-platform', entrypoint: 'PoggleReceipts' },
        ACCOUNTS: fixture,
        EVENTS: async (req: Request) => {
          expect(new URL(req.url).origin).toBe('https://events.admetos.si')
          const r = await bus.app.request(req.url, {
            method: req.method,
            headers: req.headers,
            body: req.method === 'POST' ? await req.text() : undefined,
          })
          return new Response(await r.arrayBuffer(), { status: r.status, headers: r.headers })
        },
      },
      durableObjects: { BROWSERS: { className: 'BrowserSession', useSQLite: true } },
      d1Databases: { CONTROL: 'test-control', DIRECTORY: 'test-dir', METRICS: 'test-metrics' },
    }
    const readingFixture = process.env.POGGLE_READER_E2E
      ? await import(/* @vite-ignore */ pathToFileURL(resolve(project!, 'test/reading-fixture.mjs')).href)
      : null
    const m = await runtime({
      artifact: resolve(project!, 'dist/index.js'),
      access,
      extra: [
        {
          name: 'dashboard',
          compatibilityDate: '2026-12-01',
          modules: true,
          script: `export default {async fetch(r,env){return Response.json(await env.POGGLE_METERS.overview(...await r.json()))}}`,
          serviceBindings: { POGGLE_METERS: { name: 'access', entrypoint: 'PoggleMeters' } },
        },
      ],
      model: readingFixture?.model,
    })
    try {
      const database = async (name: string) => m.getD1Database(name, 'access')
      const provision = async (name: string, file: string) => {
        const db = await database(name)
        const lines = readFileSync(new URL(file, import.meta.url), 'utf8')
          .replace(/--[^\n]*/g, '')
          .trim()
          .split(/;\s*(?=CREATE |$)/)
        for (const stmt of lines) if (stmt.trim()) await db.prepare(stmt.trim()).run()
      }
      await provision('CONTROL', '../migrations/0001_access.sql')
      await provision('CONTROL', '../migrations/0002_grant_reads.sql')
      await provision('METRICS', '../telemetry/0001_poggle_windows.sql')
      await provision('METRICS', '../telemetry/0002_poggle_receipts.sql')
      const dir = await database('DIRECTORY')
      for (const [table, columns] of [
        ['user', 'id,name,emailVerified'],
        ['member', 'id,userId,organizationId,role'],
        ['organization', 'id,name,slug,metadata'],
        [
          'oauthClient',
          'softwareId,applicationType,disabled,uri,redirectUris,postLogoutRedirectUris,scopes,metadata,clientId',
        ],
        ['membershipVersion', 'organizationId,userId,version'],
      ] as const) {
        await dir.prepare('CREATE TABLE ' + table + '(' + columns + ')').run()
        const rows = auth.sqlite
          .prepare('SELECT ' + columns + ' FROM ' + table)
          .raw()
          .all() as unknown[][]
        for (const row of rows)
          await dir
            .prepare('INSERT INTO ' + table + ' VALUES(' + row.map(() => '?').join() + ')')
            .bind(...row)
            .run()
      }
      await dir.prepare('CREATE TABLE appInstallation(organizationId,appId,scopes,status,tools)').run()
      const open = async (url: string, cookie?: string) =>
        m.dispatchFetch(url, { redirect: 'manual', headers: cookie ? { cookie } : {} })
      const dashboard = await m.getWorker('dashboard')
      const overview = async (user: string = team.owner.id, org: string = team.id, minutes = 60) => {
        const res = await dashboard.fetch('https://test.invalid/overview', {
          method: 'POST',
          body: JSON.stringify([user, org, minutes]),
        })
        expect(res.status).toBe(200)
        return res.json()
      }
      throughWorker = overview
      const healthPage =
        '/dashboard/products/poggle?org=' + encodeURIComponent(team.slug) + '&view=health&minutes=60'
      const health = async () => {
        const response = await team.owner.browser.fetch(healthPage)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toContain('no-store')
        return response.text()
      }
      expect((await team.member.browser.fetch(healthPage)).status).toBe(403)
      expect(await health()).toContain('No receipts in this period')
      expect(await overview(team.member.id)).toBeNull()
      expect(await overview(team.owner.id, 'org_missing')).toBeNull()
      expect(await overview()).toMatchObject({ status: 'empty', unobserved: 60, matched: 0 })
      const readiness = await open(origin + '/api/ready')
      expect(readiness.status).toBe(200)
      expect(await readiness.json()).toMatchObject({ service: 'poggle', status: 'ready' })
      const start = await open(
        origin +
          '/auth/start?workspace=' +
          team.id +
          '&next=' +
          encodeURIComponent(
            operatorReview
              ? '/app/monitor?minutes=360&q=ephemeral'
              : '/app/suite/report?project=project_a&version=2&minutes=360&q=ephemeral',
          ),
      )
      if (start.status !== 303) throw Error(JSON.stringify((await start.json()).error))
      const handle = start.headers.get('set-cookie').split(';')[0]
      const authURL = start.headers.get('location')
      const step = await follow(team.owner.browser, authURL)
      expect(new URL(step.url).pathname).toBe('/consent')
      const callback = await consent(team.owner.browser, step.url)
      const browser = await open(callback, handle)
      expect(browser.headers.get('location')).toBe(
        operatorReview ? '/app/monitor?minutes=360' : '/app/suite/report?project=project_a&version=2',
      )
      const session = browser.headers
        .getSetCookie()
        .find((s: string) => s.startsWith('__Host-poggle-session='))
        .split(';')[0]
      expect(session).not.toBe(handle)
      expect(session).toMatch(/^__Host-poggle-session=pgs_[A-Za-z0-9_-]{43}$/)
      const reused = await open(callback, handle)
      expect(reused.headers.get('location')).toContain('?auth=')
      const api = http(m)
      const headers = {
        origin,
        'x-poggle-client': 'workspace',
        cookie: session,
        'x-poggle-workspace': team.id,
      }
      const command = async (op: string, input = {}) =>
        api.post('/api/v1/command', { op, input, key: crypto.randomUUID() }, null, team.id, headers)
      const current = await command('workspace')
      expect(current.body.data.actor.role).toBe('owner')
      expect(current.body.data.actor.gateway).toMatchObject({ listed: false, pinned: [], write: false })
      const projects = await command('project.create', { name: 'First', goal: 'Test the connection' })
      expect(projects.status).toBe(200)
      const activation = async (probe?: 'graph' | 'publish' | 'discovery') => {
        const r = await api.post(
          '/api/v1/activation',
          { project: projects.body.data.id, probe },
          null,
          team.id,
          headers,
        )
        expect(r.status, JSON.stringify(r.body.error)).toBe(200)
        const report = r.body.data
        for (const privateField of [
          machine.clientId,
          machine.clientSecret!,
          team.owner.id,
          projects.body.data.id,
          team.id,
          session,
          team.owner.email,
        ])
          if (privateField) expect(JSON.stringify(report)).not.toContain(privateField)
        return report
      }
      const before = await activation()
      if (operatorReview) expect(before.manifestPin).toBe(pin)
      expect(before).toMatchObject({
        version: 1,
        registration: 'current',
        installation: 'missing',
        discovery: 'unchecked',
        services: { credentials: 'configured', read: 'blocked', publish: 'blocked', operate: false },
        counts: { direct: 0, user: 0, agent: 0, witness: 0 },
        consent: { listed: false },
        tools: { aligned: [] },
      })
      expect(before.tools.expected).toHaveLength(exposed.mcp.tools.length)
      expect(attempts).toBe(0)
      const monitor = async (query = 'minutes=60') => {
        const response = await m.dispatchFetch(origin + '/api/v1/monitor?' + query, { headers })
        expect(response.status).toBe(200)
        return (await response.json()).data
      }
      expect((await monitor('live=1')).live.active).toBe(0)
      expect((await monitor()).summary.errors).toBe(0)
      if (process.env.POGGLE_METRICS_E2E) {
        const planned = await command('work.plan', {
          project: projects.body.data.id,
          tasks: [
            {
              title: 'Private acceptance activity',
              acceptance: 'Confirm the event',
              skill: 'receipt-check',
            },
          ],
        })
        expect(planned.status).toBe(200)
        const deadline = Date.now() + 85000
        let report
        for (;;) {
          report = await monitor()
          if (
            report.signals?.planned === 1 &&
            report.queue.lastDigest &&
            report.collection?.status === 'matched'
          )
            break
          if (Date.now() > deadline) throw Error('Did not receive a verified v2 acknowledgement')
          await new Promise((resolve) => setTimeout(resolve, 3000))
        }
        expect(report.operations.some((x: { name: string }) => x.name === 'plan')).toBe(true)
        expect(report.collection).toMatchObject({
          schema: 'poggle.collection/1',
          minutes: 60,
          status: 'matched',
          outstanding: 0,
          discrepancies: 0,
        })
        const summary = await overview()
        expect(summary).toMatchObject({
          schema: 'poggle.workspace-meters/1',
          org: team.id,
          status: 'matched',
          values: { signals: { planned: 1 } },
          discrepancies: 0,
          outstanding: 0,
        })
        expect(summary.matched).toBeGreaterThan(0)
        const page = await health()
        expect(page).toContain('Receipts matched')
        expect(page).toContain('Checks passed')
        for (const value of [
          report.queue.lastDigest,
          team.owner.email,
          'Private acceptance activity',
          team.owner.id,
          'receiptList',
        ])
          expect(page).not.toContain(value)
        for (const excluded of [
          team.owner.id,
          'Private acceptance activity',
          report.queue.lastDigest,
          'receiptList',
          'operations',
          'payload',
          'lastDigest',
        ])
          expect(JSON.stringify(summary)).not.toContain(excluded)
        expect(await overview(team.owner.id, home.id)).not.toMatchObject({
          values: { signals: { planned: 1 } },
        })
        expect(report.collection.counts.matched).toBe(report.windows)
        expect(report.collection.counts.matched + report.collection.counts.unobserved).toBe(60)
        expect(report.collection.end).toBe(report.since + 60 * 60000)
        expect(report).not.toHaveProperty('receiptList')
        expect(report.queue).not.toHaveProperty('receiptList')
        expect(JSON.stringify(report.collection)).not.toContain(report.queue.lastDigest)
        const full = await monitor('minutes=1440')
        expect(full.collection.minutes).toBe(1440)
        expect(full.collection.counts.matched).toBeGreaterThanOrEqual(1)
        const stored = await (
          await database('METRICS')
        )
          .prepare('SELECT payload FROM poggle_worker_windows WHERE digest=?')
          .bind(report.queue.lastDigest)
          .first('payload')
        expect(JSON.parse(stored)).toMatchObject({ version: 2, signals: { planned: 1 } })
        expect(stored).not.toContain('Private acceptance activity')
        expect(stored).not.toContain(team.id)
        const cli = pathToFileURL(resolve(project!, 'generated/site/skills/poggle/scripts/poggle.mjs')).href
        const { verifyCollection } = await import(/* @vite-ignore */ cli)
        const expected = { end: report.collection.end, minutes: 60 }
        const authority = (await command('proof.key')).body.data
        const check = async () => {
          const copied = await api.post('/api/v1/monitor/export', expected, null, team.id, headers)
          expect(copied.status).toBe(200)
          expect(JSON.stringify(copied.body.data)).not.toContain(team.id)
          return verifyCollection(copied.body.data, {
            ...expected,
            pin: authority.keys[0].kid,
            release: authority.version,
          })
        }
        expect(await check()).toMatchObject({
          status: 'matched',
          historical: true,
          matched: report.windows,
        })
        // Rehearse an incomplete restore in this test's in-memory D1. A
        // changed retained value must never become a verified aggregate.
        const control = await database('METRICS')
        const update = async (payload: string) =>
          control
            .prepare('UPDATE poggle_worker_windows SET payload=? WHERE digest=?')
            .bind(payload, report.queue.lastDigest)
            .run()
        try {
          const copy = JSON.parse(stored)
          copy.signals.planned = 999
          await update(JSON.stringify(copy))
          const mismatch = await monitor()
          expect(mismatch.collection).toMatchObject({ status: 'review', counts: { invalid: 1 } })
          expect(mismatch.signals.planned).toBeUndefined()
          const incomplete = await overview()
          expect(incomplete).toMatchObject({ status: 'review', discrepancies: 1 })
          expect(incomplete).not.toHaveProperty('values')
          const held = await health()
          expect(held).toContain('Receipt comparison needs attention')
          expect(held).not.toContain('Checks passed')
          expect(await check()).toMatchObject({ status: 'review', historical: true, review: 1 })
        } finally {
          await update(stored)
        }
        expect(await check()).toMatchObject({ status: 'matched' })
        expect(await health()).toContain('Receipts matched')
      }
      const grant = await api.post(
        '/api/v1/grants',
        {
          action: 'create',
          key: crypto.randomUUID(),
          name: 'Verifier',
          project: projects.body.data.id,
          permissions: ['read', 'verify', 'observe', 'deliver'],
          hours: 2,
        },
        null,
        team.id,
        headers,
      )
      expect(grant.status).toBe(200)
      expect(grant.body.data.grant.permissions).toContain('observe')
      const token = grant.body.data.secret
      expect((await api.command('focus', {}, token, undefined, team.id)).status).toBe(200)
      const channel = await command('stream.configure', {
        action: 'create',
        project: projects.body.data.id,
        name: 'Build feed',
        destination: 'consumer',
        agent: grant.body.data.grant.actor,
        topics: ['work'],
      })
      expect(channel.status).toBe(200)
      expect((await api.command('streams', {}, token, undefined, team.id)).body.data.items[0].id).toBe(
        channel.body.data.id,
      )
      const scopeCheck = await api.post('/api/v1/library', { action: 'status' }, null, team.id, headers)
      expect(scopeCheck.status).toBe(403)
      expect(
        (await api.post('/api/v1/library', { action: 'read', args: { id: 'source' } }, token, team.id))
          .status,
      ).toBe(403)
      // Use the published manifest and the real Accounts catalog, RFC 8693
      // exchange, scope filtering, app discovery and policy floor. The only
      // stand-ins are transport, DNS and the billing-free policy store.
      const issuer = 'https://admetos.si'
      const publicApp = await (await open(origin + '/.well-known/admetos-app.json')).json()
      expect(publicApp).toEqual(exposed)
      for (const [kind, is, view] of [
        ['project', 'work', 'project'],
        ['task', 'work', 'task'],
        ['note', 'document', 'note'],
        ['run', 'run', 'evals/runs'],
        ['proposal', 'work', 'change'],
      ]) {
        const urn = 'urn:admetos:poggle:' + kind + ':example_1'
        const res = await auth.app.request(issuer + '/v1/resolve?urn=' + encodeURIComponent(urn))
        expect(res.status).toBe(200)
        expect(await res.json()).toMatchObject({
          urn,
          kind,
          is,
          url: origin + '/app/' + view + '/example_1',
        })
        const followLink = await auth.app.request(issuer + '/l/' + urn)
        expect(followLink.headers.get('location')).toBe(origin + '/app/' + view + '/example_1')
      }
      const card = (await command('object', { urn: 'urn:admetos:poggle:project:' + projects.body.data.id }))
        .body.data
      expect(EventObjectData.parse(card.data)).toMatchObject({
        object: { is: 'work', title: 'First', state: 'active' },
      })
      const authority = await register(
        auth,
        manifest({
          id: 'govern',
          firstParty: true,
          scopes: ['openid', 'org:read', 'agents:read', 'agents:act'],
        }),
      )
      const products = await productFixtures(auth, team, project!)
      // This test organization explicitly grants graph access to its agent.
      const client = await register(
        auth,
        manifest({
          id: 'mcp',
          firstParty: true,
          scopes: ['openid', 'org:read', 'events:read'],
          agentScopes: ['events:read'],
        }),
      )
      for (const appId of ['poggle', 'govern', 'mcp'])
        await installFirstPartyApp(
          auth.auth,
          auth.config,
          { org: team.slug, appId },
          { headers: auth.operator },
        )
      const liveCatalog = (await command('workspace')).body.data.actor.gateway
      expect(liveCatalog).toMatchObject({
        slug: team.slug,
        listed: true,
        registeredEndpoint: true,
        read: true,
        write: true,
      })
      expect(liveCatalog.pinned).toEqual(
        expect.arrayContaining(['claim', 'view', 'propose', 'sample', 'tool_call']),
      )
      expect(JSON.stringify(liveCatalog)).not.toContain('govern')
      const runner = 'agt_lab_poggle_01'
      const ticket = await tokenRequest(
        auth,
        authority,
        new URLSearchParams({
          grant_type: AGENT_TOKEN_GRANT,
          org: team.slug,
          agent_id: runner,
          agent_name: 'Fixture runner',
          resource: MCP_AUDIENCE,
        }),
      )
      expect(ticket.status).toBe(200)
      for (const [table, columns] of [
        ['appInstallation', 'organizationId,appId,scopes,status,tools'],
        ['agentPrincipal', 'agentId,organizationId,status,appId'],
      ] as const) {
        if (table !== 'appInstallation')
          await dir.prepare('CREATE TABLE ' + table + '(' + columns + ')').run()
        for (const row of auth.sqlite
          .prepare('SELECT ' + columns + ' FROM ' + table)
          .raw()
          .all() as unknown[][])
          await dir
            .prepare('INSERT INTO ' + table + ' VALUES(' + row.map(() => '?').join() + ')')
            .bind(...row)
            .run()
      }
      const grantRequest = {
        action: 'create',
        key: crypto.randomUUID(),
        name: 'Govern verifier',
        project: projects.body.data.id,
        permissions: ['read', 'work', 'verify', 'invoke'],
        hours: 2,
        subject: 'agent:' + runner,
      }
      const bind = await api.post('/api/v1/grants', grantRequest, null, team.id, headers)
      expect(bind.status).toBe(200)
      expect(bind.body.data.secret).toBeUndefined()
      const keys = (await (
        await auth.app.request(issuer + '/.well-known/jwks.json')
      ).json()) as JSONWebKeySet
      const policy = memoryPolicy()
      const waitpoints = memoryWaitpoints()
      const approvals = memoryApprovals()
      const accounts = httpAccounts({
        issuer,
        clientId: client.clientId,
        clientSecret: client.clientSecret!,
        fetch: async (url, init) => fixture(new Request(url, init)),
      })
      const catalog = await accounts.catalog(String(ticket.json.access_token), new AbortController().signal)
      expect(catalog.find((a) => a.id === 'poggle')?.tools?.map((t) => t.name)).toContain('report')
      const requestHosts = new Set<string>()
      const gateway = createGateway({
        origin: issuer + '/mcp',
        issuer,
        accounts,
        graph: httpGraph({
          eventsUrl: 'https://events.admetos.si',
          fetch: async (url, init) => access.serviceBindings.EVENTS(new Request(url, init)),
        }),
        verify: gatewayTokenVerifier({ issuer, jwks: createLocalJWKSet(keys) }),
        log: () => {},
        policy,
        waitpoints,
        approvals,
        resolve: async () => ['93.184.216.34'],
        fetch: async (input, init) => {
          const req = new Request(input, init)
          if (req.url !== origin + '/api/mcp') return products.send(req)
          requestHosts.add(req.url)
          const response = await m.dispatchFetch(req.url, {
            method: req.method,
            headers: Object.fromEntries(req.headers),
            body: await req.text(),
            redirect: 'manual',
          })
          return new Response(
            response.status === 202 || response.status === 204 ? null : await response.arrayBuffer(),
            { status: response.status, headers: response.headers },
          )
        },
      })
      const wrongService = {
        fetch: async () => {
          throw Error('Wrong authority')
        },
      } as unknown as Fetcher
      const mounted = (req: Request) =>
        apex(req, {
          ACCOUNTS: wrongService,
          ASSETS: wrongService,
          MCP: gateway as unknown as Fetcher,
        })
      const address = issuer + '/mcp/' + team.slug
      const meta = issuer + '/.well-known/oauth-protected-resource/mcp/' + team.slug
      discoveryRequest = async (req) => mounted(req)
      const passive = await activation()
      expect(passive).toMatchObject({
        registration: 'current',
        installation: 'active',
        govern: true,
        counts: { direct: 0, agent: 1 },
        consent: { listed: true, read: true, write: true },
        services: { credentials: 'configured', read: 'unchecked', publish: 'unchecked' },
        tools: { pending: 0, changes: 0 },
      })
      expect(passive.tools.aligned).toEqual(passive.tools.expected)
      expect(attempts).toBe(0)
      const installedPolicy = (await dir
        .prepare("SELECT tools FROM appInstallation WHERE organizationId=? AND appId='poggle'")
        .bind(team.id)
        .first('tools')) as string | null
      expect(installedPolicy).toBeTruthy()
      const setPolicy = (tools: string) =>
        dir
          .prepare("UPDATE appInstallation SET tools=? WHERE organizationId=? AND appId='poggle'")
          .bind(tools, team.id)
          .run()
      await setPolicy('[]')
      expect(await activation()).toMatchObject({
        installation: 'active',
        tools: { aligned: [], pending: passive.tools.expected.length },
      })
      await setPolicy('invalid')
      expect(await activation()).toMatchObject({ tools: { valid: false, aligned: [] } })
      await setPolicy(installedPolicy!)
      expect((await activation()).tools.aligned).toEqual(passive.tools.expected)
      const messagesBefore = bus.sent.length
      const checked = await activation('discovery')
      expect(checked).toMatchObject({
        discovery: 'confirmed',
        services: { read: 'unchecked', publish: 'unchecked' },
      })
      expect(await activation('graph')).toMatchObject({
        discovery: 'unchecked',
        services: { read: 'confirmed', publish: 'unchecked' },
      })
      expect(await activation('publish')).toMatchObject({
        discovery: 'unchecked',
        services: { read: 'unchecked', publish: 'confirmed' },
      })
      expect(attempts).toBe(1)
      expect(bus.sent.length).toBe(messagesBefore)
      const unauthenticated = await mounted(new Request(address, { method: 'POST', body: '{}' }))
      expect(unauthenticated.status).toBe(401)
      expect(unauthenticated.headers.get('www-authenticate')).toContain(meta)
      expect(await (await mounted(new Request(meta))).json()).toMatchObject({
        resource: address,
        authorization_servers: [issuer],
      })
      const tool = async (name: string, args: Record<string, unknown>) => {
        const response = await mounted(
          new Request(address, {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + String(ticket.json.access_token),
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 13,
              method: 'tools/call',
              params: { name, arguments: args },
            }),
          }),
        )
        expect(response.status).toBe(200)
        const rpc = await response.json<{
          result?: { content: { text: string }[]; isError?: boolean }
          error?: { code: number }
        }>()
        expect(rpc.error).toBeUndefined()
        return rpc.result!
      }
      const search = await tool('admetos_search', { app: 'poggle' })
      expect(search.content[0]?.text).toContain('poggle_view')
      const schema = await tool('admetos_describe', { name: 'poggle_claim' })
      expect(schema.content[0]?.text).toContain('slots')
      const read = () => tool('admetos_call', { name: 'poggle_view', arguments: { view: 'focus' } })
      const focus = await read()
      expect(focus.content[0]?.text).toContain(projects.body.data.id)
      expect(focus.isError).not.toBe(true)
      const plan = await command('work.plan', {
        project: projects.body.data.id,
        tasks: [{ title: 'Gateway exercise', acceptance: 'Check the result' }],
      })
      const task = plan.body.data.tasks[0].id
      const claim = await tool('admetos_call', {
        name: 'poggle_claim',
        arguments: { task, key: crypto.randomUUID() },
      })
      expect(claim.content[0]?.text).toContain(task)
      expect(claim.isError).not.toBe(true)
      const assignment = (await command('task', { id: task })).body.data
      expect(assignment.state).toBe('active')
      const args = {
        key: crypto.randomUUID(),
        task,
        session: assignment.session,
        action: 'submit',
        progress: 'Finished',
        artifact: { output: 'completed' },
        usage: { tokens: 10, cents: 3 },
      }
      const report = await tool('admetos_call', { name: 'poggle_report', arguments: args })
      expect(report.content[0]?.text).toContain('review')
      expect((await command('task', { id: task })).body.data.state).toBe('review')
      // Exercise the distributed kit with real Accounts token exchange,
      // policy, discovery, both service bindings and the compiled Worker.
      const script = pathToFileURL(
        resolve(project!, 'generated/site/skills/poggle/scripts/poggle.mjs'),
      ).href
      const { Poggle, runWave, AdmetosSources, connectionRequest, verifyConnection, checkAttestation } =
        await import(/* @vite-ignore */ script)
      const sdk = new Poggle({
        transport: 'admetos',
        team: team.slug,
        org: team.id,
        project: projects.body.data.id,
        gatewayToken: String(ticket.json.access_token),
        fetch: (url: string, options: RequestInit) => {
          expect(options.method === 'GET' ? url.startsWith(address + '/approvals/') : url === address).toBe(
            true,
          )
          return mounted(new Request(url, options))
        },
      })
      expect(await sdk.doctor()).toMatchObject({
        transport: 'admetos',
        org: team.id,
        project: projects.body.data.id,
        actor: bind.body.data.grant.actor,
        active: true,
        pinned: false,
        fingerprint: expect.stringMatching(/^[a-zA-Z0-9_-]{43}$/),
      })
      expect(await sdk.focus()).toMatchObject({
        org: team.id,
        project: projects.body.data.id,
        actor: bind.body.data.grant.actor,
      })
      // An administrator checks the actual delegated connection. The kit
      // supplies its own pins. Neither side transfers a bearer or work content.
      const selected = {
        action: 'runners',
        project: projects.body.data.id,
        connection: 'agent',
        id: bind.body.data.grant.id,
      }
      const fresh = async () => {
        const r = await api.post('/api/v1/grants', selected, null, team.id, headers)
        expect(r.status).toBe(200)
        return r.body.data.items[0]
      }
      const selectedRunner = await fresh()
      expect(Object.keys(selectedRunner).sort()).toEqual(['actor', 'expires', 'id', 'name', 'permissions'])
      const workspaceKeys = (await command('proof.key')).body.data
      const key = workspaceKeys.keys[0]
      const scope = {
        org: team.id,
        project: selected.project,
        actor: selectedRunner.actor,
        permissions: selectedRunner.permissions,
        via: 'agent',
        wire: 'mcp',
        version: workspaceKeys.version,
      }
      const request = await connectionRequest(scope)
      const pinned = new Poggle({
        transport: 'admetos',
        team: team.slug,
        org: team.id,
        project: selected.project,
        actor: selectedRunner.actor,
        pin: key.kid,
        gatewayToken: String(ticket.json.access_token),
        fetch: (url: string, options: RequestInit) => mounted(new Request(url, options)),
      })
      const proof = await pinned.checkAccess(request)
      expect(JSON.stringify(proof)).not.toContain(String(ticket.json.access_token))
      expect(await fresh()).toEqual(selectedRunner)
      expect((await verifyConnection(proof.receipt, key, key.kid, request, scope)).until).toBeGreaterThan(
        Date.now(),
      )
      const runView = (await command('task', { id: task })).body.data.result
      const [signed] = await pinned.evidenceMany(
        [{ run: runView, expect: { current: true, accepted: false } }],
        { pin: key.kid },
      )
      expect(signed.status).toBe('fulfilled')
      expect(JSON.parse(signed.value.receipt.payload)).toMatchObject({
        org: team.id,
        project: selected.project,
        run: runView,
      })
      const checkedRun = { org: team.id, project: selected.project, run: runView, pin: key.kid }
      const document = signed.value.receipt
      const checkedClaims = await checkAttestation(document, [key], checkedRun, signed.value.record)
      expect(checkedClaims.accepted).toBe(false)
      await expect(
        checkAttestation(
          document,
          [key],
          checkedRun,
          signed.value.record,
          new Date(checkedClaims.exp * 1000),
        ),
      ).rejects.toThrow()
      await expect(
        checkAttestation(document, [key], { ...checkedRun, run: 'run_other' }, signed.value.record),
      ).rejects.toThrow()
      await expect(
        checkAttestation(document, [key], checkedRun, { ...signed.value.record, current: false }),
      ).rejects.toThrow()
      await expect(checkAttestation(proof.receipt, [key], checkedRun)).rejects.toThrow()
      await expect(verifyConnection(document, key, key.kid, request, scope)).rejects.toThrow()
      const [gatewayTask, gatewayReceipt] = await sdk.readMany([
        { op: 'task', input: { id: task } },
        { op: 'receipt', input: { key: args.key } },
      ])
      expect(gatewayTask.state).toBe('review')
      expect(gatewayReceipt.result).toMatchObject({ session: assignment.session, task })
      const secondPlan = await command('work.plan', {
        project: projects.body.data.id,
        tasks: [{ title: 'Runner exercise', acceptance: 'Check the result' }],
      })
      const secondTask = secondPlan.body.data.tasks[0].id
      const wave = await runWave(sdk, {
        task: secondTask,
        perform: async () => ({
          action: 'submit',
          artifact: { output: 'complete' },
          usage: { tokens: 0, cents: 0 },
          progress: 'Checked',
        }),
      })
      expect(wave.jobs).toHaveLength(1)
      expect(wave.jobs[0]).toMatchObject({ state: 'review', task: secondTask })
      expect((await sdk.receipt(wave.jobs[0].key)).result).toMatchObject({
        state: 'review',
        task: secondTask,
      })
      // Govern's irreversible-action floor holds an agent's verify.
      // A read stays a read even after two independent votes.
      const heldKey = crypto.randomUUID()
      const stopped = await sdk
        .verify(
          {
            urn: 'urn:admetos:poggle:fixture:verified',
            suite: 'exact',
            output: 12,
          },
          { key: heldKey },
        )
        .catch((e: unknown) => e)
      expect(stopped).toMatchObject({
        code: 'pending_approval',
        key: heldKey,
        approval: expect.stringMatching(/^apr_/),
      })
      const pending = await sdk.approvalStatus(stopped.approval)
      expect(pending).toMatchObject({
        status: 'pending',
        tool: 'poggle_verify',
        argumentsHash: expect.stringMatching(/^sha256:/),
      })
      for (const [id, role] of [
        ['usr_reviewer01', 'member'],
        ['usr_reviewer02', 'admin'],
      ] as const)
        approvals.vote(stopped.approval, {
          principal: { kind: 'person', id, role },
          decision: 'approve',
          at: new Date().toISOString(),
        })
      expect((await sdk.approvalStatus(stopped.approval)).status).toBe('approved')
      expect(waitpoints.calls.get(stopped.approval)?.status).toBe('held')
      expect(policy.requests.length).toBeGreaterThanOrEqual(8)
      expect([...requestHosts]).toEqual([origin + '/api/mcp'])
      // Review through a separate real browser identity. The grant sponsor
      // cannot review their agent's work. No change to workspace policy.
      const memberStart = await open(origin + '/auth/start?workspace=' + team.id)
      const memberStep = await follow(team.member.browser, memberStart.headers.get('location'))
      const memberCallback =
        new URL(memberStep.url).pathname === '/consent'
          ? await consent(team.member.browser, memberStep.url)
          : memberStep.url
      const memberLogin = await open(memberCallback, memberStart.headers.get('set-cookie').split(';')[0])
      const memberSession = memberLogin.headers
        .getSetCookie()
        .find((s: string) => s.startsWith('__Host-poggle-session='))
        .split(';')[0]
      const review = async (op: string, input: object = {}) =>
        api.post('/api/v1/command', { op, input, key: crypto.randomUUID() }, null, team.id, {
          ...headers,
          cookie: memberSession,
        })
      expect((await review('workspace')).body.data.actor.role).toBe('member')
      await confirmTeamEvidence(command, review, pinned, selected.project, key.kid)
      const recheckFleet = process.env.POGGLE_FLEET_E2E
        ? await confirmFleet(command, review, pinned, script, key.kid)
        : undefined
      if (process.env.POGGLE_FLEET_E2E) {
        // A direct host is a different explicitly issued grant. It must
        // never inherit the delegated team's identity or credentials.
        await expect(pinned.reportMany([], { observe: 'attached' })).rejects.toHaveProperty(
          'code',
          'invalid_transport',
        )
        const direct = await api.post(
          '/api/v1/grants',
          {
            action: 'create',
            key: crypto.randomUUID(),
            name: 'Evidence host',
            project: selected.project,
            permissions: ['read', 'work'],
            hours: 1,
          },
          null,
          team.id,
          headers,
        )
        expect(direct.status).toBe(200)
        const issued = direct.body.data
        const client = new Poggle({
          transport: 'api',
          org: team.id,
          project: selected.project,
          actor: issued.grant.actor,
          token: issued.secret,
          pin: key.kid,
          attempts: 1,
          fetch: (url: string, opts: RequestInit) => {
            expect(new URL(url).origin).toBe(origin)
            expect(new URL(url).pathname).toMatch(/^\/api\/v1\/(command|batch|reports)$/)
            return m.dispatchFetch(url, { ...opts, redirect: 'manual' })
          },
        })
        const recheck = await confirmDirectReports(command, review, client)
        const revoked = await api.post(
          '/api/v1/grants',
          { action: 'revoke', id: issued.grant.id },
          null,
          team.id,
          headers,
        )
        expect(revoked.status).toBe(200)
        expect((await recheck())[0]).toMatchObject({ status: 'rejected', reason: { status: 401 } })
        await expect(client.doctor()).rejects.toHaveProperty('status', 401)
      }
      if (process.env.POGGLE_SOURCE_E2E) {
        const { sourcePlanDigest, runCommand } = await import(/* @vite-ignore */ script)
        const plan = {
          type: 'poggle.sources.v1',
          org: team.id,
          team: team.slug,
          project: selected.project,
          checks: products.checks.filter((c: { key: string }) => c.key === 'scalar'),
        }
        const route = {
          sourcePin: await sourcePlanDigest(plan),
          gatewayToken: String(ticket.json.access_token),
          fetch: (url: string, opts: RequestInit) => mounted(new Request(url, opts)),
        }
        const lines = [JSON.stringify(plan)]
        const limited = {
          ...route,
          maxReads: 0,
          fetch: () => {
            throw new Error('unexpected transport')
          },
        }
        const local = await runCommand(pinned, ['inspect-sources', '--local'], lines, limited)
        expect(local).toMatchObject({
          scope: 'local',
          digest: route.sourcePin,
          definitionCalls: 2,
          maxReads: 1,
          withinBudget: false,
        })
        const held = await runCommand(pinned, ['compare-sources', '--checked'], lines, limited)
        expect(held).toEqual({
          checked: false,
          matched: false,
          reason: 'read_budget',
          budget: 0,
          maxReads: 1,
        })
        const inspect = await runCommand(
          pinned,
          ['inspect-sources', '--summary'],
          [JSON.stringify(plan)],
          route,
        )
        expect(inspect).toMatchObject({ supported: true, checks: 1, maxReads: 1, blocked: 0 })
        expect(products.called).toEqual([])
        const summary = await runCommand(
          pinned,
          ['compare-sources', '--checked'],
          [JSON.stringify(plan)],
          route,
        )
        expect(summary).toMatchObject({
          matched: true,
          checked: true,
          match: 1,
          checks: 1,
          digest: route.sourcePin,
        })
        expect(JSON.stringify([inspect, summary])).not.toContain(products.privateText)
        expect(products.called.splice(0)).toEqual(['scalar.get_entity'])
      }
      await api.post(
        '/api/v1/grants',
        { action: 'revoke', id: bind.body.data.grant.id },
        null,
        team.id,
        headers,
      )
      expect((await read()).isError).toBe(true)
      await expect(sdk.focus()).rejects.toHaveProperty('code')
      if (recheckFleet) {
        await expect(recheckFleet.check()).rejects.toHaveProperty('code')
        await expect(recheckFleet.recheck()).rejects.toHaveProperty('code')
      }
      expect((await activation()).counts.agent).toBe(0)
      const eventRun = await verifyEventRoundTrip(command, bus.sent)
      const sourceHost = new AdmetosSources({
        team: team.slug,
        org: team.id,
        project: projects.body.data.id,
        gatewayToken: String(ticket.json.access_token),
        fetch: (url: string, options: RequestInit) => mounted(new Request(url, options)),
        checks: [
          ...products.checks,
          {
            key: 'published',
            urn: 'urn:admetos:poggle:run:' + eventRun,
            via: 'graph',
            expect: { state: 'succeeded' },
          },
        ],
      })
      const labels = products.checks.map((c: { key: string }) => c.key)
      const preview = await sourceHost.inspect([...labels, 'published'])
      expect(preview).toMatchObject({ supported: true, blocked: 0, maxReads: labels.length + 1 })
      expect(products.called).toEqual([])
      expect(sourceHost.remaining).toBe(labels.length + 1)
      const responses = await sourceHost.check([...labels, 'published'])
      expect(
        responses.map((r: { key: string; status: string; reason?: string }) => [
          r.key,
          r.reason ?? r.status,
        ]),
      ).toEqual([...labels, 'published'].map((k: string) => [k, 'match']))
      expect(JSON.stringify(responses)).not.toContain(products.privateText)
      expect([...products.called].sort()).toEqual([...products.tools].sort())
      expect(sourceHost.remaining).toBe(0)
      if (process.env.POGGLE_INCIDENT_E2E) {
        const configured = await command('objective.save', {
          action: 'save',
          expected: 0,
          rule: { kind: 'reviews', limit: 1 },
        })
        expect(configured.status).toBe(200)
        const rule = configured.body.data
        // Leave the workspace completely idle. The alarm owns the deadline.
        await new Promise((resolve) => setTimeout(resolve, 63500))
        const view = (await command('incidents')).body.data
        const incident = view.open[0]
        expect(incident).toMatchObject({
          kind: 'reviews',
          revision: rule.version,
          ending: null,
          first: { state: 'breach' },
        })
        const ack = (
          await command('incident.answer', {
            action: 'acknowledge',
            id: incident.id,
            expected: incident.version,
          })
        ).body.data
        expect(
          (
            await command('objective.save', {
              action: 'disable',
              expected: rule.version,
              kind: 'reviews',
              incident: { id: incident.id, expected: ack.version },
            })
          ).status,
        ).toBe(200)
        const past = (await command('incidents')).body.data
        expect(past.open).toHaveLength(0)
        expect(past.history[0]).toMatchObject({ ending: 'disabled', id: incident.id })
        const until = Date.now() + 84000
        for (;;) {
          const r = await monitor()
          if (r.signals.incidentsStopped === 1) {
            expect(r.signals).toMatchObject({
              incidentsOpened: 1,
              incidentsAcknowledged: 1,
              incidentsStopped: 1,
            })
            expect(r.signals.incidentsRecovered).toBeUndefined()
            expect(r.series.some((row: { objectives: unknown[] }) => row.objectives?.length > 0)).toBe(true)
            expect(JSON.stringify(r)).not.toContain(incident.id)
            expect(JSON.stringify(r)).not.toContain(past.history[0].acknowledger)
            expect(r.queue.lastDigest).toBeTruthy()
            break
          }
          if (Date.now() > until) throw Error('Incident transition counts were not received')
          await new Promise((resolve) => setTimeout(resolve, 3000))
        }
      }
      if (readingFixture) {
        const scope = projects.body.data.id
        const call = async (op: string, input: Record<string, unknown>) => {
          const r = await command(op, input)
          expect(r.status, JSON.stringify(r.body.error)).toBe(200)
          return r.body.data
        }
        const ws = await call('workspace', {})
        await call('policy.save', {
          expected: ws.policyVersion,
          values: { ...ws.policy, readersPerDay: 4 },
        })
        const note = await call('note.save', {
          project: scope,
          expected: 0,
          title: 'Review release',
          body: readingFixture.body,
        })
        const steps = [readingFixture.question, 'No evidence', 'Service unavailable'].map(
          (question, i) => ({
            title: 'Review release',
            ref: 'entry' + i,
            acceptance: 'Direct evidence',
            notes: [note.id],
            tokens: 8192,
            cents: 1,
            attempts: 1,
            review: true,
            reader: { v: 1, question, limit: 1 },
          }),
        )
        const d = await call('workflow.save', {
          project: scope,
          expected: 0,
          definition: { trigger: { kind: 'manual' }, limit: 1, steps, name: 'Collect exact lines' },
        })
        await call('workflow.state', {
          id: d.id,
          expected: d.version,
          action: 'activate',
          confirm: d.digest,
          approveReading: true,
        })
        const started = await call('workflow.start', {
          id: d.id,
          revision: d.revision,
          occurrence: 'release.ack.01',
        })
        const until = Date.now() + 85000
        for (;;) {
          const report = await monitor()
          if (report.signals?.readerCompleted === 1 && report.signals.readerBlocked === 2) {
            expect(report.signals).toMatchObject({
              readerStarted: 3,
              readerNoMatch: 1,
              readerUnknown: 1,
              readerInputTokens: 560,
              readerOutputTokens: 16,
              readerMicros: 42,
            })
            expect(report.warnings.some((s: string) => s.includes('reader charge'))).toBe(true)
            const saved = await (
              await database('METRICS')
            )
              .prepare('SELECT payload FROM poggle_worker_windows')
              .all()
            for (const text of [
              scope,
              note.id,
              started.id,
              d.id,
              readingFixture.question,
              'approved by June',
              'Collect exact lines',
            ]) {
              expect(JSON.stringify(saved.results)).not.toContain(text)
              expect(JSON.stringify(report)).not.toContain(text)
            }
            break
          }
          if (Date.now() > until) throw Error('No complete reader window from the receiver')
          await new Promise((resolve) => setTimeout(resolve, 1700))
        }
      }
      const closed = await api.post('/auth/logout', {}, null, team.id, headers)
      expect(closed.status).toBe(200)
      expect((await command('workspace')).status).toBe(401)
      const homeStart = await open(origin + '/auth/start?workspace=' + home.id + '&next=/app/spaces')
      const homeStep = await follow(team.owner.browser, homeStart.headers.get('location'))
      const location = new URL(homeStep.url)
      const homeCallback =
        location.pathname === '/consent' ? await consent(team.owner.browser, homeStep.url) : homeStep.url
      const homeOpen = await open(homeCallback, homeStart.headers.get('set-cookie').split(';')[0])
      expect(homeOpen.headers.get('location')).toBe('/app/spaces')
      const session2 = homeOpen.headers
        .getSetCookie()
        .find((s: string) => s.startsWith('__Host-poggle-session='))
        .split(';')[0]
      const homeAPI = (action: string, args?: object, write = false) =>
        api.post('/api/v1/library', { action, args, write }, null, home.id, {
          ...headers,
          cookie: session2,
          'x-poggle-workspace': home.id,
        })
      expect((await homeAPI('status')).body.data).toEqual({ connected: false })
      const link = async (write: boolean) => {
        const request = await homeAPI('authorize', {}, write)
        expect(request.status).toBe(200)
        const connection = await follow(team.owner.browser, request.body.data.target)
        const authorize = new URL(connection.url)
        const confirmation =
          authorize.pathname === '/consent'
            ? await consent(team.owner.browser, connection.url)
            : connection.url
        const allowed = await open(confirmation, session2)
        expect(allowed.headers.get('location')).toBe('/app/spaces?access=connected')
        expect((await open(confirmation, session2)).headers.get('location')).toBe(
          '/app/spaces?access=retry',
        )
        const state = await homeAPI('status')
        expect(state.body.data).toMatchObject({ connected: true, write })
        expect(Object.keys(state.body.data).sort()).toEqual(['connected', 'expires', 'write'])
      }
      await link(false)
      expect((await homeAPI('spaces')).body.data.result.spaces[0].pages).toBe(1)
      expect((await homeAPI('read', { id: 'source' })).body.data.result.body).toBe('PRIVATE SOURCE source')
      const cp = {
        page: 'source',
        key: 'test_personal_ckpt',
        title: 'Resume',
        body: 'Recorded independently.',
      }
      expect((await homeAPI('checkpoint', cp)).status).toBe(403)
      await link(true)
      for (const created of [true, false])
        expect((await homeAPI('checkpoint', cp)).body.data.result.created).toBe(created)
      expect((await homeAPI('checkpoint', { ...cp, body: 'other' })).status).toBe(409)
      expect((await homeAPI('recent', { page: 'source' })).body.data.result.length).toBe(1)
      await homeAPI('disconnect')
      expect((await homeAPI('read', { id: 'source' })).status).toBe(403)
      expect(
        JSON.stringify((await api.command('notes', {}, token, undefined, team.id)).body),
      ).not.toContain('PRIVATE SOURCE')
      await dir.prepare('DELETE FROM member WHERE organizationId=?').bind(team.id).run()
      expect((await api.command('focus', {}, token, undefined, team.id)).status).toBe(401)
    } finally {
      await m.dispose()
      personalDB.close()
      bus.raw.close()
    }
  },
  (process.env.POGGLE_INCIDENT_E2E ? 295000 : process.env.POGGLE_METRICS_E2E ? 130000 : 40000) +
    (process.env.POGGLE_READER_E2E ? 90000 : 0) +
    (process.env.POGGLE_FLEET_E2E ? 45000 : 0),
)

// One approved verdict crosses both compiled Workers and the actual Events
// and Accounts applications. Read back the card through a second machine scope.
async function verifyEventRoundTrip(
  command: (op: string, input?: object) => Promise<{ status: number; body: any }>,
  sent: unknown[],
) {
  const ok = async (op: string, input: object) => {
    const r = await command(op, input)
    expect(r.status, op + ' ' + JSON.stringify(r.body?.error)).toBe(200)
    return r.body.data
  }
  const { id: project } = await ok('project.create', {
    name: 'Live transfer',
    goal: 'Inspect receipt and state',
  })
  const { id } = await ok('stream.configure', {
    action: 'create',
    project,
    name: 'Verified runs',
    destination: 'admetos',
    topics: ['verification'],
  })
  await ok('suite.publish', {
    project,
    name: 'Receipt',
    slug: 'receipt',
    expected: 0,
    cases: [{ key: 'ready', expected: 'Private answer' }],
  })
  const task = (
    await ok('work.plan', {
      project,
      tasks: [{ title: 'Private assignment', acceptance: 'Read a source', suite: 'receipt' }],
    })
  ).tasks[0].id
  const { session } = (await ok('work.claim', { task, project })).leases[0]
  const { run } = await ok('work.step', {
    task,
    session,
    progress: 'Ready',
    action: 'submit',
    artifact: { output: 'Private answer' },
  })
  const until = Date.now() + 12000
  let state
  do {
    await new Promise((resolve) => setTimeout(resolve, 250))
    state = await ok('stream', { id })
    if (state.delivered) break
  } while (Date.now() < until && state.state === 'active')
  expect(state).toMatchObject({ delivered: 1, pending: false, receipts: [{ by: 'admetos' }] })
  expect(sent).toHaveLength(1)
  expect(JSON.stringify(sent)).not.toContain('Private')
  const approved = await ok('effect.save', {
    action: 'create',
    project,
    name: 'Events receipt',
    viaAdmetos: true,
    condition: {
      effect: 'field_changed',
      urn: 'urn:admetos:poggle:run:' + run,
      field: 'state',
      value: 'succeeded',
    },
  })
  const proof = await ok('effect.check', { id: approved.id, digest: approved.digest })
  expect(proof.result).toBe('verified')
  const answer = await ok('effect.proof', { id: proof.id })
  expect(answer.record).toMatchObject({
    source: 'admetos',
    result: 'verified',
    evidence: [{ observed: { value: 'succeeded' } }],
  })
  expect(answer.proof.receipt.split('.')).toHaveLength(3)
  const page = await ok('effect.save', {
    action: 'create',
    project,
    name: 'Issuer online',
    condition: { effect: 'url_serves', target: 'issuer', contains: 'https://admetos.si/oauth2/authorize' },
  })
  const snapshot = await ok('effect.check', { id: page.id, digest: page.digest })
  expect(snapshot.result).toBe('verified')
  return run
}

type WebCommand = (op: string, input?: object) => Promise<{ status: number; body: any }>

// Cross both Workers, Accounts, Govern and the team's real MCP dispatcher.
// Only the public verification documents go through the kit's offline reader.
async function confirmTeamEvidence(
  command: WebCommand,
  review: WebCommand,
  pinned: any,
  project: string,
  pin: string,
) {
  const ok = async (op: string, input: object, send = command) => {
    const r = await send(op, input)
    expect(r.status, op + ' ' + JSON.stringify(r.body?.error)).toBe(200)
    return r.body.data
  }
  const page = await ok('effect.save', {
    action: 'create',
    project,
    name: 'Issuer available',
    condition: {
      effect: 'url_serves',
      target: 'issuer',
      contains: 'https://admetos.si/oauth2/authorize',
    },
  })
  const proof = await ok('effect.check', { id: page.id, digest: page.digest })
  expect((await pinned.checkEffect(proof.id, { rule: page.id, digest: page.digest, pin })).current).toBe(
    true,
  )
  await ok('suite.publish', {
    project,
    name: 'Route confirmation',
    slug: 'readytest',
    expected: 0,
    cases: [{ key: 'ready', expected: 'complete' }],
  })
  const d = await ok('workflow.save', {
    project,
    expected: 0,
    definition: {
      name: 'Verify connection',
      limit: 2,
      trigger: { kind: 'manual' },
      steps: [
        {
          title: 'Confirm deployment',
          ref: 'release',
          acceptance: 'Return a completion record.',
          suite: 'readytest',
          tokens: 200,
          cents: 5,
          review: true,
        },
      ],
    },
  })
  await ok('workflow.state', { id: d.id, expected: d.version, action: 'activate', confirm: d.digest })
  const scenario = { workers: 2, witnesses: 1, reviewers: 1, withinMinutes: 15 }
  const preview = await pinned.capacity(d.id, d.revision, scenario)
  expect(preview.holds).toContain('workflow_forbidden')
  expect(preview.stamp).toBeNull()
  const { stamp, at } = await ok('workflow.capacity', { id: d.id, revision: d.revision, scenario })
  const start = await ok('workflow.start', {
    id: d.id,
    revision: d.revision,
    occurrence: 'release.check.01',
    capacity: { stamp, at, scenario },
  })
  expect((await pinned.checkCapacity(start.id, { digest: d.digest, stamp, pin })).status).toBe('historical')
  const key = () => ({ key: crypto.randomUUID() })
  const { task, session } = (await pinned.claim({ workflow: { id: start.id, digest: d.digest } }, key()))
    .leases[0]
  const { state, run, version } = await pinned.report(
    {
      task,
      session,
      progress: 'Checked',
      action: 'submit',
      artifact: { output: 'complete' },
      usage: { tokens: 10, cents: 1 },
    },
    key(),
  )
  expect(state).toBe('review')
  const decision = {
    task,
    run,
    expected: version,
    decision: 'accept',
    reason: 'Compared against the release suite.',
  }
  expect((await command('work.review', decision)).body.error?.code).toBe('independent_required')
  await ok('work.review', decision, review)
  const { file, report } = await pinned.exportResults(task, { run, pin })
  expect(report).toMatchObject({ status: 'historical', checked: 1, passed: 1 })
  expect(typeof file.pages[0].payload).toBe('string')
  const modified = { ...file, pages: [{ ...file.pages[0], payload: file.pages[0].payload + ' ' }] }
  await expect(pinned.recheckResults(modified, task, { run, pin })).rejects.toThrow()
  const checked = await pinned.recheckResults(file, task, { run, pin })
  expect(checked).toMatchObject({ status: 'confirmed', digest: report.digest })
}

// Send a signed-in team's exported profile through the actual CLI bundle,
// gateway policy, project grant and both Workers. Verify independently of
// the review counts that a preview never reserves either job.
async function confirmFleet(
  command: WebCommand,
  review: WebCommand,
  pinned: any,
  script: string,
  pin: string,
) {
  const { fleetProfileDigest, runCommand, approvedFleetOptions, runFleet, deliveryPlan, verifyDeliveries } =
    await import(/* @vite-ignore */ script)
  const { org, team, project } = pinned
  const slug = 'mixedreview'
  const ok = async (op: string, input: object) => {
    const result = await command(op, input)
    expect(result.status, op + ' ' + JSON.stringify(result.body?.error)).toBe(200)
    return result.body.data
  }
  const { digest } = await ok('suite.publish', {
    project,
    slug,
    expected: 0,
    name: 'Mixed review',
    cases: [{ key: 'one', expected: 'complete' }],
  })
  const { tasks } = await ok('work.plan', {
    project,
    tasks: ['classify', 'reconcile'].map((skill, i) => ({
      title: 'Private team work ' + i,
      acceptance: 'Produce the agreed output',
      tokens: 42,
      cents: 2,
      skill,
      suite: slug,
      priority: 4 - i,
      review: true,
    })),
  })
  const profile = {
    type: 'poggle.fleet.v2',
    transport: 'admetos',
    team,
    project,
    org,
    profile: 'two-roles',
    suite: { slug, digest },
    groups: [
      { skills: ['classify', 'reconcile'], slots: 1 },
      { skills: ['classify'], slots: 1 },
    ],
    maxWallMs: 60000,
    maxJobs: 2,
  }
  const approval = { profilePin: await fleetProfileDigest(profile) }
  const lines = [JSON.stringify(profile)]
  const check = () => runCommand(pinned, ['check-fleet'], lines, approval)
  const first = await check()
  expect(first).toMatchObject({
    reason: 'ready',
    digest: approval.profilePin,
    matched: 2,
    requested: 2,
    tokens: 84,
    cents: 4,
    groups: [
      { matched: 1, requested: 1 },
      { matched: 1, requested: 1 },
    ],
  })
  expect(JSON.stringify(first)).not.toMatch(/Private team|classify|reconcile|task_|ses_/)
  for (const { id } of tasks) expect((await ok('task', { id })).state).toBe('queued')
  await expect(
    runCommand(pinned, ['check-fleet'], [JSON.stringify({ ...profile, maxJobs: 3 })], approval),
  ).rejects.toHaveProperty('code', 'fleet_profile_changed')
  const config = await approvedFleetOptions(pinned, profile, approval)
  const dir = await mkdtemp(resolve(tmpdir(), 'poggle-gateway-'))
  const seen: string[] = []
  try {
    const report = await runFleet(pinned, {
      ...config,
      path: resolve(dir, 'runner.sqlite'),
      perform: async ({ skill }: { skill: string }) => {
        seen.push(skill)
        return {
          action: 'submit',
          progress: 'Ready for inspection',
          usage: { tokens: 12, cents: 1 },
          artifact: { output: 'complete' },
        }
      },
    })
    expect(report).toMatchObject({ pending: 0, checked: 2, review: 2, accepted: 0 })
    expect(seen.sort()).toEqual(['classify', 'reconcile'])
    for (const { id } of tasks) expect((await ok('task', { id })).state).toBe('review')
    expect(await check()).toMatchObject({ reason: 'no_match', matched: 0 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  // Review against a different signed-in principal. The delegated runner
  // reads only signed facts and never has authority to approve its own work.
  const targets = []
  for (const { id } of tasks) {
    const { version, proof } = await ok('brief', { id })
    const result = await review('work.review', {
      task: id,
      run: proof,
      expected: version,
      decision: 'accept',
      reason: 'Checked the output against the published standard.',
    })
    expect(result.status, 'independent acceptance').toBe(200)
    targets.push({ task: id, run: proof, version: result.body.data.version })
  }
  const plan = {
    format: 'poggle.delivery-plan/1',
    org,
    project,
    review: 'all',
    reproduce: 'project',
    targets,
    readLimit: 3,
  }
  const { fingerprint: planPin } = await deliveryPlan(plan)
  await expect(pinned.checkDeliveries(plan, { planPin, parallel: 2 })).rejects.toHaveProperty(
    'code',
    'invalid_input',
  )
  const { file, report } = await pinned.checkDeliveries(plan, { planPin })
  expect(report).toMatchObject({ status: 'checked', checked: 2, independent: 2, pages: 3 })
  expect(file.pages.every((page: { payload: string }) => typeof page.payload === 'string')).toBe(true)
  expect(typeof file.closing.payload).toBe('string')
  expect(JSON.stringify(file)).not.toMatch(/Private team|classify|reconcile|Ready for inspection/)
  expect(await verifyDeliveries(file, plan, { org, project, pin, planPin })).toMatchObject({
    status: 'historical',
    evidence: report.evidence,
  })
  const recheck = () => pinned.recheckDeliveries(file, plan, { planPin })
  expect(await recheck()).toMatchObject({ status: 'checked', evidence: report.evidence })
  const stronger = { ...plan, reproduce: 'selected' }
  const { fingerprint: deliveryPin } = await deliveryPlan(stronger)
  const summary = await runCommand(pinned, ['check-deliveries', '--summary'], [JSON.stringify(stronger)], {
    deliveryPin,
  })
  expect(summary).toEqual({
    status: 'hold',
    selected: 2,
    checked: 2,
    missingReproductions: 2,
    expires: expect.any(Number),
  })
  return { check, recheck }
}

// The API report and a subsequent human decision remain distinguishable
// through the real Accounts directory, access service and signed-in review.
async function confirmDirectReports(command: WebCommand, review: WebCommand, client: any) {
  const { project } = client
  const ok = async (op: string, input: object, run = command) => {
    const r = await run(op, input)
    expect(r.status, op + ' ' + JSON.stringify(r.body?.error)).toBe(200)
    return r.body.data
  }
  const slug = 'directreport'
  const { digest } = await ok('suite.publish', {
    slug,
    project,
    name: 'Direct totals',
    expected: 0,
    cases: [{ key: 'total', expected: 42 }],
  })
  const { tasks } = await ok('work.plan', {
    project,
    tasks: [
      { title: 'Compare total', acceptance: 'Review the sum', suite: slug, skill: slug, review: true },
    ],
  })
  const doctor = await client.doctor({ reports: true })
  expect(doctor).toMatchObject({ transport: 'api', reportEvidence: true, pinned: true })
  const { leases } = await client.claim(
    { slots: [{ skills: [slug] }], match: { suites: [{ slug, digest }] } },
    { key: crypto.randomUUID() },
  )
  expect(leases).toHaveLength(1)
  const { task, session } = leases[0]
  expect(task).toBe(tasks[0].id)
  const report = {
    key: crypto.randomUUID(),
    input: {
      task,
      session,
      action: 'submit',
      progress: 'Total ready',
      artifact: { output: 42 },
      usage: { tokens: 1, cents: 0 },
    },
    expect: { suite: slug, suite_digest: digest },
  }
  const check = () => client.reportMany([report], { observe: 'attached' })
  const first = (await check())[0]
  expect(first).toMatchObject({
    status: 'fulfilled',
    value: { state: 'review' },
    claims: { task, assignment: session, agent: client.actor, current: true, accepted: false },
  })
  const { run, version: expected } = first.value
  const decision = {
    task,
    run,
    expected,
    decision: 'accept',
    reason: 'Recomputed and inspected the total.',
  }
  expect((await command('work.review', decision)).body.error?.code).toBe('independent_required')
  await ok('work.review', decision, review)
  const next = (await check())[0]
  expect(next.value).toEqual(first.value)
  expect(next.claims).toMatchObject({
    task,
    run,
    assignment: session,
    agent: client.actor,
    accepted: true,
    current: true,
    independent: true,
  })
  expect((await client.receipt(report.key)).result).toEqual(first.value)
  return check
}
