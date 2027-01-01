// Use the Worker's session-bound client for the product and the collaboration feed.
import { mount } from '../../../apollo/screen'
import { BrowserRouter } from 'react-router'
import { App } from './app'
import { httpClient } from './client/http'
import { httpTransport, probeCollab } from './client/collab'
import { liveFeed, sseConnector, workerStreamUrl } from './client/collab-live'
import { composeClient } from './client/port'
import { streamFeed } from './client/realtime'
import { CollabRoot } from './lib/collab'
import { DataProvider } from './lib/data'
// A document stays in one authorization. Another tab can change the shared
// browser session. Never replay the old tab's action in the next workspace.
let context: string | null = null
const scopedFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers)
  if (context) headers.set('x-admetos-context', context)
  const res = await fetch(input, { ...init, headers })
  const next = res.headers.get('x-admetos-context')
  if (
    res.headers.has('x-admetos-changed') ||
    (context && next && context !== next)
  ) {
    window.location.replace(import.meta.env.BASE_URL)
    throw new Error('Workspace changed')
  }
  if (next) context = next
  return res
}
const client = composeClient(httpClient(scopedFetch), null)
const feed = streamFeed({
  streamUrl: () =>
    scopedFetch('/api/realtime', {
      method: 'POST',
      credentials: 'same-origin',
    }).then((r) =>
      r.ok ? r.json().then((j: { url?: string }) => j.url ?? null) : null,
    ),
})
const connectCollab = (me: { id: string; name: string }) =>
  probeCollab(httpTransport(scopedFetch), me.id, {
    live: liveFeed(sseConnector({ streamUrl: workerStreamUrl(scopedFetch) })),
  })
const publicRequest = location.pathname.startsWith('/r/')
mount(
  document.getElementById('root')!,
  <BrowserRouter
    basename={
      publicRequest ? '/' : import.meta.env.BASE_URL.replace(/\/$/, '') || '/'
    }
  >
    <DataProvider client={client} feed={publicRequest ? undefined : feed}>
      {publicRequest ? (
        <App />
      ) : (
        <CollabRoot connect={connectCollab}>
          <App />
        </CollabRoot>
      )}
    </DataProvider>
  </BrowserRouter>,
)
