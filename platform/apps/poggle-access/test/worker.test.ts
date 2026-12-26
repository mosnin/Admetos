import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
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
    const auth = await setup({ passwordHasher: cheapPasswordHasher })
    const team = await org(auth, 'orion')
    const path = pathToFileURL(resolve(project!, 'test/runtime.mjs')).href
    const { runtime, http, origin } = await import(/* @vite-ignore */ path)
    const root = process.cwd()
    const fixture = async (req: Request) => {
      const headers = new Headers(req.headers)
      headers.set('cf-connecting-ip', '203.0.113.42')
      const body = req.method === 'POST' ? await req.text() : undefined
      const r = await auth.app.request(req.url, { headers, method: req.method, body })
      return new Response(await r.arrayBuffer(), { headers: r.headers, status: r.status })
    }
    const access = {
      script: readFileSync(resolve(root, 'dist/index.js'), 'utf-8'),
      serviceBindings: { ACCOUNTS: fixture },
      durableObjects: { BROWSERS: { className: 'BrowserSession', useSQLite: true } },
      d1Databases: { CONTROL: 'test-control', DIRECTORY: 'test-dir', METRICS: 'test-metrics' },
    }
    const m = await runtime({ artifact: resolve(project!, 'dist/index.js'), access })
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
      await provision('METRICS', '../telemetry/0001_poggle_windows.sql')
      const dir = await database('DIRECTORY')
      for (const [table, columns] of [
        ['user', 'id,name,emailVerified'],
        ['member', 'id,userId,organizationId,role'],
        ['organization', 'id,name,slug,metadata'],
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
      const open = async (url: string, cookie?: string) =>
        m.dispatchFetch(url, { redirect: 'manual', headers: cookie ? { cookie } : {} })
      const start = await open(origin + '/auth/start?workspace=' + team.id + '&next=/app/projects')
      if (start.status !== 303) throw Error(JSON.stringify((await start.json()).error))
      const handle = start.headers.get('set-cookie').split(';')[0]
      const authURL = start.headers.get('location')
      const step = await follow(team.owner.browser, authURL)
      expect(new URL(step.url).pathname).toBe('/consent')
      const callback = await consent(team.owner.browser, step.url)
      const browser = await open(callback, handle)
      expect(browser.headers.get('location')).toBe('/app/projects')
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
      const projects = await command('project.create', { name: 'First', goal: 'Test the connection' })
      expect(projects.status).toBe(200)
      const grant = await api.post(
        '/api/v1/grants',
        {
          action: 'create',
          key: crypto.randomUUID(),
          name: 'Verifier',
          project: projects.body.data.id,
          permissions: ['read', 'verify'],
          hours: 2,
        },
        null,
        team.id,
        headers,
      )
      expect(grant.status).toBe(200)
      const token = grant.body.data.secret
      expect((await api.command('focus', {}, token, undefined, team.id)).status).toBe(200)
      const closed = await api.post('/auth/logout', {}, null, team.id, headers)
      expect(closed.status).toBe(200)
      expect((await command('workspace')).status).toBe(401)
      await dir.prepare('DELETE FROM member WHERE organizationId=?').bind(team.id).run()
      expect((await api.command('focus', {}, token, undefined, team.id)).status).toBe(401)
    } finally {
      await m.dispose()
    }
  },
  40000,
)
