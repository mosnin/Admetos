import type { BrowserSession } from './session.js'
export interface Env {
  ACCOUNTS: Fetcher
  EVENTS?: Fetcher
  POGGLE_RECEIPTS?: import('./workspace-meters.js').WorkspaceReceipts
  POGGLE_CLIENT_ID?: string
  POGGLE_CLIENT_SECRET?: string
  OPERATE_PROOF_KEYS?: string
  OPERATE_PROOF_ORIGIN?: string
  DIRECTORY: D1Database
  CONTROL: D1Database
  METRICS: D1Database
  BROWSERS: DurableObjectNamespace<BrowserSession>
}
export const issuer = 'https://admetos.si'
export const audience = 'urn:admetos:mcp'
export const resource = 'urn:admetos:app:poggle'
export const callback = 'https://poggle.admetos.si/auth/callback'
export const scope = 'openid offline_access org:read context:read context:write'
export const capabilities = ['read', 'work', 'plan', 'verify'] as const
// Browser capabilities stay stable across releases so existing operation
// receipts retain the exact authority under which they were committed.
export const grantCapabilities = [...capabilities, 'propose', 'observe', 'invoke', 'deliver'] as const
export type Capability = (typeof grantCapabilities)[number] | 'witness'
export type Actor = {
  org: string
  workspace: string
  role: 'member' | 'admin' | 'owner' | 'agent'
  personal: boolean
  actor: string
  name: string
  kind: 'person' | 'agent'
  browser: boolean
  grantVersion: number
  expires: number
  permissions: Capability[]
  project?: string
  sponsor?: string
  subject?: string
  gateway?: {
    listed: boolean
    registeredEndpoint: boolean
    read: boolean
    write: boolean
    pinned: string[]
    slug: string
  }
}
export type Credential = { type: 'browser' | 'bearer'; value: string }
export type Answer<T> = { ok: true; value: T } | { ok: false; status: number; code: string }
export class Denied extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}
export function allow(val: unknown, status = 401, code = 'reauthorize'): asserts val {
  if (!val) throw new Denied(status, code)
}
export async function safe<T>(f: () => Promise<T>): Promise<Answer<T>> {
  try {
    return { ok: true, value: await f() }
  } catch (e) {
    if (e instanceof Denied) return { ok: false, status: e.status, code: e.code }
    // Never send provider errors, tokens, SQL or exception bodies across RPC.
    return { ok: false, status: 503, code: 'identity_unavailable' }
  }
}
export const validId = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s)
export function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}
export function random() {
  return encode(crypto.getRandomValues(new Uint8Array(32)))
}
export async function hash(text: string) {
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
}
export const scopes = (s: unknown) => new Set(typeof s === 'string' ? s.split(/\s+/) : [])
export function authorizeError(response: Response) {
  if (response.status === 401 || response.status === 403 || response.status === 400)
    throw new Denied(401, 'reauthorize')
  allow(response.ok, 503, 'accounts_unavailable')
}
