import { WorkerEntrypoint } from 'cloudflare:workers'
import type { SpaceInput } from './library.js'
import { workspaces, type BrowserIdentity } from './accounts.js'
import { allow, Denied, hash, random, safe, type Env, type Credential, type Answer } from './shared.js'
import { control, resolveToken, type GrantAction } from './grants.js'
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
  async metrics(frame: Frame) {
    return safe(async () => {
      const result = await ingest(this.env, frame)
      if (frame.start % 3600000 === 0) this.ctx.waitUntil(prune(this.env).catch(() => {}))
      return result
    })
  }
  async monitor(auth: Credential, minutes: number) {
    return safe(async () => {
      const user = await identity(this.env, auth)
      allow(user.actor.role === 'owner' || user.actor.role === 'admin', 403, 'manager_required')
      return monitor(this.env, user.actor.org, minutes)
    })
  }
}
