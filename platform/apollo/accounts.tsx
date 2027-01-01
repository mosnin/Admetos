import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { ApprovalCard } from '@orbit/core/screens/approval-card-clean'
import { InlineLink } from '@orbit/core'
import { EmptyState } from '@orbit/core/screens/empty-state-clean'
import { SetupGuide } from '@orbit/core/screens/setup-guide-clean'
import {
  Action,
  Screen,
  Standalone,
  Workspace,
  go,
  icons,
  mount,
} from './screen'
import { Directory } from './directory'
import { control, label, parts } from './controls'

const main = document.querySelector('main')!
const auth = document.body.dataset.layout === 'auth'
const box = main.querySelector('.ui-view')
const title = label(main.querySelector('h1')) || document.title.split(' · ')[0]
const space = document.querySelector<HTMLElement>('[data-workspace]')
const workspace = space?.dataset.workspace || 'Admetos'
const user = {
  name: space?.dataset.person || 'My account',
  email: space?.dataset.email || '',
}
const navigation = Array.from(
  document.querySelectorAll<HTMLAnchorElement>('aside [role=navigation] a'),
)
const active = label(
  navigation.find((a) => a.hasAttribute('aria-current')) ?? null,
)
const pages = navigation.map((a) => ({
  href: a.href,
  label: label(a),
  icon: (
    {
      Overview: icons.Home,
      Files: icons.Folder,
      Products: icons.Grid2x2,
      Workspaces: icons.Users,
      Agents: icons.Bot,
      Approvals: icons.ShieldCheck,
      Activity: icons.Clock,
      'AI clients': icons.Key,
      'My account': icons.Settings,
      Administration: icons.ShieldCheck,
    } as Record<string, typeof icons.Home>
  )[label(a)],
}))
const shortcuts = Array.from(
  main.querySelectorAll<HTMLAnchorElement>(
    '#work a.ui-row-link,#manage a.ui-row-link',
  ),
)
for (const a of shortcuts) {
  if (!pages.some((p) => p.href === a.href || p.label === label(a)))
    pages.push({ href: a.href, label: label(a), icon: icons.Settings })
}
const entries = Array.from(
  main.querySelectorAll<HTMLAnchorElement>('[data-product]'),
).map((a) => ({
  id: a.dataset.product!,
  name: label(a.querySelector('strong')),
  href: a.href,
  category: a.dataset.category!,
  description: label(a.querySelector('.product-info>span')),
  connected: a.dataset.installed === 'true',
  available: a.dataset.available === 'true',
}))
const connected = [
  ...entries.filter((a) => a.connected),
  ...Array.from(
    main.querySelectorAll<HTMLAnchorElement>('.launch[data-catalog=true]'),
  ).map((a) => ({ href: a.href, name: label(a) })),
]
// Apollo's directory shows a verified publisher. Keep other installations in
// the account's management view, including when their application IDs overlap.
const other = main.querySelector<HTMLAnchorElement>(
  '.launch[data-catalog=false],#other a.ui-row-link',
)
if (other)
  pages.push({
    href: other.href,
    label: 'Other connected apps',
    icon: icons.WorkspacePlug,
  })
const tasks = Array.from(
  main.querySelectorAll<HTMLAnchorElement>('a[data-done]'),
).map((a) => ({
  id: a.href,
  label: label(a.querySelector('strong')),
  done: a.dataset.done === 'true',
}))

function Overview() {
  const invitations = main.querySelector('#invitations')
  const browse = pages.find((p) => p.label === 'Products')
  return (
    <Standalone wide={!tasks.length && connected.length > 0}>
      {invitations && control(invitations)}
      {tasks.length > 0 && (
        <SetupGuide
          title="Set up your workspace"
          groups={[{ id: 'workspace', title: workspace, tasks }]}
          onChange={(selected) => {
            const change = tasks.find((t) => t.done !== selected.includes(t.id))
            if (change) go(change.id)
          }}
        />
      )}
      {!tasks.length &&
        (connected.length ? (
          <Directory
            products={connected.map((p) => ({
              ...p,
              id: p.href,
              category: 'Applications',
              description: '',
              connected: true,
            }))}
            title="Connected products"
            subtitle={workspace}
            learn={browse?.href}
            embedded
          />
        ) : (
          <EmptyState
            title={other ? 'Connected apps' : 'No connected products'}
            text={other ? workspace : label(main.querySelector('.ui-empty'))}
            action={
              other ? (
                <Action href={other.href}>Manage connected apps</Action>
              ) : (
                browse && <Action href={browse.href}>Browse products</Action>
              )
            }
          />
        ))}
    </Standalone>
  )
}

