import { useEffect, useState } from 'react'
import { InlineLink, Text, ListGroup } from '@orbit/core'
import { Select } from '@orbit/core/screens/select-clean'
import { TextField } from '@orbit/core/screens/text-field-clean'
import { DataTable } from '@orbit/core/screens/data-table-clean'
import { SegmentedControl } from '@orbit/core/screens/segmented-control-clean'
import { Badge } from '@orbit/core/screens/badge-clean'
import { EmptyState } from '@orbit/core/screens/empty-state-clean'
import DotLoader from '@orbit/core/bencho/dot-loader'
import { WorkspaceTrend } from '@apollo/src/components/chart-recipes/workspace'
import { Prose, Section } from '@apollo/src/components/docs/Section'
import { Action, mount, Screen, Standalone } from '../../apollo/screen'
import { series, titleCase } from '../src/model'

type Space = {
  name: string
  slug: string
  personal: boolean
  role: string
  members: number
  teams: number
  keys: number
  invitations: number
  created: string
  agents: number
  installed: number
  events: number
  objects: number
  links: number
  consumers: number
  subscriptions: number
  deliveries: number
  dead_letters: number
  agent_holds: number
  calls: number | null
  poggle: number
  poggleEvents: number
  setup: boolean
  outbox: number
  unsent: number
  decisions: number
  gateway: number
  checks: number
  activity: [number, string, string][]
  library?: { spaces: number; pages: number; updated: string }
}
type Snapshot = {
  checked: string
  name: string
  verified: boolean
  secondFactor: boolean
  started: string
  sessions: number
  consent: { name: string; updated: string; enabled: boolean }[]
  signins: [number, number][]
  spaces: Space[]
}
type Log = { at: string; title: string; status: string; area: string }
const iso = (ms: number) => new Date(ms).toISOString()
const stamp = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone: 'UTC',
  })

