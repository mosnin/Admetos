import { expect, it, vi } from 'vitest'
import { localBus } from './events.js'
import { EventObjectData } from '@admetos/contracts'
import { eventId } from '@admetos/sdk/events'
import { setup, cheapPasswordHasher, register, org, manifest } from '../../accounts/test/helpers.js'
import { installFirstPartyApp } from '../../accounts/src/clients.js'
import { verificationFact } from '../../events/src/fitness.js'
import { connection, observe, publish, verificationEnvelope, type Verification } from '../src/event-link.js'
import { issuer, type Env } from '../src/shared.js'
import { d1 } from './d1.js'

vi.mock('@admetos/contracts', async (original) => ({
  ...(await original<typeof import('@admetos/contracts')>()),
  ADMETOS_ISSUER: 'https://admetos.si',
}))
const item = (): Verification => ({
  id: eventId(),
  run: 'run_event01',
  at: Date.now(),
  subject: 'urn:admetos:pipes:run:job89',
  suite: 'release',
  verdict: 'pass',
})

it('sends only Poggle facts, compatible with the Admetos graph and agent fitness contracts', () => {
  const row = item(),
    envelope = verificationEnvelope('org_test', { ...row, description: 'PRIVATE' } as Verification)
  expect(JSON.stringify(envelope)).not.toContain('PRIVATE')
  expect(EventObjectData.parse(envelope.data).object).toMatchObject({ is: 'run', state: 'succeeded' })
  expect(
    verificationFact({
      seq: 33,
      type: envelope.type,
      publisher_app: 'poggle',
      subject: envelope.subject!,
      about: envelope.data!.subjectUrn as string,
      links: JSON.stringify(envelope.data!.links),
      suite: row.suite,
    }),
  ).toEqual({
    run: envelope.subject,
    passed: true,
    suite: 'release',
    about: row.subject,
    seq: 33,
  })
  expect(() =>
    verificationEnvelope('org_test', { ...row, verdict: 'hold' } as unknown as Verification),
  ).toThrow()
})

it('authorizes through real Accounts and Events, deduplicates publication, limits the projection and stops on uninstall', async () => {
  const auth = await setup({ passwordHasher: cheapPasswordHasher })
  const team = await org(auth, 'orion')
  const local = await register(
    auth,
    manifest({
      id: 'poggle',
      scopes: ['openid', 'org:read', 'events:publish', 'events:read'],
      firstParty: true,
    }),
  )
  const { raw, sent, app } = await localBus(auth)
  let mismatched = false
  const env = {
    POGGLE_CLIENT_ID: local.clientId,
    POGGLE_CLIENT_SECRET: local.clientSecret,
    DIRECTORY: d1(auth.sqlite),
    ACCOUNTS: {
      fetch: async (url: string, init: RequestInit) => {
        expect(new URL(url).origin).toBe(issuer)
        expect(init.redirect).toBe('error')
        return auth.app.request(url, init)
      },
    },
    EVENTS: {
      fetch: async (url: string, init: RequestInit) => {
        expect(new URL(url).origin).toBe('https://events.admetos.si')
        expect(init.redirect).toBe('error')
        const r = await app.request(url, init)
        if (mismatched && r.ok) return Response.json({ accepted: [eventId()] })
        return r
      },
    },
  } as unknown as Env
  try {
    const row = item()
    expect(await connection(env, team.id)).toMatchObject({ read: false, publish: false })
    await expect(publish(env, team.id, [row])).rejects.toThrow('installation_required')
    await installFirstPartyApp(
      auth.auth,
      auth.config,
      { org: team.slug, appId: 'poggle' },
      { headers: auth.operator },
    )
    expect(await connection(env, team.id)).toMatchObject({ read: true, publish: true })
    const receipt = await publish(env, team.id, [row])
    expect(receipt.accepted).toEqual([row.id])
    expect(await publish(env, team.id, [row])).toEqual(receipt)
    expect(sent.length).toBe(1)
    expect(raw.prepare('SELECT count(*) n FROM events').get()!.n).toBe(1)
    const urn = 'urn:admetos:poggle:run:' + row.run
    const seen = await observe(env, team.id, urn)
    expect(seen).toMatchObject({
      kind: 'found',
      node: {
        urns: [urn],
        records: [{ urn, card: { is: 'run', state: 'succeeded' } }],
        recent: [{ id: row.id, subject: urn }],
      },
    })
    expect(JSON.stringify(seen)).not.toContain('title')
    expect(await observe(env, team.id, 'urn:admetos:poggle:task:unknown')).toEqual({ kind: 'absent' })
    mismatched = true
    await expect(publish(env, team.id, [row])).rejects.toThrow('event_receipt_mismatch')
    auth.sqlite.prepare('DELETE FROM appInstallation WHERE organizationId=?').run(team.id)
    await expect(observe(env, team.id, urn)).rejects.toThrow('installation_required')
    await expect(publish(env, team.id, [row])).rejects.toThrow('installation_required')
  } finally {
    auth.sqlite.close()
    raw.close()
  }
}, 30000)