function Consent({ query }: { query: string }) {
  const form = useRef<HTMLFormElement>(null)
  const details = [
    { label: 'Application', value: label(main.querySelector('h2')) },
    ...Array.from(main.querySelectorAll(':scope > p')).map((p) => ({
      label: 'Redirect',
      value: label(p),
    })),
    ...Array.from(main.querySelectorAll('.ui-sheet section')).map(
      (section) => ({
        label: label(section.querySelector('h3')),
        value: Array.from(section.querySelectorAll('li')).map((item, index) => (
          <div key={index}>{label(item)}</div>
        )),
      }),
    ),
  ]
  const answer = useRef<HTMLInputElement>(null)
  const decide = (accepted: boolean) => {
    if (!form.current || !answer.current) return
    answer.current.value = String(accepted)
    form.current.requestSubmit()
  }
  return (
    <>
      <ApprovalCard
        title={title}
        status="pending"
        allowAlways={false}
        approveLabel="Allow"
        onApprove={() => decide(true)}
        onDeny={() => decide(false)}
        details={details}
      />
      <form hidden ref={form} action="/consent" method="post">
        <input type="hidden" name="oauth_query" value={query} />
        <input ref={answer} type="hidden" name="accept" />
      </form>
    </>
  )
}

function Application() {
  useEffect(() => {
    if (location.hash)
      document.getElementById(location.hash.slice(1))?.scrollIntoView()
    for (const asset of document.head.querySelectorAll<HTMLMetaElement>(
      'meta[name=account-action]',
    )) {
      if (asset.content !== 'activity') continue
      const script = document.createElement('script')
      script.src = '/assets/' + asset.content + '.js'
      document.head.append(script)
    }
  }, [])
  if (auth) {
    const back = document.querySelector<HTMLAnchorElement>('.ac-back')
    const query = main.querySelector<HTMLInputElement>(
      'form[action="/consent"] input[name="oauth_query"]',
    )?.value
    return (
      <Screen>
        <Standalone>
          <InlineLink href="/dashboard">Admetos</InlineLink>
          {query ? <Consent query={query} /> : parts(main)}
          {back &&
            !Array.from(main.querySelectorAll('a')).some(
              (link) => link.href === back.href,
            ) && <InlineLink href={back.href}>Back</InlineLink>}
        </Standalone>
      </Screen>
    )
  }
  let contents: ReactNode
  if (entries.length)
    contents = (
      <Directory
        products={entries}
        subtitle={'Review access for ' + workspace + '.'}
      />
    )
  else if (document.body.hasAttribute('data-overview')) contents = <Overview />
  else
    contents = (
      <Standalone
        wide={!!box?.hasAttribute('data-wide') || !!main.querySelector('table')}
      >
        {parts(main)}
      </Standalone>
    )
  return (
    <Workspace
      title={title}
      workspace={workspace}
      user={user}
      active={active}
      pages={pages}
      connected={connected}
      actions={
        document.body.hasAttribute('data-overview') || entries.length
          ? control(
              main.querySelector('.ui-vh-act a') ?? document.createTextNode(''),
            )
          : null
      }
    >
      {contents}
    </Workspace>
  )
}

// Keep the server form usable while the module loads or if JavaScript is unavailable.
const host = document.createElement('div')
document.body.append(host)
const original = Array.from(document.body.children).filter(
  (node) => node !== host && !node.matches('script,style'),
)
function Ready() {
  useLayoutEffect(() => {
    for (const node of original) node.remove()
  }, [])
  return <Application />
}
mount(host, <Ready />)