const site = 'https://admetos.si'
const sections = [
  'Home',
  'Agents',
  'Telemetry',
  'Evaluations',
  'Access',
  'Integrations',
  'Usage',
]
function Dashboard({ data: d }: { data: Snapshot }) {
  const requested =
    Number(new URLSearchParams(location.search).get('workspace')) - 1
  const w =
    d.spaces[requested] ?? d.spaces.find((s) => s.personal) ?? d.spaces[0]!
  const base = site + '/orgs/' + encodeURIComponent(w.slug)
  const pageName = () =>
    sections.find((name) => name.toLowerCase() === location.hash.slice(1)) ??
    'Home'
  const [page, set] = useState(pageName)
  const [scope, filter] = useState(w.personal ? 'Account' : 'Workspace')
  const [q, search] = useState('')
  useEffect(() => {
    const update = () => set(pageName())
    addEventListener('hashchange', update)
    return () => removeEventListener('hashchange', update)
  }, [])
  const auth: Log[] = d.signins.map(([at, ok]) => ({
    at: iso(at),
    title: 'Sign-in',
    status: ok ? 'Successful' : 'Failed',
    area: 'Account',
  }))
  const consent: Log[] = d.consent.map((c) => ({
    title: c.name,
    status: c.enabled ? 'Authorized' : 'Disabled',
    at: c.updated,
    area: 'App access',
  }))
  const account = [
    ...auth,
    ...consent,
    {
      at: d.started,
      title: 'Account created',
      status: 'Completed',
      area: 'Account',
    },
  ].sort((x, y) => Date.parse(y.at) - Date.parse(x.at))
  const workspace: Log[] = w.activity.map(([at, name, result]) => ({
    at: iso(at),
    title:
      name === 'organization.created'
        ? 'Workspace created'
        : titleCase(name.replaceAll('.', ' ')),
    status: titleCase(result),
    area: w.name,
  }))
  if (!workspace.length)
    workspace.push({
      title: 'Workspace created',
      at: w.created,
      status: 'Created',
      area: w.name,
    })
  const current = scope === 'Account' ? account : workspace
  const success = series(
    auth.filter((x) => x.status === 'Successful'),
    d.checked,
    7,
  )
  const failed = series(
    auth.filter((x) => x.status === 'Failed'),
    d.checked,
    7,
  )
  const products =
    site + '/dashboard/products?org=' + encodeURIComponent(w.slug)
  const counts: Record<string, [string, number | null][]> = {
    Home: [
      ['Members', w.members],
      ['Teams', w.teams],
      ['Installed products', w.installed],
      ['Agents', w.agents],
    ],
    Agents: [
      ['Registered agents', w.agents],
      ['Holds', w.agent_holds],
      ['Calls', w.calls],
      ['Decisions', w.decisions],
    ],
    Evaluations: [
      ['Checks', w.checks],
      ['Poggle records', w.poggle],
      ['Poggle events', w.poggleEvents],
    ],
    Access: [
      ['Sessions', d.sessions],
      ['Workspace keys', w.keys],
      ['Invitations', w.invitations],
    ],
    Integrations: [
      ['Products', w.installed],
      ['Consumers', w.consumers],
      ['Subscriptions', w.subscriptions],
      ['Deliveries', w.deliveries],
    ],
    Usage: [
      ['Events', w.events],
      ['Objects', w.objects],
      ['Links', w.links],
      ['Gateway', w.gateway],
      ['Outbox', w.outbox],
      ['Unsent', w.unsent],
      ['Dead letters', w.dead_letters],
    ],
  }
  return (
    <Screen>
      <Standalone>
        <Section
          title={d.name}
          description={'Account snapshot · ' + stamp(d.checked)}
        >
          <Select
            label="Workspace"
            options={d.spaces.map((space, i) => ({
              label: space.name,
              value: String(i + 1),
            }))}
            value={String(d.spaces.indexOf(w) + 1)}
            onChange={(value) =>
              location.assign('/?workspace=' + value + location.hash)
            }
          />
          <Select
            label="View"
            options={sections.map((value) => ({ value, label: value }))}
            value={page}
            onChange={(value) => {
              location.hash = value.toLowerCase()
            }}
          />
          <Badge>{titleCase(w.role)}</Badge>
        </Section>
        {counts[page] && (
          <DataTable
            title={page}
            editable={false}
            columns={[
              { key: 'name', label: 'Measure', type: 'title' },
              { key: 'value', label: 'Total' },
            ]}
            rows={counts[page]!.map(([name, value]) => ({
              id: name,
              name,
              value: value == null ? 'Unavailable' : value.toLocaleString(),
            }))}
          />
        )}
        {page === 'Home' && (
          <>
            <Section title="Sign-ins" description="Last seven days">
              <WorkspaceTrend
                label="Sign-in attempts per day"
                labels={success.map((p) => p.key)}
                series={[
                  { label: 'Successful', values: success.map((p) => p.count) },
                  { label: 'Failed', values: failed.map((p) => p.count) },
                ]}
                format={(n) => n.toLocaleString()}
              />
            </Section>
            <Action
              href={site + '/dashboard?org=' + encodeURIComponent(w.slug)}
            >
              Open workspace
            </Action>
            <InlineLink href="/sample/">Explore sample data</InlineLink>
          </>
        )}
        {page === 'Telemetry' && (
          <>
            <SegmentedControl
              value={scope}
              onChange={filter}
              options={['Account', 'Workspace'].map((value) => ({
                value,
                label: value,
              }))}
            />
            <TextField
              type="search"
              label="Filter activity"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <ListGroup>
              {current
                .filter((x) =>
                  [x.title, x.area, x.status]
                    .join(' ')
                    .toLowerCase()
                    .includes(q.toLowerCase()),
                )
                .map((item, i) => (
                  <ListGroup.Item key={i}>
                    <Prose>
                      <Text>{item.title}</Text>
                      <Badge>{item.status}</Badge>
                      <Text color="supporting">
                        {item.area} · {stamp(item.at)}
                      </Text>
                    </Prose>
                  </ListGroup.Item>
                ))}
            </ListGroup>
            <InlineLink href={base + '/activity'}>
              Workspace activity
            </InlineLink>
          </>
        )}
        {page === 'Agents' && (
          <Action
            href={site + '/dashboard/agents?org=' + encodeURIComponent(w.slug)}
          >
            Review agent access
          </Action>
        )}
        {page === 'Access' && (
          <>
            <Text>
              {d.verified ? 'Email verified' : 'Email unverified'} · Two-step
              verification {d.secondFactor ? 'enabled' : 'disabled'}
            </Text>
            <Action href={site + '/account'}>Open account settings</Action>
            <InlineLink href={base}>People and teams</InlineLink>
          </>
        )}
        {page === 'Integrations' && (
          <>
            <Section title="Application permissions">
              {d.consent.map((item) => (
                <Text key={item.name}>
                  {item.name} · {item.enabled ? 'Authorized' : 'Disabled'} ·{' '}
                  {stamp(item.updated)}
                </Text>
              ))}
            </Section>
            <Action href={products}>Manage products</Action>
          </>
        )}
        {page === 'Evaluations' && w.library && (
          <Section title="Poggle" description={stamp(w.library.updated)}>
            <Text>
              {w.library.spaces} spaces · {w.library.pages} pages
            </Text>
            <InlineLink
              href={
                site +
                '/dashboard/products/poggle?org=' +
                encodeURIComponent(w.slug)
              }
            >
              Open Poggle
            </InlineLink>
          </Section>
        )}
        {page === 'Usage' && (
          <Action href={base + '/wallet'}>Billing details</Action>
        )}
      </Standalone>
    </Screen>
  )
}

function Account() {
  const [snapshot, set] = useState<Snapshot>()
  const [error, fail] = useState(false)
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const res = await fetch('/api/account', {
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        })
        if (!res.ok) throw Error()
        const value = (await res.json()) as Snapshot
        if (!value.spaces?.length) throw Error()
        if (active) {
          set(value)
          fail(false)
        }
      } catch {
        if (active) {
          set(undefined)
          fail(true)
        }
      }
    }
    const hide = () => set(undefined)
    const restore = (ev: PageTransitionEvent) => {
      if (ev.persisted) void refresh()
    }
    void refresh()
    addEventListener('pagehide', hide)
    addEventListener('pageshow', restore)
    return () => {
      active = false
      controller.abort()
      removeEventListener('pagehide', hide)
      removeEventListener('pageshow', restore)
    }
  }, [])
  if (snapshot) return <Dashboard data={snapshot} />

  return (
    <Screen>
      <Standalone>
        {error ? (
          <EmptyState
            title="Account snapshot unavailable"
            action={<Action href="/">Try again</Action>}
          />
        ) : (
          <DotLoader />
        )}
        {error && <InlineLink href="/sample/">Explore sample data</InlineLink>}
      </Standalone>
    </Screen>
  )
}

mount(document.getElementById('company')!, <Account />)
