import { connection, inspectDocument, publish, observe, confirm, type Verification } from './event-link.js'
import { workspaceMeters } from './workspace-meters.js'
import { activation, type Probe } from './activation.js'
import { WorkerEntrypoint } from 'cloudflare:workers'
import type { SpaceInput } from './library.js'
import { workspaces, type BrowserIdentity } from './accounts.js'
import {
  issuer,
  allow,
  Denied,
  hash,
  random,
  safe,
  type Env,
  type Credential,
  type Answer,
} from './shared.js'
import { control, deliveryTarget, resolveToken, type GrantAction } from './grants.js'
import { ingest, monitor, prune, type Frame } from './metrics.js'
export { BrowserSession } from './session.js'

function unwrap<T>(response: Answer<T>) {
  if (!response.ok) throw new Denied(response.status, response.code)
  return response.value
}
async function session(env: Env, handle: string, kind: 'login' | 'session') {
  allow(
    typeof handle === 'string' &&
      handle.length === 47 &&
      handle.startsWith(kind === 'login' ? 'pgl_' : 'pgs_') &&
      /^[\w-]+$/.test(handle),
  )
  return env.BROWSERS.getByName(await hash(handle))
}
async function identity(env: Env, auth: Credential): Promise<BrowserIdentity> {
  allow(auth?.type === 'browser')
  return unwrap(await (await session(env, auth.value, 'session')).resolve())
}

// No public HTTP entrypoint, including on workers.dev. Only explicitly bound
// services can resolve a handle or emit a normalized telemetry window.
export default { fetch: () => new Response(null, { status: 404 }) }
// Bound only to the Accounts dashboard, with no HTTP handler or product grant operations.
export class PoggleMeters extends WorkerEntrypoint<Env> {
  async overview(user: string, org: string, minutes: number) {
    return workspaceMeters(this.env, user, org, minutes)
  }
}
export class PoggleAccess extends WorkerEntrypoint<Env> {
  async start(path: string, workspace?: string) {
    return safe(async () => {
      const client = unwrap(await this.env.BROWSERS.getByName('registration').registration())
      const handle = 'pgl_' + random()
      const target = unwrap(await (await session(this.env, handle, 'login')).begin(client, path, workspace))
      return { handle, target }
    })
  }
  async finish(login: string, state: string, code: string) {
    return safe(async () => {
      const result = unwrap(await (await session(this.env, login, 'login')).exchangeCode(state, code))
      const handle = 'pgs_' + random()
      await (await session(this.env, handle, 'session')).establish(result.entry)
      return { handle, path: result.path, until: result.entry.until }
    })
  }
  async logout(auth: Credential) {
    return safe(async () => {
      allow(auth?.type === 'browser')
      await (await session(this.env, auth.value, 'session')).end()
      return { signedOut: true }
    })
  }
  async resolve(auth: Credential) {
    return safe(async () => {
      if (auth?.type === 'bearer') return resolveToken(this.env, auth.value)
      return (await identity(this.env, auth)).actor
    })
  }
  async workspaces(auth: Credential) {
    return safe(async () => {
      const current = await identity(this.env, auth)
      return { active: current.actor.org, items: await workspaces(this.env, current.user) }
    })
  }
  async library(auth: Credential, org: string, operation: SpaceInput) {
    return safe(async () => {
      allow(auth?.type === 'browser')
      const browser = await session(this.env, auth.value, 'session')
      const client =
        operation.action === 'authorize'
          ? unwrap(await this.env.BROWSERS.getByName('personal-registration').spacesClient())
          : undefined
      return unwrap(await browser.spaces(operation, org, client))
    })
  }
  async finishLibrary(auth: Credential, state: string, code: string) {
    return safe(async () => {
      allow(auth?.type === 'browser')
      return unwrap(await (await session(this.env, auth.value, 'session')).finishSpaces(state, code))
    })
  }
  async grants(auth: Credential, org: string, operation: GrantAction) {
    return safe(async () => {
      const user = await identity(this.env, auth)
      allow(user.actor.org === org, 403, 'workspace_mismatch')
      return control(this.env, user, operation)
    })
  }
  // This check reads no workspace content and returns no directory, account
  // or configuration data. It tests the same bindings the user path uses.
  async ready() {
    return safe(async () => {
      const [discovery] = await Promise.all([
        this.env.ACCOUNTS.fetch(issuer + '/.well-known/openid-configuration', {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(4000),
        }),
        this.env.DIRECTORY.prepare(
          'SELECT m.organizationId,m.userId,v.version FROM member m LEFT JOIN membershipVersion v ON m.userId=v.userId WHERE 0',
        ).all(),
        this.env.CONTROL.prepare('SELECT id,project,membership_version FROM project_grants WHERE 0').all(),
        this.env.METRICS.prepare(
          'SELECT partition,digest,start_ms FROM poggle_worker_windows WHERE 0',
        ).all(),
      ])
      allow(discovery.ok, 503, 'issuer_unavailable')
      const info = await discovery.json<{ issuer: string; authorization_endpoint: string }>()
      allow(
        info.issuer === issuer && info.authorization_endpoint === issuer + '/oauth2/authorize',
        503,
        'issuer_unavailable',
      )
      return true
    })
  }
  async recipient(org: string, project: string, agent: string) {
    return safe(() => deliveryTarget(this.env, org, project, agent))
  }
  async activation(auth: Credential, org: string, manifest: unknown, project: string | null, probe: Probe) {
    return safe(async () =>
      activation(this.env, await identity(this.env, auth), org, manifest, project, probe),
    )
  }
  async busState(org: string) {
    return safe(() => connection(this.env, org))
  }
  async publish(org: string, rows: Verification[]) {
    return safe(() => publish(this.env, org, rows))
  }
  async document(target: 'docs' | 'issuer', contains?: string) {
    return safe(() => inspectDocument(target, contains, this.env))
  }
  async graph(org: string, urn: string) {
    return safe(() => observe(this.env, org, urn))
  }
  async confirmOccurrence(org: string, proof: { urn: string; event: string; state: string }) {
    return safe(() => confirm(this.env, org, proof))
  }
  async metrics(frame: Frame) {
    return safe(async () => {
      const result = await ingest(this.env, frame)
      // Sweep via the time index on ingestion even in a quiet installation.
      this.ctx.waitUntil(prune(this.env).catch(() => console.warn('poggle.window_cleanup_delayed')))
      return result
    })
  }
  async monitor(auth: Credential, minutes: number, org?: string, closedEnd?: number) {
    return safe(async () => {
      const user = await identity(this.env, auth)
      allow(user.actor.role === 'owner' || user.actor.role === 'admin', 403, 'manager_required')
      allow(org === undefined || org === user.actor.org, 409, 'workspace_changed')
      return monitor(this.env, user.actor.org, minutes, Date.now(), closedEnd)
    })
  }
}
