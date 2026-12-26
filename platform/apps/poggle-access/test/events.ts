import { EVENTS_AUDIENCE } from '@admetos/contracts'
import { type setup, verifier } from '../../accounts/test/helpers.js'
import { createApp, type Deps } from '../../events/src/app.js'
import { testD1 } from '../../events/test/d1.js'

export async function localBus(auth: Awaited<ReturnType<typeof setup>>) {
  const { d1: db, raw } = testD1()
  const actual = await verifier(auth, EVENTS_AUDIENCE)
  const sent: unknown[] = []
  const app = createApp({
    db,
    queue: {
      async send(m: unknown) {
        sent.push(m)
      },
      async sendBatch(items: unknown[]) {
        sent.push(...items)
      },
    } as unknown as Deps['queue'],
    realtime: {} as Deps['realtime'],
    secretKey: async () => {
      throw Error('unavailable')
    },
    verify: (t) => actual.verifyAccessToken(t),
    installations: {
      async grant(org, app) {
        const row = auth.sqlite
          .prepare(
            "SELECT scopes FROM appInstallation WHERE organizationId=? AND appId=? AND status='active'",
          )
          .get(org, app) as { scopes: string } | undefined
        return row ? { scopes: JSON.parse(row.scopes), subscribes: [] } : null
      },
      async removedGrant() {
        return null
      },
    },
  })
  return { app, sent, raw }
}
