import { DurableObject } from 'cloudflare:workers'
import { browserIdentity, confirmId, exchange, loginURL, registerClient } from './accounts.js'
import { allow, callback, Denied, hash, random, safe, type Env, validId } from './shared.js'
const life = 8 * 60 * 60_000
const flowLife = 10 * 60_000
interface Pending {
  client: string
  state: string
  nonce: string
  verifier: string
  workspace?: string
  path: string
  expires: number
}
interface Login {
  client: string
  token: string
  refresh?: string
  expires: number
  until: number
  workspace: string
  user: string
}
export function destination(path: unknown) {
  if (typeof path !== 'string' || path.length > 480 || !/^\/(?:app(?:\/[a-zA-Z0-9_-]+){0,3})?$/.test(path))
    return '/app'
  return path === '/' ? '/app' : path
}
// Each cookie is an opaque, random handle. The browser never receives the
// Admetos access or refresh token. This namespace has no HTTP route.
export class BrowserSession extends DurableObject<Env> {
  async registration() {
    return this.ctx.blockConcurrencyWhile(() => safe(() => registerClient(this.env)))
  }
  async begin(client: string, path: string, workspace?: string) {
    return safe(async () => {
      allow(!workspace || validId(workspace), 400, 'invalid_workspace')
      const pending: Pending = {
        client,
        state: random(),
        nonce: random(),
        verifier: random(),
        workspace,
        path: destination(path),
        expires: Date.now() + flowLife,
      }
      await this.ctx.storage.setAlarm(pending.expires)
      await this.ctx.storage.put('pending', pending)
      return loginURL(client, pending.state, pending.nonce, await hash(pending.verifier), workspace)
    })
  }
  async exchangeCode(state: string, code: string) {
    return this.ctx.blockConcurrencyWhile(() =>
      safe(async () => {
        const p = await this.ctx.storage.get<Pending>('pending')
        allow(
          p && p.expires > Date.now() && p.state === state && code && code.length <= 2048,
          401,
          'login_expired',
        )
        await this.clear()
        const pair = await exchange(this.env, p.client, {
          grant_type: 'authorization_code',
          redirect_uri: callback,
          code,
          code_verifier: p.verifier,
        })
        const { actor, user } = await browserIdentity(this.env, pair.access_token, p.client, p.workspace)
        await confirmId(pair, this.env, p.client, p.nonce, user)
        const entry: Login = {
          client: p.client,
          token: pair.access_token,
          refresh: pair.refresh_token,
          expires: actor.expires,
          until: Date.now() + life,
          workspace: actor.org,
          user,
        }
        return { entry, path: p.path }
      }),
    )
  }
  async establish(entry: Login) {
    await this.ctx.storage.setAlarm(entry.until)
    await this.ctx.storage.put('login', entry)
  }
  private async credentials() {
    const entry = await this.ctx.storage.get<Login>('login')
    allow(entry && entry.until > Date.now())
    if (entry.expires > Date.now() + 60_000 || !entry.refresh) return entry
    // Serialize refresh rotation. Parallel tabs must not consume one refresh
    // token twice, nor restore a session that has been signed out.
    return this.ctx.blockConcurrencyWhile(async () => {
      const current = await this.ctx.storage.get<Login>('login')
      allow(current && current.until > Date.now())
      if (current.expires > Date.now() + 60_000) return current
      allow(current.refresh)
      const pair = await exchange(this.env, current.client, {
        grant_type: 'refresh_token',
        refresh_token: current.refresh,
      })
      const { actor, user } = await browserIdentity(
        this.env,
        pair.access_token,
        current.client,
        current.workspace,
      )
      allow(user === current.user)
      const next = {
        ...current,
        token: pair.access_token,
        expires: actor.expires,
        refresh: pair.refresh_token || current.refresh,
      }
      await this.ctx.storage.put('login', next)
      return next
    })
  }
  async resolve() {
    return safe(async () => {
      try {
        const login = await this.credentials()
        const identity = await browserIdentity(this.env, login.token, login.client, login.workspace)
        allow(identity.user === login.user)
        identity.actor.expires = Math.min(identity.actor.expires, login.until)
        return identity
      } catch (e) {
        if (e instanceof Denied && e.status === 401) await this.clear()
        throw e
      }
    })
  }
  private async clear() {
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }
  async end() {
    return this.ctx.blockConcurrencyWhile(() => this.clear())
  }
  async alarm() {
    await this.clear()
  }
}
